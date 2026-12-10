// Group trips: saving a trip, friends' answers, "can't make it", and the
// organizer's private page.
//
// Three kinds of link, each a random token:
//   friend token     #join/<friendToken>          shared by everyone invited
//   personal token   #cant/<friendToken>-<token>  one per invitee
//   organizer token  #manage/<organizerToken>     the organizer's private page
//
// Every handler takes the database client and plain input, and returns
// { status, body }, so the Netlify function stays a thin router.

import { randomBytes } from 'node:crypto';
import {
  inviteEmail, savedEmail, responseEmail, optOutEmail, declineEmail, rejoinEmail, spotRemovedEmail, itineraryEmail,
} from './tripEmails.js';

// ctx = { origin, send(tripId, messages) -> { sent, failed } }. Without one, nothing is emailed.
const NO_EMAIL = { origin: '', send: async () => ({ sent: 0, failed: 0 }) };

const hex = (n) => randomBytes(n).toString('hex');
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const IATA = /^[A-Z]{3}$/;
const HHMM = /^\d{2}:\d{2}$/;
const TOKEN = /^[0-9a-f]{12,64}$/;
const MAX_FRIENDS = 15;

const ok = (body) => ({ status: 200, body });
const bad = (detail) => ({ status: 400, body: { error: 'bad_request', detail } });
const notFound = () => ({ status: 404, body: { error: 'not_found' } });
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const cents = (dollars) => (Number.isFinite(+dollars) && +dollars >= 0 ? Math.round(+dollars * 100) : null);
const dollars = (c) => (c == null ? null : c / 100);
const cleanEmail = (e) => str(e, 254).toLowerCase();

/** A flight as the trip page shows it, trimmed to what we keep. */
function cleanFlight(f) {
  if (!f || typeof f !== 'object' || !f.out) return null;
  const leg = (l) => l && ({
    depart: str(l.depart, 25), arrive: str(l.arrive, 25), from: str(l.from, 3).toUpperCase(), to: str(l.to, 3).toUpperCase(),
    stops: Math.max(0, Math.min(5, +l.stops || 0)), via: Array.isArray(l.via) ? l.via.slice(0, 5).map((x) => str(x, 3)) : [],
    minutes: Number.isFinite(+l.minutes) ? +l.minutes : null, carrier: str(l.carrier, 60), carrierCode: str(l.carrierCode, 3),
    flights: Array.isArray(l.flights) ? l.flights.slice(0, 6).map((x) => str(x, 8)) : [],
  });
  return { id: str(f.id, 80), price: Number.isFinite(+f.price) ? +f.price : null, out: leg(f.out), back: leg(f.back) };
}

/** Who still counts toward the trip: not replaced by someone else, not removed. */
const live = (i) => !i.replaced_at && !i.removed_at;

/** How many ways the rental splits: the original group, minus removed spots and
    people staying elsewhere, plus people added later once they opt in. A
    declined spot is held until it's replaced or removed. */
function splitCount(groupSize, invitees) {
  let n = groupSize;
  for (const i of invitees) {
    if (i.replaced_at) continue; // the replacement holds the spot
    if (i.removed_at) { if (!i.added_later) n -= 1; continue; }
    const s = i.stay;
    if (i.added_later) { if (s === 'group') n += 1; continue; }
    if (s && s !== 'group') n -= 1;
  }
  return Math.max(1, n);
}

async function tx(db, fn) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/* ---------------- create ---------------- */

