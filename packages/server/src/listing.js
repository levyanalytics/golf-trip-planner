// Reads an Airbnb or VRBO listing link for the organizer's rental: title,
// photo and number of bedrooms, from the page's preview tags. These sites
// often block automated reads; then the answer is { blocked: true } and the
// organizer fills the fields in by hand. Fourball never reads the price.

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 7000;
const memo = new Map();
const MEMO_MS = 6 * 3600e3;

/** Only listing pages on Airbnb or VRBO, over https. */
export function listingHost(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const h = u.hostname.toLowerCase();
  if (/(^|\.)airbnb\.[a-z.]{2,8}$/.test(h)) return { site: 'airbnb', url: u };
  if (/(^|\.)vrbo\.com$/.test(h)) return { site: 'vrbo', url: u };
  return null;
}

const decode = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/\s+/g, ' ').trim();

function meta(html, key) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, 'i');
  const tag = re.exec(html);
  if (!tag) return '';
  const c = /content=["']([^"']*)["']/i.exec(tag[0]);
  return c ? decode(c[1]) : '';
}

/** Pulls { title, photo, bedrooms } out of a listing page. Exported for tests. */
export function parseListing(html, site) {
  const ogTitle = meta(html, 'og:title') || meta(html, 'twitter:title');
  const ogDesc = meta(html, 'og:description') || meta(html, 'description');
  const titleTag = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1]);
  const photo = meta(html, 'og:image') || meta(html, 'twitter:image');

  const beds = /(\d{1,2})\s*(?:-|\s)?\s*(?:bedrooms?|br\b|bdrm)/i;
  const bedroomsText = [ogTitle, ogDesc, titleTag].map((x) => beds.exec(x)).find(Boolean);
  const studio = !bedroomsText && /\bstudio\b/i.test(ogTitle + ' ' + ogDesc);

  // Airbnb's og:title is a summary ("Home in Scottsdale · ★4.9 · 4 bedrooms · …");
  // the listing's own name is usually the description or the page title.
  const clean = (s) => s.replace(/\s*[-|·]\s*(Airbnb|Vrbo|VRBO)\b.*$/i, '').trim();
  const looksSummary = (s) => / · /.test(s) && beds.test(s);
  let title = '';
  for (const c of site === 'airbnb' ? [ogDesc, titleTag, ogTitle] : [ogTitle, titleTag, ogDesc]) {
    const v = clean(c || '');
    if (v && v.length <= 120 && !looksSummary(v) && !/^(airbnb|vrbo)\b/i.test(v)) { title = v; break; }
  }
  if (!title && ogTitle) title = clean(ogTitle.split(' · ')[0]);

  return {
    title: title.slice(0, 200) || null,
    photo: /^https:\/\//i.test(photo) ? photo.slice(0, 1000) : null,
    bedrooms: bedroomsText ? Math.min(30, +bedroomsText[1]) || null : studio ? 0 : null,
  };
}

async function readPage(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctl.signal, redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    // A redirect off Airbnb/VRBO (a login wall, a captcha host) counts as blocked.
    if (!res.ok || !listingHost(res.url) || !/html/i.test(res.headers.get('content-type') || '')) return null;
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); size += value.length;
      // The preview tags are in the <head>; stop once it's read.
      if (size > MAX_BYTES || Buffer.concat(chunks).includes('</head>')) { reader.cancel().catch(() => {}); break; }
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function readListing(raw) {
  const host = listingHost(raw);
  if (!host) return { status: 200, body: { blocked: true, reason: 'unsupported' } };
  const key = host.url.origin + host.url.pathname;
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return { status: 200, body: hit.body };

  const html = await readPage(host.url.href);
  const got = html ? parseListing(html, host.site) : null;
  const body = got && (got.title || got.photo || got.bedrooms != null)
    ? { blocked: false, site: host.site, ...got }
    : { blocked: true, site: host.site };
  memo.set(key, { until: Date.now() + (body.blocked ? 10 * 60e3 : MEMO_MS), body });
  if (memo.size > 300) memo.delete(memo.keys().next().value);
  return { status: 200, body };
}
