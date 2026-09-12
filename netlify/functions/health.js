import { healthPayload } from '../../packages/server/src/flightHandler.js';

export default async () => new Response(JSON.stringify(healthPayload()), {
  status: 200,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export const config = { path: '/api/health' };