export async function createTrip(db, input = {}, ctx = NO_EMAIL) {
  const organizerName = str(input.organizerName, 80);
  const organizerEmail = cleanEmail(input.organizerEmail);
  const friends = [...new Set((Array.isArray(input.friends) ? input.friends : []).map(cleanEmail))]
    .filter((e) => e && e !== organizerEmail);
  const flight = cleanFlight(input.flight);
  const s = input.stay || {};
  const stayType = s.type === 'rental' ? 'rental' : s.type === 'hotel' ? 'hotel' : null;

  const problems = [];
  if (!organizerName) problems.push('your name');
  if (!EMAIL.test(organizerEmail)) problems.push('your email');
  if (!friends.length) problems.push("at least one friend's email");
  if (friends.some((e) => !EMAIL.test(e))) problems.push('valid friend emails');
  if (friends.length > MAX_FRIENDS) problems.push(`no more than ${MAX_FRIENDS} friends`);
  if (!str(input.destinationId, 60) || !str(input.destinationName, 120)) problems.push('a destination');
  if (!ISO_DATE.test(input.start || '') || !ISO_DATE.test(input.end || '') || input.end < input.start) problems.push('trip dates');
  const groupSize = Math.round(+input.groupSize);
  if (!(groupSize >= 2 && groupSize <= 16)) problems.push('a group size of 2 to 16');
  if (!IATA.test(input.homeAirport || '') || !IATA.test(input.arrivalAirport || '')) problems.push('airports');
  if (!HHMM.test(input.arrive || '') || !HHMM.test(input.depart || '')) problems.push("the group's arrival and departure times");
  if (!flight) problems.push('the flight you booked');
  if (!stayType || !str(s.name, 200)) problems.push("the group's stay");
  if (stayType === 'rental' && !(+s.totalCost > 0)) problems.push("the rental's total cost");
  if (problems.length) return bad(`Missing or invalid: ${problems.join(', ')}.`);

  const friendToken = hex(12), organizerToken = hex(16);
  const lat = Number.isFinite(+s.lat) ? +s.lat : null, lon = Number.isFinite(+s.lon) ? +s.lon : null;
  const url = /^https?:\/\//i.test(str(s.url, 500)) ? str(s.url, 500) : null;

  const out = await tx(db, async (c) => {
    const { rows: [trip] } = await c.query(
      `INSERT INTO trips (friend_token, organizer_token, organizer_name, organizer_email, destination_id, destination_name,
         start_date, end_date, group_size, budget_per_person_cents, organizer_home_airport, arrival_airport,
         group_arrive_local, group_depart_local, organizer_flight, stay_type, stay_name, stay_url, stay_lat, stay_lon,
         stay_bedrooms, stay_total_cost_cents, stay_nightly_rate_cents, stay_photo_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       RETURNING id`,
      [friendToken, organizerToken, organizerName, organizerEmail, str(input.destinationId, 60), str(input.destinationName, 120),
        input.start, input.end, groupSize, cents(input.budget), input.homeAirport, input.arrivalAirport,
        input.arrive, input.depart, JSON.stringify(flight), stayType, str(s.name, 200), url, lat, lon,
        Number.isFinite(+s.bedrooms) && +s.bedrooms > 0 ? Math.round(+s.bedrooms) : null,
        stayType === 'rental' ? cents(s.totalCost) : null, stayType === 'hotel' ? cents(s.nightlyRate) : null,
        stayType === 'rental' && /^https:\/\//i.test(str(s.photo, 1000)) ? str(s.photo, 1000) : null],
    );
    const invitees = [];
    for (const email of friends) {
      const token = hex(9);
      await c.query('INSERT INTO invitees (trip_id, email, token, invited_at) VALUES ($1,$2,$3,clock_timestamp())', [trip.id, email, token]);
      invitees.push({ email, token });
    }
    return { tripId: trip.id, invitees };
  });
  const { rows: [t] } = await db.pool.query('SELECT * FROM trips WHERE id = $1', [out.tripId]);
  const emailed = await ctx.send(t.id, [
    ...out.invitees.map((inv) => inviteEmail(t, inv, ctx.origin)),
    savedEmail(t, out.invitees.length, ctx.origin),
  ]);
  return { status: 201, body: { friendToken, organizerToken, invited: out.invitees.map((i) => i.email), emailed } };
}

/* ---------------- reading ---------------- */

async function loadTrip(db, column, token) {
  if (!TOKEN.test(String(token || ''))) return null;
  const col = column === 'organizer' ? 'organizer_token' : 'friend_token';
  const { rows } = await db.pool.query(`SELECT * FROM trips WHERE ${col} = $1`, [token]);
  return rows[0] || null;
}

async function loadInvitees(db, tripId) {
  const { rows: invitees } = await db.pool.query(
    `SELECT i.*, r.home_airport, r.travelers, r.arrival_airport, r.flight, r.stay, r.other_stay_name, r.other_stay_url
       FROM invitees i LEFT JOIN responses r ON r.invitee_id = i.id
      WHERE i.trip_id = $1 ORDER BY i.invited_at, i.email`, [tripId]);
  const ids = invitees.map((i) => i.id);
  const courses = ids.length ? (await db.pool.query('SELECT * FROM course_interests WHERE invitee_id = ANY($1)', [ids])).rows : [];
  const avail = ids.length ? (await db.pool.query("SELECT invitee_id, to_char(day, 'YYYY-MM-DD') AS day, slot FROM availability WHERE invitee_id = ANY($1)", [ids])).rows : [];
  return invitees.map((i) => {
    const a = {};
    for (const row of avail.filter((x) => x.invitee_id === i.id)) {
      const d = (a[row.day] ||= {});
      d[row.slot === 'cant' ? 'no' : row.slot] = true;
    }
    return { ...i, courses: courses.filter((x) => x.invitee_id === i.id).map((x) => x.course_id), avail: a };
  });
}

const hm = (t) => String(t || '').slice(0, 5);
const isoDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

function tripPublic(t, invitees) {
  return {
    organizer: t.organizer_name,
    destinationId: t.destination_id, destinationName: t.destination_name,
    start: isoDate(t.start_date), end: isoDate(t.end_date), groupSize: t.group_size,
    homeAirport: t.organizer_home_airport, airport: t.arrival_airport,
    arrive: hm(t.group_arrive_local), depart: hm(t.group_depart_local),
    flight: t.organizer_flight,
    stay: {
      type: t.stay_type, name: t.stay_name, url: t.stay_url, lat: t.stay_lat, lon: t.stay_lon, bedrooms: t.stay_bedrooms, photo: t.stay_photo_url,
      totalCost: dollars(t.stay_total_cost_cents), nightlyRate: dollars(t.stay_nightly_rate_cents),
    },
    split: splitCount(t.group_size, invitees),
    itinerarySentAt: t.itinerary_sent_at,
  };
}

function answersOf(i) {
  if (!i.responded_at) return null;
  return {
    home: i.home_airport, travelers: i.travelers, airport: i.arrival_airport, flight: i.flight,
    stay: i.stay === 'group' ? 'in' : 'h:' + (i.other_stay_name || 'Elsewhere'),
    courses: i.courses, avail: i.avail,
  };
}

/** The Join trip page: the plan, and everyone still on the trip. */
export async function getJoin(db, friendToken) {
  const t = await loadTrip(db, 'friend', friendToken);
  if (!t) return notFound();
  const invitees = await loadInvitees(db, t.id);
  return ok({
    ...tripPublic(t, invitees),
    friends: invitees.filter(live).map((i) => ({
      email: i.email, name: i.display_name || null, declined: !!i.declined_at, note: i.declined_at ? i.decline_note : null, extra: i.added_later, answers: answersOf(i),
    })),
  });
}

/** The "can't make it" page: one person, by their personal token. */
export async function getPerson(db, friendToken, token) {
  const t = await loadTrip(db, 'friend', friendToken);
  if (!t || !TOKEN.test(String(token || ''))) return notFound();
  const { rows: [i] } = await db.pool.query('SELECT * FROM invitees WHERE trip_id = $1 AND token = $2', [t.id, token]);
  if (!i) return notFound();
  return ok({
    organizer: t.organizer_name, destinationName: t.destination_name, start: isoDate(t.start_date), end: isoDate(t.end_date),
    email: i.email, declined: !!i.declined_at, filled: !live(i),
  });
}

/** The organizer's private page: everything, including who's on the trip. */
export async function getManage(db, organizerToken) {
  const t = await loadTrip(db, 'organizer', organizerToken);
  if (!t) return notFound();
  const invitees = await loadInvitees(db, t.id);
  const byId = Object.fromEntries(invitees.map((i) => [i.id, i]));
  return ok({
    ...tripPublic(t, invitees),
    friendToken: t.friend_token, organizerEmail: t.organizer_email,
    autoItinerary: await autoStatus(db, t),
    deleteAfter: isoDate(t.delete_after),
    friends: invitees.filter(live).map((i) => ({
      id: i.id, email: i.email, name: i.display_name || null, extra: i.added_later, declined: !!i.declined_at, note: i.decline_note,
      replaces: i.replaces_invitee_id && byId[i.replaces_invitee_id] ? byId[i.replaces_invitee_id].email : null,
      answers: answersOf(i),
    })),
  });
}

/* ---------------- friends ---------------- */

async function findInvitee(db, tripId, { email, token }) {
  if (token && TOKEN.test(String(token))) {
    const { rows: [i] } = await db.pool.query('SELECT * FROM invitees WHERE trip_id = $1 AND token = $2', [tripId, token]);
    return i || null;
  }
  const e = cleanEmail(email);
  if (!e) return null;
  const { rows: [i] } = await db.pool.query('SELECT * FROM invitees WHERE trip_id = $1 AND email = $2', [tripId, e]);
  return i || null;
}

export async function saveAnswers(db, friendToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'friend', friendToken);
  if (!t) return notFound();
  const i = await findInvitee(db, t.id, { email: input.email });
  if (!i || !live(i)) return { status: 404, body: { error: 'not_invited', detail: "That email isn't on this trip." } };
  if (i.declined_at) return { status: 409, body: { error: 'declined', detail: "You've said you can't make it. Switch back in first." } };

  const displayName = str(input.name, 60);
  if (!displayName) return bad('Add your name.');
  const stayIn = input.stay === 'in';
  const otherName = stayIn ? null : str(String(input.stay || '').replace(/^h:/, ''), 200);
  if (!stayIn && !otherName) return bad('Say where you are staying.');
  const home = IATA.test(input.home || '') ? input.home : null;
  const arrivalAirport = IATA.test(input.airport || '') ? input.airport : null;
  const travelers = Math.max(1, Math.min(9, Math.round(+input.travelers) || 1));
  const flight = cleanFlight(input.flight);
  const courses = [...new Set((Array.isArray(input.courses) ? input.courses : []).map((c) => str(c, 120)).filter(Boolean))].slice(0, 40);
  const start = isoDate(t.start_date), end = isoDate(t.end_date);
  const avail = [];
  for (const [day, a] of Object.entries(input.avail || {})) {
    if (!ISO_DATE.test(day) || day < start || day > end || !a) continue;
    if (a.no) avail.push([day, 'cant']);
    else { if (a.am) avail.push([day, 'am']); if (a.pm) avail.push([day, 'pm']); }
  }

  const before = splitCount(t.group_size, await loadInvitees(db, t.id));
  const first = !i.responded_at;
  await tx(db, async (c) => {
    await c.query(
      `INSERT INTO responses (invitee_id, home_airport, travelers, arrival_airport, flight, stay, other_stay_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (invitee_id) DO UPDATE SET home_airport = EXCLUDED.home_airport, travelers = EXCLUDED.travelers,
         arrival_airport = EXCLUDED.arrival_airport, flight = EXCLUDED.flight, stay = EXCLUDED.stay, other_stay_name = EXCLUDED.other_stay_name`,
      [i.id, home, travelers, arrivalAirport, flight ? JSON.stringify(flight) : null, stayIn ? 'group' : 'other', otherName],
    );
    await c.query('DELETE FROM course_interests WHERE invitee_id = $1', [i.id]);
    for (const id of courses) await c.query('INSERT INTO course_interests (invitee_id, course_id, course_name) VALUES ($1,$2,$2)', [i.id, id]);
    await c.query('DELETE FROM availability WHERE invitee_id = $1', [i.id]);
    for (const [day, slot] of avail) await c.query('INSERT INTO availability (invitee_id, day, slot) VALUES ($1,$2,$3)', [i.id, day, slot]);
    await c.query('UPDATE invitees SET responded_at = now(), display_name = $2 WHERE id = $1', [i.id, displayName]);
  });
  const now = await loadInvitees(db, t.id);
  const after = splitCount(t.group_size, now);
  const me = now.find((x) => x.id === i.id);
  const messages = [responseEmail(t, me, first, ctx.origin)];
  if (t.stay_type === 'rental' && t.stay_total_cost_cents && after < before) {
    const staying = now.filter((x) => live(x) && !x.declined_at && x.id !== i.id && x.stay === 'group').map((x) => x.email);
    messages.push(optOutEmail(t, me, before, after, [t.organizer_email, ...staying]));
  }
  const emailed = await ctx.send(t.id, messages);
  await maybeItinerary(db, t, ctx);
  return ok({ saved: true, first, split: { before, after }, emailed });
}

