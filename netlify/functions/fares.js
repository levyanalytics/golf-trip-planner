import { searchFares } from '../../packages/server/src/tripData.js';

// GET /api/fares?from=DFW&to=MRY&depart=2027-05-06&ret=2027-05-09
// Successful answers are cached at Netlify's edge for 30 minutes, so a group
// opening the same trip page pays for one search, not one each.
export default async (req) => {
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const headers = {};
  req.headers.forEach((v, k) => { headers[k] = v; });
  const { status, body } = await searchFares(q, headers);
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(status === 200 ? { 'Netlify-CDN-Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=600' } : {}),
    },
  });
};

export const config = { path: '/api/fares' };
