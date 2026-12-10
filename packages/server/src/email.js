// Email for group trips, sent through Resend (https://resend.com/docs/api-reference).
//
// Every message is written once as a small structure and rendered twice: plain
// text (what most of the content is) and a simple HTML version with a button.
// Each send is recorded in email_log. A failed send never fails the action that
// caused it (a friend's answers are saved whether or not the email goes out);
// the caller gets back how many went out so the page can say so.

const RESEND = 'https://api.resend.com';
const FROM = 'Fourball <trips@levyanalytics.com>';

const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * msg = { kind, to: [emails], replyTo?, subject, title, paras: [string], block?: string,
 *         cta?: { label, url }, links?: [{ label, url }] }
 */
export function renderText(msg) {
  const out = [msg.title, '', ...msg.paras.flatMap((p) => [p, ''])];
  if (msg.block) out.push(msg.block, '');
  if (msg.cta) out.push(`${msg.cta.label}:`, msg.cta.url, '');
  for (const l of msg.links || []) out.push(`${l.label}:`, l.url, '');
  out.push('Sent by Fourball · fourball.levyanalytics.com');
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

export function renderHtml(msg) {
  const p = (t) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:#3d4d45">${escHtml(t).replace(/\n/g, '<br>')}</p>`;
  const btn = msg.cta ? `<p style="margin:22px 0"><a href="${escHtml(msg.cta.url)}" style="display:inline-block;background:#0c8a5f;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:13px 22px;border-radius:12px">${escHtml(msg.cta.label)}</a></p>` : '';
  const links = (msg.links || []).map((l) => `<p style="margin:0 0 10px;font-size:14px"><a href="${escHtml(l.url)}" style="color:#0c8a5f;font-weight:600">${escHtml(l.label)}</a></p>`).join('');
  const block = msg.block ? `<pre style="white-space:pre-wrap;font-family:inherit;font-size:14px;line-height:1.55;color:#3d4d45;background:#f1f6f3;border-radius:12px;padding:14px 16px;margin:0 0 16px">${escHtml(msg.block)}</pre>` : '';
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f9f6">
<div style="max-width:560px;margin:0 auto;padding:28px 20px;font-family:'Plus Jakarta Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="font-weight:800;font-size:18px;color:#0e1a15;margin-bottom:18px"><span style="display:inline-block;width:22px;height:22px;border-radius:6px;background:#0c8a5f;vertical-align:-5px;margin-right:8px"></span>Fourball</div>
<div style="background:#ffffff;border:1px solid #dde7e2;border-radius:18px;padding:24px">
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:#0e1a15;letter-spacing:-.01em">${escHtml(msg.title)}</h1>
${msg.paras.map(p).join('')}${block}${btn}${links}
</div>
<p style="margin:16px 4px 0;font-size:12px;color:#5e6f67">Sent by Fourball · <a href="https://fourball.levyanalytics.com" style="color:#5e6f67">fourball.levyanalytics.com</a></p>
</div></body></html>`;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(path, payload, key) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(RESEND + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 429 && attempt < 2) { await wait(700 * (attempt + 1)); continue; } // Resend allows ~2 requests a second
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Resend ${res.status}: ${String(body.message || body.name || '').slice(0, 200)}`);
    return body;
  }
  throw new Error('Resend: rate limited');
}

/**
 * Send messages for one trip, logging each. Returns { sent, failed }.
 * Several messages go out in one batch request, which Resend counts as one call.
 */
export async function sendTripEmails(db, tripId, messages, env = process.env) {
  const list = messages.filter((m) => m && m.to && m.to.length);
  if (!list.length) return { sent: 0, failed: 0 };
  const key = env.RESEND_API_KEY;
  const ids = [];
  for (const m of list) {
    const { rows: [row] } = await db.pool.query(
      'INSERT INTO email_log (trip_id, kind, to_addresses, subject) VALUES ($1,$2,$3,$4) RETURNING id',
      [tripId, m.kind, m.to, m.subject],
    );
    ids.push(row.id);
  }
  const mark = (i, status, providerId, error) => db.pool.query(
    "UPDATE email_log SET status = $2::email_status, provider_id = $3, error = $4, sent_at = CASE WHEN $2::text = 'sent' THEN now() ELSE NULL END WHERE id = $1",
    [ids[i], status, providerId || null, error || null],
  );
  if (!key) {
    await Promise.all(list.map((_, i) => mark(i, 'failed', null, 'RESEND_API_KEY is not set')));
    return { sent: 0, failed: list.length };
  }
  const payload = list.map((m) => ({
    from: FROM, to: m.to, subject: m.subject, text: renderText(m), html: renderHtml(m),
    ...(m.replyTo ? { reply_to: m.replyTo } : {}),
  }));
  try {
    if (payload.length === 1) {
      const out = await post('/emails', payload[0], key);
      await mark(0, 'sent', out.id);
    } else {
      const out = await post('/emails/batch', payload, key);
      const data = Array.isArray(out.data) ? out.data : [];
      await Promise.all(list.map((_, i) => mark(i, 'sent', data[i] && data[i].id)));
    }
    return { sent: list.length, failed: 0 };
  } catch (err) {
    console.error('email send failed', err && err.message);
    await Promise.all(list.map((_, i) => mark(i, 'failed', null, String(err && err.message).slice(0, 500))));
    return { sent: 0, failed: list.length };
  }
}