export async function decline(db, friendToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'friend', friendToken);
  if (!t) return notFound();
  const i = await findInvitee(db, t.id, input);
  if (!i) return notFound();
  if (!live(i)) return { status: 409, body: { error: 'filled', detail: 'This spot has been filled.' } };
  const note = str(input.note, 1000) || null;
  if (i.declined_at) return ok({ declined: true, email: i.email });
  const displayName = str(input.name, 60) || i.display_name || null;
  await db.pool.query('UPDATE invitees SET declined_at = now(), decline_note = $2, display_name = $3 WHERE id = $1', [i.id, note, displayName]);
  i.display_name = displayName;
  const emailed = await ctx.send(t.id, [declineEmail(t, i, note, ctx.origin)]);
  await maybeItinerary(db, t, ctx);
  return ok({ declined: true, email: i.email, emailed });
}

export async function rejoin(db, friendToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'friend', friendToken);
  if (!t) return notFound();
  const i = await findInvitee(db, t.id, input);
  if (!i) return notFound();
  if (!live(i)) return { status: 409, body: { error: 'filled', detail: 'This spot has been filled.' } };
  if (!i.declined_at) return ok({ rejoined: true, email: i.email, answered: !!i.responded_at });
  await db.pool.query('UPDATE invitees SET declined_at = NULL, decline_note = NULL WHERE id = $1', [i.id]);
  const emailed = await ctx.send(t.id, [rejoinEmail(t, i, ctx.origin)]);
  return ok({ rejoined: true, email: i.email, answered: !!i.responded_at, emailed });
}

