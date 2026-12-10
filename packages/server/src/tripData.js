// Live flight and hotel results for the trip page.
//
//   Flights: Ignav (https://ignav.com/docs) — fares plus a booking link per
//            itinerary, airline-direct where the airline sells it.
//   Hotels:  SerpApi Google Hotels (https://serpapi.com/google-hotels-api) —
//            properties with location, nightly rate and the hotel's own site.
//
// Keys come from the host environment (IGNAV_API_KEY, SERPAPI_KEY) and never
// reach the browser. With a key missing, the endpoint answers 503
// not_configured and the page falls back to pre-filled search links.
//
// Fourball never books or takes payment: every result hands off to the
// airline's or hotel's own site.

import { checkLimit, callerKey } from './rateLimit.js';

const IGNAV = 'https://ignav.com/api/fares';
const SERPAPI = 'https://serpapi.com/search.json';

// Warm-instance memo on top of the CDN cache the Netlify wrappers set.
const memo = new Map();
const MEMO_MS = { fares: 30 * 60e3, hotels: 6 * 3600e3 };
function remember(key, ms, fn) {
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = fn().catch((err) => { memo.delete(key); throw err; });
  memo.set(key, { until: Date.now() + ms, value });
  if (memo.size > 500) memo.delete(memo.keys().next().value);
  return value;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const IATA = /^[A-Z]{3}$/;
const notConfigured = (what, envName) => ({
  status: 503,
  body: { error: 'not_configured', detail: `${what} are off until ${envName} is set in the host's environment variables.` },
});
const bad = (detail) => ({ status: 400, body: { error: 'bad_request', detail } });

/* ---------------- flights ---------------- */

function leg(l) {
  if (!l || !Array.isArray(l.segments) || !l.segments.length) return null;
  const s = l.segments, first = s[0], last = s[s.length - 1];
  return {
    depart: first.departure_time_local,
    arrive: last.arrival_time_local,
    from: first.departure_airport,
    to: last.arrival_airport,
    stops: s.length - 1,
    via: s.slice(0, -1).map((x) => x.arrival_airport),
    minutes: l.duration_minutes ?? s.reduce((t, x) => t + (x.duration_minutes || 0), 0),
    carrier: l.carrier || first.operating_carrier_name || first.marketing_carrier_code,
    carrierCode: first.marketing_carrier_code,
    flights: s.map((x) => `${x.marketing_carrier_code}${x.flight_number}`),
  };
}

const isNonstop = (f) => f.out.stops === 0 && (!f.back || f.back.stops === 0);

export async function searchFares(q = {}, headers = {}) {
  const key = process.env.IGNAV_API_KEY;
  if (!key) return notConfigured('Live flight prices', 'IGNAV_API_KEY');

  const from = String(q.from || '').toUpperCase();
  const to = String(q.to || '').toUpperCase();
  if (!IATA.test(from) || !IATA.test(to)) return bad('from and to must be airport codes.');
  if (!ISO_DATE.test(q.depart || '') || !ISO_DATE.test(q.ret || '')) return bad('depart and ret must be YYYY-MM-DD.');
  if (from === to) return { status: 200, body: { flights: [], note: 'Origin and destination match.' } };

  const limited = checkLimit(callerKey(headers));
  if (limited) return limited;

  try {
    // Priced for one adult so the amount is unambiguously per person.
    const data = await remember(`fares:${from}:${to}:${q.depart}:${q.ret}`, MEMO_MS.fares, async () => {
      const res = await fetch(`${IGNAV}/round-trip`, {
        method: 'POST',
        headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: from, destination: to, departure_date: q.depart, return_date: q.ret, adults: 1 }),
      });
      if (!res.ok) throw new Error(`Ignav ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return res.json();
    });

    const flights = (data.itineraries || [])
      .map((it) => ({
        id: it.ignav_id,
        price: it.price?.amount,
        currency: it.price?.currency || 'USD',
        verified: it.price?.status === 'verified',
        mixed: !!it.has_mixed_carriers,
        out: leg(it.outbound),
        back: leg(it.inbound),
      }))
      .filter((f) => f.id && f.out && Number.isFinite(f.price))
      // Nonstop both ways first, then flights with a layover; cheapest first
      // within each. Sorted before the cut so a pricier nonstop isn't dropped.
      .sort((a, b) => isNonstop(b) - isNonstop(a) || a.price - b.price)
      .slice(0, 12);

    return { status: 200, body: { flights, observedAt: data.observed_at || null, source: 'ignav' } };
  } catch (err) {
    return { status: 502, body: { error: 'provider_failed', detail: String(err?.message || err) } };
  }
}

/** Resolve the best booking URL for an itinerary: airline-direct first. */
export async function fareLink(id) {
  const key = process.env.IGNAV_API_KEY;
  if (!key) return notConfigured('Flight booking links', 'IGNAV_API_KEY');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(String(id || ''))) return bad('Unknown flight.');

  try {
    const res = await fetch(`${IGNAV}/booking-links`, {
      method: 'POST',
      headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ignav_id: id }),
    });
    if (res.status === 404) return { status: 404, body: { error: 'no_links' } };
    if (!res.ok) throw new Error(`Ignav ${res.status}`);
    const data = await res.json();
    // Ignav's examples give links without a scheme ("aa.com/booking/..."), so
    // add https:// where it's missing and drop anything that still isn't a web URL.
    const withScheme = (u) => {
      const s = String(u || '').trim();
      const full = /^https?:\/\//i.test(s) ? s.replace(/^http:/i, 'https:') : `https://${s}`;
      try { const p = new URL(full); return p.protocol === 'https:' && p.hostname.includes('.') ? p.href : null; } catch { return null; }
    };
    // Prefer one link that books both legs, then the airline itself, then the exact flight.
    const links = (data.booking_options || []).flatMap((o) => (o.links || []).map((l) => ({
      ...l, url: withScheme(l.url), bothLegs: !o.legs || o.legs.length !== 1,
    }))).filter((l) => l.url);
    const score = (l) => (l.bothLegs ? 0 : 100) + (l.provider_type === 'airline' ? 0 : 10) + (l.specificity === 'exact_flight' ? 0 : 1);
    links.sort((a, b) => score(a) - score(b));
    if (!links.length) return { status: 404, body: { error: 'no_links' } };
    return { status: 200, body: { url: links[0].url, provider: links[0].provider_name, direct: links[0].provider_type === 'airline' } };
  } catch (err) {
    return { status: 502, body: { error: 'provider_failed', detail: String(err?.message || err) } };
  }
}

/* ---------------- hotels ---------------- */

const toRad = (d) => (d * Math.PI) / 180;
function miles(aLat, aLon, bLat, bLon) {
  const dLat = toRad(bLat - aLat), dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

export async function searchHotels(q = {}, headers = {}) {
  const key = process.env.SERPAPI_KEY;
  if (!key) return notConfigured('Live hotel rates', 'SERPAPI_KEY');

  const place = String(q.place || '').slice(0, 80).trim();
  const lat = Number(q.lat), lon = Number(q.lon);
  const adults = Math.max(1, Math.min(Number(q.adults) || 2, 6));
  if (!place) return bad('place is required.');
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return bad('lat and lon are required.');
  if (!ISO_DATE.test(q.checkIn || '') || !ISO_DATE.test(q.checkOut || '')) return bad('checkIn and checkOut must be YYYY-MM-DD.');

  const limited = checkLimit(callerKey(headers));
  if (limited) return limited;

  try {
    const data = await remember(`hotels:${place}:${q.checkIn}:${q.checkOut}:${adults}`, MEMO_MS.hotels, async () => {
      const u = new URL(SERPAPI);
      u.search = new URLSearchParams({
        engine: 'google_hotels', q: `hotels near ${place}`, check_in_date: q.checkIn, check_out_date: q.checkOut,
        adults: String(adults), currency: 'USD', gl: 'us', hl: 'en', api_key: key,
      });
      const res = await fetch(u);
      if (!res.ok) throw new Error(`SerpApi ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(`SerpApi: ${json.error}`);
      return json;
    });

    const hotels = (data.properties || [])
      .filter((p) => p.gps_coordinates && p.rate_per_night && Number.isFinite(p.rate_per_night.extracted_lowest))
      .map((p) => ({
        name: p.name,
        miles: Math.round(miles(lat, lon, p.gps_coordinates.latitude, p.gps_coordinates.longitude) * 10) / 10,
        lat: p.gps_coordinates.latitude,
        lon: p.gps_coordinates.longitude,
        rate: p.rate_per_night.extracted_lowest,
        rating: p.overall_rating || null,
        stars: p.extracted_hotel_class || null,
        type: p.type || 'hotel',
        url: /^https?:\/\//.test(p.link || '') ? p.link : null,
      }))
      .filter((h) => h.miles <= 40)
      .sort((a, b) => a.miles - b.miles)
      .slice(0, 12);

    return { status: 200, body: { hotels, source: 'serpapi-google-hotels' } };
  } catch (err) {
    return { status: 502, body: { error: 'provider_failed', detail: String(err?.message || err) } };
  }
}

/* ---------------- stay-and-play resorts ----------------
   Google's "hotels near <town>" list often leaves out the resort itself, so
   each resort property is looked up by name. A search by an exact property
   name can come back as that property's own page (top-level fields) rather
   than a list, so both shapes are handled. */

const STOP = new Set(['the', 'at', 'a', 'of', 'and', 'on', 'hotel', 'resort', 'resorts', 'inn', 'lodge', 'spa', 'golf', 'club', '&']);
const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
/** Share of the wanted name's distinctive words found in the candidate's name. */
export function nameMatch(wanted, candidate) {
  const w = words(wanted), c = new Set(words(candidate));
  if (!w.length) return 0;
  return w.filter((x) => c.has(x)).length / w.length;
}

export async function searchResort(q = {}, headers = {}) {
  const key = process.env.SERPAPI_KEY;
  if (!key) return notConfigured('Live hotel rates', 'SERPAPI_KEY');
  const name = String(q.resort || '').slice(0, 100).trim();
  const place = String(q.place || '').slice(0, 80).trim();
  const lat = Number(q.lat), lon = Number(q.lon);
  const adults = Math.max(1, Math.min(Number(q.adults) || 2, 6));
  if (!name || !place) return bad('resort and place are required.');
  if (!ISO_DATE.test(q.checkIn || '') || !ISO_DATE.test(q.checkOut || '')) return bad('checkIn and checkOut must be YYYY-MM-DD.');

  const limited = checkLimit(callerKey(headers));
  if (limited) return limited;

  try {
    const data = await remember(`resort:${name}:${place}:${q.checkIn}:${q.checkOut}:${adults}`, MEMO_MS.hotels, async () => {
      const u = new URL(SERPAPI);
      u.search = new URLSearchParams({
        engine: 'google_hotels', q: `${name} ${place}`, check_in_date: q.checkIn, check_out_date: q.checkOut,
        adults: String(adults), currency: 'USD', gl: 'us', hl: 'en', api_key: key,
      });
      const res = await fetch(u);
      if (!res.ok) throw new Error(`SerpApi ${res.status}`);
      const json = await res.json();
      if (json.error && !/hasn't returned any results/i.test(json.error)) throw new Error(`SerpApi: ${json.error}`);
      return json;
    });

    // Either the property's own page, or a list to pick the best name match from.
    let p = null;
    if (data.name && !data.properties) p = data;
    else {
      const scored = (data.properties || []).map((x) => ({ x, s: nameMatch(name, x.name) })).filter((y) => y.s >= 0.5).sort((a, b) => b.s - a.s);
      p = scored.length ? scored[0].x : null;
    }
    if (!p) return { status: 200, body: { resort: { name, found: false } } };
    const g = p.gps_coordinates || {};
    const rate = p.rate_per_night && Number.isFinite(p.rate_per_night.extracted_lowest) ? p.rate_per_night.extracted_lowest : null;
    return {
      status: 200,
      body: {
        resort: {
          name, found: true, listedAs: p.name, rate,
          rating: p.overall_rating || null, stars: p.extracted_hotel_class || null,
          url: /^https?:\/\//.test(p.link || '') ? p.link : null,
          lat: Number.isFinite(g.latitude) ? g.latitude : null, lon: Number.isFinite(g.longitude) ? g.longitude : null,
          miles: Number.isFinite(g.latitude) && Number.isFinite(lat) && Number.isFinite(lon) ? Math.round(miles(lat, lon, g.latitude, g.longitude) * 10) / 10 : null,
        },
      },
    };
  } catch (err) {
    return { status: 502, body: { error: 'provider_failed', detail: String(err?.message || err) } };
  }
}
