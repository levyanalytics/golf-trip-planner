import { readListing } from '../../packages/server/src/listing.js';

// GET /api/listing?url=<Airbnb or VRBO link>
// -> { blocked: false, title, photo, bedrooms } or { blocked: true }
export default async (req) => {
  const url = new URL(req.url).searchParams.get('url') || '';
  const { status, body } = await readListing(url);
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};

export const config = {
  path: '/api/listing',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