/* ---------------- organizer ---------------- */

/** Invite more people, or one person into a declined person's spot. */
export async function invite(db, organizerToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'organizer', organizerToken);
  if (!t) return notFound();
  const emails = [...new Set((Array.isArray(input.emails) ? input.emails : [input.emails]).map(cleanEmail).filter(Boolean))];
  if (!emails.length) return bad('Enter at least one email.');
  const badOnes = emails.filter((e) => !EMAIL.test(e));
  if (badOnes.length) return bad(`Check this email: ${badOnes.join(', ')}`);
  const invitees = await loadInvitees(db, t.id);
  const taken = emails.filter((e) => e === t.organizer_email || invitees.some((i) => live(i) && i.email === e));
  if (taken.length) return { status: 409, body: { error: 'already_on_trip', detail: `Already on the trip: ${taken.join(', ')}` } };
  if (invitees.filter(live).length + emails.length > MAX_FRIENDS + 5) return bad('That is more people than a trip can hold.');

  let replacing = null;
  if (input.replaces) {
    replacing = invitees.find((i) => i.id === input.replaces && live(i));
    if (!replacing) return notFound();
    if (!replacing.declined_at) return bad("Only someone who can't make it can be replaced.");
    if (emails.length !== 1) return bad('Replace one person with one email.');
  }

  const added = await tx(db, async (c) => {
    if (replacing) await c.query('UPDATE invitees SET replaced_at = now() WHERE id = $1', [replacing.id]);
    const out = [];
    for (const email of emails) {
      const token = hex(9);
      const extra = replacing ? !!replacing.added_later : true;
      // Someone invited before and since removed or replaced comes back as a fresh invite.
      const { rows: [row] } = await c.query(
        `INSERT INTO invitees (trip_id, email, token, added_later, replaces_invitee_id, invited_at) VALUES ($1,$2,$3,$4,$5,clock_timestamp())
         ON CONFLICT (trip_id, email) DO UPDATE SET token = EXCLUDED.token, added_later = EXCLUDED.added_later,
           replaces_invitee_id = EXCLUDED.replaces_invitee_id, removed_at = NULL, replaced_at = NULL, declined_at = NULL,
           decline_note = NULL, responded_at = NULL, invited_at = clock_timestamp()
         RETURNING id`,
        [t.id, email, token, extra, replacing ? replacing.id : null],
      );
      await c.query('DELETE FROM responses WHERE invitee_id = $1', [row.id]);
      await c.query('DELETE FROM course_interests WHERE invitee_id = $1', [row.id]);
      await c.query('DELETE FROM availability WHERE invitee_id = $1', [row.id]);
      out.push({ email, token });
    }
    return out;
  });
  const emailed = await ctx.send(t.id, added.map((inv) => inviteEmail(t, inv, ctx.origin)));
  return ok({ invited: added.map((x) => x.email), replaced: replacing ? replacing.email : null, emailed });
}

