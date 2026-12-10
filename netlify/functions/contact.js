import { renderText, renderHtml } from '../../packages/server/src/email.js';

// POST /api/contact  { name, email, message, company }
// Emails the Contact Us form to CONTACT_TO through Resend. The address is a
// Netlify environment variable, so it never appears on the page.
// `company` is a hidden field people never see: if it's filled, a bot sent it.

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const clean = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  let b;
  try { b = await req.json(); } catch { return json(400, { error: 'bad_request', detail: 'Expected JSON.' }); }
  if (String(b.company || '').trim()) return json(200, { sent: true });
  const name = clean(b.name, 80), email = clean(b.email, 254).toLowerCase();
  const message = String(b.message ?? '').trim().slice(0, 5000);
  if (!name || !EMAIL.test(email) || !message) return json(400, { error: 'bad_request', detail: 'Please add your name, a valid email and a message.' });

  const to = process.env.CONTACT_TO, key = process.env.RESEND_API_KEY;
  if (!to || !key) return json(503, { error: 'not_configured', detail: "Messages can't be sent right now. Please try again later." });

  const msg = {
    title: `New message from ${name}`,
    paras: [`From: ${name} <${email}>`, 'Reply to this email to answer them.'],
    block: message,
  };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'FourBall <trips@levyanalytics.com>', to: [to], reply_to: email,
        subject: `FourBall contact: ${name}`, text: renderText(msg), html: renderHtml(msg),
      }),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}`);
    return json(200, { sent: true });
  } catch (err) {
    console.error('contact send failed', err && err.message);
    return json(502, { error: 'send_failed', detail: "Couldn't send that. Try again in a minute." });
  }
};

export const config = {
  path: '/api/contact',
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
