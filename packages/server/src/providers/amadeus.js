// Live flight pricing via the Amadeus Self-Service "Flight Offers Search" API.
// Requires AMADEUS_CLIENT_ID / AMADEUS_CLIENT_SECRET.
// Test host returns sandbox pricing; production host returns real fares.
import { ProviderError } from './interfaces.js';

const HOST = process.env.AMADEUS_HOST || 'https://test.api.amadeus.com';

let token = null;
let tokenExpiry = 0;

async function getToken() {
  if (token && Date.now() < tokenExpiry - 30_000) return token;
  const id = process.env.AMADEUS_CLIENT_ID;
  const secret = process.env.AMADEUS_CLIENT_SECRET;
  if (!id || !secret) throw new ProviderError('amadeus', 'missing AMADEUS_CLIENT_ID / AMADEUS_CLIENT_SECRET');
  const res = await fetch(`${HOST}/v1/security/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: id,
      client_secret: secret,
    }),
  });
  if (!res.ok) throw new ProviderError('amadeus', `token HTTP ${res.status}`);
  const json = await res.json();
  token = json.access_token;
  tokenExpiry = Date.now() + json.expires_in * 1000;
  return token;
}

export function createAmadeusFlights({ cache, currency = 'USD' } = {}) {
  return {
    name: 'amadeus:flight-offers',
    async price({ origin, destination, depart, returnDate, passengers = 1, cabin }) {
      const key = `air:${origin}:${destination}:${depart}:${returnDate}:${passengers}:${cabin || 'ECONOMY'}`;
      if (cache?.has(key)) return cache.get(key);

      const params = new URLSearchParams({
        originLocationCode: origin,
        destinationLocationCode: destination,
        departureDate: depart,
        adults: String(Math.min(passengers, 9)),
        currencyCode: currency,
        max: '20',
      });
      if (returnDate) params.set('returnDate', returnDate);
      if (cabin) params.set('travelClass', cabin);

      const res = await fetch(`${HOST}/v2/shopping/flight-offers?${params}`, {
        headers: { Authorization: `Bearer ${await getToken()}` },
      });
      if (!res.ok) throw new ProviderError('amadeus', `search HTTP ${res.status}`);
      const json = await res.json();

      const offers = (json.data || []).map((o) => ({
        total: Number(o.price.grandTotal),
        perPerson: Number(o.price.grandTotal) / Math.max(1, passengers),
        currency: o.price.currency,
        carriers: [...new Set(
          o.itineraries.flatMap((i) => i.segments.map((s) => s.carrierCode))
        )],
        stops: Math.max(...o.itineraries.map((i) => i.segments.length - 1)),
        source: 'amadeus',
      })).sort((a, b) => a.total - b.total);

      cache?.set(key, offers);
      return offers;
    },
  };
}

/**
 * Loyalty-aware ranking. Fares do not drop with status, so instead of faking a
 * discount this re-orders real offers to favour the carriers the group has
 * status with, and surfaces the premium for staying in-programme.
 */
export function rankOffersByLoyalty(offers, preferredCarriers = []) {
  if (!offers?.length) return offers;
  const cheapest = offers[0].total;
  return offers
    .map((o) => {
      const match = o.carriers.some((c) => preferredCarriers.includes(c));
      return { ...o, loyaltyMatch: match, premiumOverCheapest: Math.round(o.total - cheapest) };
    })
    .sort((a, b) => {
      if (a.loyaltyMatch !== b.loyaltyMatch) return a.loyaltyMatch ? -1 : 1;
      return a.total - b.total;
    });
}