export async function removeSpot(db, organizerToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'organizer', organizerToken);
  if (!t) return notFound();
  const invitees = await loadInvitees(db, t.id);
  const i = invitees.find((x) => x.id === input.id && live(x));
  if (!i) return notFound();
  if (!i.declined_at) return bad("Only someone who can't make it can have their spot removed.");
  const before = splitCount(t.group_size, invitees);
  await db.pool.query('UPDATE invitees SET removed_at = now() WHERE id = $1', [i.id]);
  const now = await loadInvitees(db, t.id);
  const after = splitCount(t.group_size, now);
  let emailed = { sent: 0, failed: 0 };
  if (t.stay_type === 'rental' && t.stay_total_cost_cents && after !== before) {
    const staying = now.filter((x) => live(x) && !x.declined_at && x.stay === 'group').map((x) => x.email);
    emailed = await ctx.send(t.id, [spotRemovedEmail(t, i, before, after, [t.organizer_email, ...staying])]);
  }
  await maybeItinerary(db, t, ctx);
  return ok({ removed: i.email, split: { before, after }, emailed });
}

/* ---------------- itinerary ---------------- */

/** Everyone still on the trip has answered or said they can't make it: send it once. */
async function maybeItinerary(db, t, ctx) {
  const people = (await loadInvitees(db, t.id)).filter(live);
  if (!people.length || !people.every((p) => p.responded_at || p.declined_at)) return null;
  const { rows } = await db.pool.query('UPDATE trips SET itinerary_sent_at = now() WHERE id = $1 AND itinerary_sent_at IS NULL RETURNING id', [t.id]);
  if (!rows.length) return null;
  return ctx.send(t.id, [itineraryEmail(t, people, 'Everyone has responded, so here it is.', ctx.origin)]);
}

