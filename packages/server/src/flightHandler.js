// Platform-agnostic flight pricing. Both the Netlify and Vercel wrappers call
// this, so the logic lives in exactly one place.
//
// The Amadeus key is read from the environment and never leaves the server.
// Anyone who can load the page can read anything inside it, and Amadeus bills
// per call — so this endpoint exists solely to keep the key off the client.

import { createAmadeusFlights, rankOffersByLoyalty } from './providers/amadeus.js';
import { checkLimit, callerKey, usageSnapshot } from './rateLimit.js';

const cache = new Map();
let provider = null;

const CARRIERS = new Set(['AA', 'DL', 'UA', 'WN', 'AS']);

export function healthPayload() {
  const host = process.env.AMADEUS_HOST || 'https://test.api.amadeus.com';
  return {
    ok: true,
    flightPricing: process.env.AMADEUS_CLIENT_ID ? 'configured' : 'not configured (modeled estimates in use)',
    environment: host.includes('test.') ? 'test (cached sample fares)' : 'production (live fares)',
    usage: usageSnapshot(),
    checkedAt: new Date().toISOString(),
  };
}

export async function priceFlights(body = {}, headers = {}) {
  if (!process.env.AMADEUS_CLIENT_ID || !process.env.AMADEUS_CLIENT_SECRET) {
    return {
      status: 503,
      body: {
        error: 'not_configured',
        detail: 'Flight pricing is off. Add AMADEUS_CLIENT_ID and AMADEUS_CLIENT_SECRET in your host dashboard. The page uses modeled estimates until then.',
      },
    };
  }

  const { origin, destination, depart, returnDate, passengers = 1, airline } = body;
  if (!origin || !destination || !depart) {
    return { status: 400, body: { error: 'missing_fields', detail: 'origin, destination and depart are required.' } };
  }
  if (origin === destination) {
    return { status: 200, body: { offers: [], perPerson: 0, live: true, note: 'Origin and destination match — no flight needed.' } };
  }

  // Spend control runs after validation (so malformed calls cost nothing) and
  // before the provider (so a rejected call never bills).
  const limited = checkLimit(callerKey(headers));
  if (limited) return limited;

  try {
    provider ||= createAmadeusFlights({ cache });
    const offers = await provider.price({
      origin, destination, depart, returnDate,
      passengers: Math.max(1, Math.min(Number(passengers) || 1, 9)),
    });

    const ranked = rankOffersByLoyalty(offers, CARRIERS.has(airline) ? [airline] : []);
    const best = ranked[0] || null;

    // Test-environment fares are cached samples. Labeling them as live would
    // put a number that cannot be booked next to a dollar sign.
    const isTest = (process.env.AMADEUS_HOST || 'https://test.api.amadeus.com').includes('test.');

    return {
      status: 200,
      body: {
        offers: ranked.slice(0, 5),
        perPerson: best ? Math.round(best.perPerson) : null,
        live: !isTest,
        environment: isTest ? 'test' : 'production',
        note: isTest
          ? 'Amadeus test environment: cached sample fares, not bookable prices.'
          : 'Live fares from Amadeus production.',
      },
    };
  } catch (err) {
    return { status: 502, body: { error: 'provider_failed', detail: String(err?.message || err) } };
  }
}
