import { getDatabase } from '@netlify/database';
import {
  createTrip, getJoin, getPerson, getManage, saveAnswers, decline, rejoin, invite, removeSpot,
} from '../../packages/server/src/trips.js';

// Group trips API.
//   POST /api/trips                              save a trip (organizer)
//   GET  /api/trips/:friend                      Join trip page
//   GET  /api/trips/:friend/person/:token        "can't make it" page
//   POST /api/trips/:friend/answers|decline|rejoin
//   GET  /api/manage/:organizer                  organizer's private page
//   POST /api/manage/:organizer/invite|remove

let db;
const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export default async (req) => {
  db ||= getDatabase();
  const parts = new URL(req.url).pathname.split('/').filter(Boolean); // ['api', 'trips'|'manage', token, action?, arg?]
  const [, area, token, action, arg] = parts;
  let body = {};
  if (req.method === 'POST') {
    try { body = await req.json(); } catch { return json(400, { error: 'bad_request', detail: 'Expected JSON.' }); }
  }
  try {
    let out;
    if (area === 'trips' && !token && req.method === 'POST') out = await createTrip(db, body);
    else if (area === 'trips' && token && !action && req.method === 'GET') out = await getJoin(db, token);
    else if (area === 'trips' && action === 'person' && req.method === 'GET') out = await getPerson(db, token, arg);
    else if (area === 'trips' && action === 'answers' && req.method === 'POST') out = await saveAnswers(db, token, body);
    else if (area === 'trips' && action === 'decline' && req.method === 'POST') out = await decline(db, token, body);
    else if (area === 'trips' && action === 'rejoin' && req.method === 'POST') out = await rejoin(db, token, body);
    else if (area === 'manage' && token && !action && req.method === 'GET') out = await getManage(db, token);
    else if (area === 'manage' && action === 'invite' && req.method === 'POST') out = await invite(db, token, body);
    else if (area === 'manage' && action === 'remove' && req.method === 'POST') out = await removeSpot(db, token, body);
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