/** The organizer's "Send itinerary now" button. */
export async function sendItinerary(db, organizerToken, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'organizer', organizerToken);
  if (!t) return notFound();
  const people = (await loadInvitees(db, t.id)).filter(live);
  await db.pool.query('UPDATE trips SET itinerary_sent_at = now() WHERE id = $1', [t.id]);
  const emailed = await ctx.send(t.id, [itineraryEmail(t, people, `${t.organizer_name} sent this so everyone has the latest plan.`, ctx.origin)]);
  return ok({ sent: true, emailed });
}

/* ---------------- 7-day itinerary and cleanup ---------------- */
// One daily job, at 9 AM Central (netlify/functions/daily-trips.js):
//   1. Trips 7 days out: the latest itinerary goes to the organizer and everyone
//      who has answered, even if one went out before. Skipped if the organizer
//      turned it off, or if the trip was saved on or after its 7-day date.
//   2. Trips more than 30 days past their end date are deleted, with
//      everything that belongs to them.

const CENTRAL = 'America/Chicago';
const TODAY_C = `(now() AT TIME ZONE '${CENTRAL}')::date`;
const SAVED_C = `(created_at AT TIME ZONE '${CENTRAL}')::date`;

/** What the organizer's page says about the 7-day email. */
async function autoStatus(db, t) {
  const { rows: [r] } = await db.pool.query(
    `SELECT to_char(auto_itinerary_on, 'YYYY-MM-DD') AS on_date, auto_itinerary_enabled AS enabled, auto_itinerary_sent_at AS sent_at,
            ${SAVED_C} >= auto_itinerary_on AS saved_late,
            ${TODAY_C} > auto_itinerary_on OR (${TODAY_C} = auto_itinerary_on AND extract(hour FROM now() AT TIME ZONE '${CENTRAL}') >= 9) AS past
       FROM trips WHERE id = $1`, [t.id]);
  const state = r.sent_at ? 'sent' : r.saved_late || r.past ? 'passed' : r.enabled ? 'scheduled' : 'off';
  return { date: r.on_date, enabled: r.enabled, sentAt: r.sent_at, state };
}

