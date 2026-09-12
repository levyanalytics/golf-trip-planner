import { priceFlights } from '../../packages/server/src/flightHandler.js';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  let body = {};
  try { body = await req.json(); } catch { /* empty body is handled below */ }
  const headers = {};
  req.headers.forEach(function (v, k) { headers[k] = v; });
  const { status, body: payload } = await priceFlights(body, headers);
  return json(status, payload);
};

export const config = { path: '/api/flights' };
