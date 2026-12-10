import { searchHotels, searchResort } from '../../packages/server/src/tripData.js';

// GET /api/hotels?place=Monterey,%20CA&lat=..&lon=..&checkIn=..&checkOut=..&adults=2
// Cached at Netlify's edge for 6 hours: the same destination and dates count
// as one SerpApi search however many people open the page.
export default async (req) => {
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const headers = {};
  req.headers.forEach((v, k) => { headers[k] = v; });
  // ?resort=<property name> looks up one stay-and-play resort property by name.
  const { status, body } = q.resort ? await searchResort(q, headers) : await searchHotels(q, headers);
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(status === 200 ? { 'Netlify-CDN-Cache-Control': 'public, s-maxage=21600, stale-while-revalidate=3600' } : {}),
    },
  });
};

export const config = { path: '/api/hotels' };
