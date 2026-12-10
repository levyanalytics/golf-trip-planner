import { getDatabase } from '@netlify/database';
import {
  createTrip, getJoin, getPerson, getManage, saveAnswers, decline, rejoin, invite, removeSpot, sendItinerary, setAutoItinerary, testJob,
} from '../../packages/server/src/trips.js';
import { sendTripEmails } from '../../packages/server/src/email.js';

// Group trips API.
//   POST /api/trips                              save a trip (organizer)
//   GET  /api/trips/:friend                      Join trip page
//   GET  /api/trips/:friend/person/:token        "can't make it" page
//   POST /api/trips/:friend/answers|decline|rejoin
//   GET  /api/manage/:organizer                  organizer's private page
//   POST /api/manage/:organizer/invite|remove|itinerary|auto
//   POST /api/manage/:organizer/test             deploy previews only: run a daily job for this trip now

let db;
/** Deploy previews and branch deploys get the test button; the live site never does. */
const isPreview = (context) => {
  const c = context && context.deploy && context.deploy.context;
  return !!c && c !== 'production';
};
const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export default async (req, context) => {
  db ||= getDatabase();
  const parts = new URL(req.url).pathname.split('/').filter(Boolean); // ['api', 'trips'|'manage', token, action?, arg?]
  const [, area, token, action, arg] = parts;
  let body = {};
  if (req.method === 'POST') {
    try { body = await req.json(); } catch { return json(400, { error: 'bad_request', detail: 'Expected JSON.' }); }
  }
  // Links in emails point back at whichever site sent them (live site or a preview).
  const ctx = { origin: new URL(req.url).origin, send: (tripId, messages) => sendTripEmails(db, tripId, messages) };
  try {
    let out;
    if (area === 'trips' && !token && req.method === 'POST') out = await createTrip(db, body, ctx);
    else if (area === 'trips' && token && !action && req.method === 'GET') out = await getJoin(db, token);
    else if (area === 'trips' && action === 'person' && req.method === 'GET') out = await getPerson(db, token, arg);
    else if (area === 'trips' && action === 'answers' && req.method === 'POST') out = await saveAnswers(db, token, body, ctx);
    else if (area === 'trips' && action === 'decline' && req.method === 'POST') out = await decline(db, token, body, ctx);
    else if (area === 'trips' && action === 'rejoin' && req.method === 'POST') out = await rejoin(db, token, body, ctx);
    else if (area === 'manage' && token && !action && req.method === 'GET') {
      out = await getManage(db, token);
      if (out.status === 200) out.body.testJobs = isPreview(context);
    }
    else if (area === 'manage' && action === 'invite' && req.method === 'POST') out = await invite(db, token, body, ctx);
    else if (area === 'manage' && action === 'remove' && req.method === 'POST') out = await removeSpot(db, token, body, ctx);
    else if (area === 'manage' && action === 'itinerary' && req.method === 'POST') out = await sendItinerary(db, token, ctx);
    else if (area === 'manage' && action === 'auto' && req.method === 'POST') out = await setAutoItinerary(db, token, body, ctx);
    else if (area === 'manage' && action === 'test' && req.method === 'POST' && isPreview(context)) out = await testJob(db, token, body, ctx);
    else out = { status: 404, body: { error: 'not_found' } };
    return json(out.status, out.body);
  } catch (err) {
    console.error('trips api error', req.method, area, action || '', err && err.message);
    return json(500, { error: 'server_error', detail: 'Something went wrong saving that. Try again.' });
  }
};

export const config = {
  path: ['/api/trips', '/api/trips/*', '/api/manage/*'],
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
