// Spend control for the metered flight provider.
//
// The client rations its own calls, but a client is just a web page — anyone
// can bypass it by calling /api/flights directly. These limits sit on the
// server, where the visitor cannot reach them.
//
// IMPORTANT CAVEAT: serverless functions run in short-lived instances, so this
// state is per-instance and resets. It reliably stops a single visitor hammering
// one instance, and it caps a runaway loop. It is NOT a guaranteed global
// ceiling across a busy site. The only hard backstop is a spend cap set in the
// provider's own dashboard — configure that too.

const WINDOW_MS = 60_000;
const DEFAULT_PER_VISITOR_PER_MIN = 12;
const DEFAULT_DAILY_CEILING = 500;

const visitors = new Map();
let dayKey = '';
let dayCount = 0;

const today = () => new Date().toISOString().slice(0, 10);

function num(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Best-effort caller identity. Behind a CDN the real client is in a header. */
export function callerKey(headers = {}) {
  const get = (k) => headers[k] || headers[k.toLowerCase()] || '';
  const fwd = String(get('x-nf-client-connection-ip') || get('x-forwarded-for') || '');
  return fwd.split(',')[0].trim() || 'unknown';
}

/**
 * Returns null when the call may proceed, or a {status, body} rejection.
 * Counts the call as spent when it allows it.
 */
export function checkLimit(key) {
  const perVisitor = num('FLIGHT_CALLS_PER_MINUTE', DEFAULT_PER_VISITOR_PER_MIN);
  const daily = num('FLIGHT_CALLS_PER_DAY', DEFAULT_DAILY_CEILING);

  const d = today();
  if (d !== dayKey) { dayKey = d; dayCount = 0; }

  if (dayCount >= daily) {
    return {
      status: 429,
      body: {
        error: 'daily_cap_reached',
        detail: 'Live fare lookups have reached the configured daily ceiling. Modeled estimates are still accurate enough to plan with.',
        retryAfter: 'tomorrow',
      },
    };
  }

  const now = Date.now();
  const hits = (visitors.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= perVisitor) {
    visitors.set(key, hits);
    return {
      status: 429,
      body: {
        error: 'rate_limited',
        detail: 'Too many fare lookups in a short window. Try again in a minute.',
        retryAfter: 60,
      },
    };
  }

  hits.push(now);
  visitors.set(key, hits);
  dayCount++;

  // Keep the map from growing without bound on a busy day.
  if (visitors.size > 5000) {
    for (const [k, v] of visitors) {
      if (!v.length || now - v[v.length - 1] > WINDOW_MS) visitors.delete(k);
    }
  }
  return null;
}

export function usageSnapshot() {
  return {
    day: dayKey || today(),
    callsToday: dayCount,
    dailyCeiling: num('FLIGHT_CALLS_PER_DAY', DEFAULT_DAILY_CEILING),
    perVisitorPerMinute: num('FLIGHT_CALLS_PER_MINUTE', DEFAULT_PER_VISITOR_PER_MIN),
    note: 'Per-instance counters. Set a spend cap in the provider dashboard as the real backstop.',
  };
}
