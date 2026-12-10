import { fareLink } from '../../packages/server/src/tripData.js';

// GET /api/fare-link?id=<ignav_id>&fallback=<url>
// Looks up the booking link only when someone clicks (each lookup is billed),
// then redirects straight to the airline's site. If no link comes back, it
// sends them to the fallback search link instead of an error page.
export default async (req) => {
  const u = new URL(req.url);
  const fallback = u.searchParams.get('fallback') || '';
  const safeFallback = /^https:\/\/(www\.)?(google\.com\/travel|aa\.com|delta\.com|united\.com|southwest\.com|alaskaair\.com)\//.test(fallback)
    ? fallback : 'https://www.google.com/travel/flights';
  const { status, body } = await fareLink(u.searchParams.get('id'));
  const target = status === 200 ? body.url : safeFallback;
  return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
};

export const config = { path: '/api/fare-link' };