/** The organizer's on/off toggle. */
export async function setAutoItinerary(db, organizerToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'organizer', organizerToken);
  if (!t) return notFound();
  if (typeof input.on !== 'boolean') return bad('Say on or off.');
  await db.pool.query('UPDATE trips SET auto_itinerary_enabled = $2 WHERE id = $1', [t.id, input.on]);
  return ok({ autoItinerary: await autoStatus(db, { ...t, auto_itinerary_enabled: input.on }) });
}

/** Claim and send one trip's 7-day email. Returns null if it was already sent. */
async function sendWeekOut(db, t, ctx) {
  const { rows } = await db.pool.query(
    'UPDATE trips SET auto_itinerary_sent_at = now(), itinerary_sent_at = now() WHERE id = $1 AND auto_itinerary_sent_at IS NULL RETURNING id', [t.id]);
  if (!rows.length) return null;
  const people = (await loadInvitees(db, t.id)).filter(live);
  return ctx.send(t.id, [itineraryEmail(t, people, 'The trip is one week out, so here is the latest plan.', ctx.origin, {
    onlyResponded: true, subject: `One week out: your ${t.destination_name} trip itinerary`,
  })]);
}

/** Trips whose 7-day email is due today. */
export async function dueWeekOut(db) {
  const { rows } = await db.pool.query(
    `SELECT * FROM trips
      WHERE auto_itinerary_enabled AND auto_itinerary_sent_at IS NULL
        AND auto_itinerary_on = ${TODAY_C}
        AND ${SAVED_C} < auto_itinerary_on`);
  return rows;
}

/** Delete trips more than 30 days past their end. Invitees, answers and the email log go with them. */
export async function deleteExpired(db) {
  const { rows } = await db.pool.query(`DELETE FROM trips WHERE delete_after < ${TODAY_C} RETURNING id`);
  return rows.length;
}

export async function runDailyJobs(db, ctx = NO_EMAIL) {
  let sent = 0, failed = 0;
  for (const t of await dueWeekOut(db)) {
    try {
      const r = await sendWeekOut(db, t, ctx);
      if (r) { sent += r.sent; failed += r.failed; }
    } catch (err) { failed += 1; console.error('7-day itinerary failed', t.id, err && err.message); }
  }
  const deleted = await deleteExpired(db);
  return { sent, failed, deleted };
}

/** Deploy previews only: run a job for one trip now, ignoring the date. */
export async function testJob(db, organizerToken, input = {}, ctx = NO_EMAIL) {
  const t = await loadTrip(db, 'organizer', organizerToken);
  if (!t) return notFound();
  if (input.job === 'week-out') {
    if (!t.auto_itinerary_enabled) return bad('The 7-day email is turned off for this trip.');
    await db.pool.query('UPDATE trips SET auto_itinerary_sent_at = NULL WHERE id = $1', [t.id]);
    const emailed = await sendWeekOut(db, t, ctx);
    return ok({ job: 'week-out', emailed });
  }
  if (input.job === 'delete') {
    await db.pool.query('DELETE FROM trips WHERE id = $1', [t.id]);
    return ok({ job: 'delete', deleted: 1 });
  }
  return bad('Unknown job.');
}

export { splitCount };
