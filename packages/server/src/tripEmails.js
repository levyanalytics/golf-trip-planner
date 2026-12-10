// The emails Fourball sends for a group trip. Each builder returns one message
// for email.js to send. Wording follows the build notes ("Emails Fourball sends").

const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const isoDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const day = (iso) => new Date(isoDate(iso) + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const short = (iso) => new Date(isoDate(iso) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const year = (iso) => isoDate(iso).slice(0, 4);
const name = (email) => String(email || '').split('@')[0];
/** The name a friend gave on the Join page, or the front of their email. */
const whoOf = (inv) => (inv && inv.display_name) || name(inv && inv.email);
/** "13:05" or "2027-05-06T13:05:00" -> "1:05 PM" */
function clock(v) {
  const m = /(\d{2}):(\d{2})/.exec(String(v || ''));
  if (!m) return '';
  const h = +m[1];
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}
const AIRLINES = { AA: 'American', DL: 'Delta', UA: 'United', WN: 'Southwest', AS: 'Alaska', B6: 'JetBlue', F9: 'Frontier', NK: 'Spirit', G4: 'Allegiant', HA: 'Hawaiian', SY: 'Sun Country', MX: 'Breeze', XP: 'Avelo' };
const airline = (l) => AIRLINES[l && l.carrierCode] || (l && (l.carrier || l.carrierCode)) || 'Flight';

export function rangeText(t) {
  const s = isoDate(t.start_date), e = isoDate(t.end_date);
  return `${day(s)} – ${day(e)}, ${year(e)}`;
}
function shortRange(t) {
  const s = isoDate(t.start_date), e = isoDate(t.end_date);
  return s.slice(0, 7) === e.slice(0, 7) ? `${short(s)}–${+e.slice(8)}` : `${short(s)}–${short(e)}`;
}
export function flightText(f) {
  if (!f || !f.out) return 'Not booked yet';
  const o = f.out, b = f.back;
  const nums = (o.flights || []).join('/');
  return `${airline(o)} ${nums}: ${o.from} ${clock(o.depart)} → ${o.to} ${clock(o.arrive)}`
    + (b ? `; back ${b.from} ${clock(b.depart)} → ${b.to} ${clock(b.arrive)}` : '');
}
/** "the Airbnb", "the VRBO", or "the rental" */
export function stayWord(t) {
  const u = String(t.stay_url || '').toLowerCase();
  if (u.includes('airbnb')) return 'the Airbnb';
  if (u.includes('vrbo')) return 'the VRBO';
  return 'the rental';
}
const links = (origin, t) => ({
  join: `${origin}/#join/${t.friend_token}`,
  manage: `${origin}/#manage/${t.organizer_token}`,
  cant: (inv) => `${origin}/#cant/${t.friend_token}-${inv.token}`,
});
function availText(t, avail) {
  const out = [];
  const d = new Date(isoDate(t.start_date) + 'T12:00:00Z'), end = new Date(isoDate(t.end_date) + 'T12:00:00Z');
  while (d <= end) {
    const k = d.toISOString().slice(0, 10), a = (avail || {})[k] || {};
    out.push(`  ${day(k)}: ${a.no ? "can't golf" : a.am && a.pm ? 'AM or PM' : a.am ? 'AM' : a.pm ? 'PM' : 'no answer'}`);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out.join('\n');
}

export function inviteEmail(t, inv, origin) {
  const L = links(origin, t), org = t.organizer_name;
  return {
    kind: 'invite', to: [inv.email], replyTo: t.organizer_email,
    subject: `${org} invited you to a golf trip: ${t.destination_name}, ${shortRange(t)}`,
    title: `${org} invited you to a golf trip`,
    paras: [
      `${org} is putting together a golf trip to ${t.destination_name} and wants you in.`,
      `${rangeText(t)}. The group lands at ${t.arrival_airport} around ${clock(t.group_arrive_local)} on ${day(t.start_date)} and leaves around ${clock(t.group_depart_local)} on ${day(t.end_date)}.`,
      `The group is staying at ${t.stay_name}.`,
      `Join the trip to book your flight, confirm where you're staying, and tell ${org} which courses you want and when you can play.`,
    ],
    cta: { label: 'Join the trip', url: L.join },
    links: [{ label: `Can't make it this time? Let ${org} know`, url: L.cant(inv) }],
  };
}

export function savedEmail(t, count, origin) {
  const L = links(origin, t);
  return {
    kind: 'invite', to: [t.organizer_email],
    subject: `Your ${t.destination_name} trip is saved`,
    title: 'Your trip is saved',
    paras: [
      `${t.destination_name}, ${rangeText(t)}. Fourball emailed ${count === 1 ? 'your friend' : `all ${count} friends`} a Join trip invite.`,
      "Keep this email. The button below opens your private organizer page, where you'll see everyone's answers. Don't forward it.",
    ],
    cta: { label: 'Open your organizer page', url: L.manage },
    links: [{ label: "Your friends' link, if you want to share it yourself", url: L.join }],
  };
}

export function responseEmail(t, inv, first, origin) {
  const L = links(origin, t), who = whoOf(inv);
  const stay = inv.stay === 'group' ? `Staying at ${t.stay_name}` : `Staying at ${inv.other_stay_name || 'somewhere else'}`;
  const courses = (inv.courses || []).join(', ') || 'No preference';
  return {
    kind: 'response', to: [t.organizer_email], replyTo: inv.email,
    subject: `${who} ${first ? 'answered' : 'updated their answers'}: ${t.destination_name} trip`,
    title: `${who} ${first ? 'joined the trip' : 'changed their answers'}`,
    paras: [`${who} (${inv.email}) ${first ? 'sent their answers' : 'updated their answers'} for ${t.destination_name}.`],
    block: `Flight: ${flightText(inv.flight)}\nStay: ${stay}\nCourses: ${courses}\nAvailability:\n${availText(t, inv.avail)}`,
    cta: { label: "See everyone's answers", url: L.manage },
  };
}

/** Someone's choice pushed the rental cost up for everyone staying there. */
export function optOutEmail(t, inv, before, after, recipients) {
  const who = whoOf(inv), cost = t.stay_total_cost_cents / 100;
  const oldShare = cost / before, newShare = cost / after;
  return {
    kind: 'opt_out', to: recipients, replyTo: t.organizer_email,
    subject: `${who} can't stay at ${stayWord(t)}`,
    title: `${who} can't stay at ${stayWord(t)}`,
    paras: [
      `${who} can't stay at ${stayWord(t)}, so the cost is going up ${money(newShare - oldShare)} per person. Please contact ${t.organizer_name} with any questions.`,
      `New share: ${money(newShare)} per person (was ${money(oldShare)}).`,
    ],
  };
}

export function declineEmail(t, inv, note, origin) {
  const L = links(origin, t), who = whoOf(inv);
  return {
    kind: 'decline', to: [t.organizer_email], replyTo: inv.email,
    subject: `${who} can't make the trip: ${t.destination_name}`,
    title: `${who} can't make the trip`,
    paras: [
      `${who} (${inv.email}) can't make the ${t.destination_name} trip.`,
      ...(note ? [`Their note: "${note}"`] : []),
      `${t.stay_type === 'rental' ? "Their spot is held for now, so the rental split hasn't changed. " : ''}From your organizer page you can replace them with someone new${t.stay_type === 'rental' ? ' or remove the spot' : ''}.`,
    ],
    cta: { label: 'Open your organizer page', url: L.manage },
  };
}

export function rejoinEmail(t, inv, origin) {
  const L = links(origin, t), who = whoOf(inv);
  return {
    kind: 'rejoin', to: [t.organizer_email], replyTo: inv.email,
    subject: `${who} can make it after all: ${t.destination_name} trip`,
    title: `${who} can make it after all`,
    paras: [
      `${who} (${inv.email}) changed their mind and is back in.`,
      inv.responded_at ? "Their earlier answers still stand. You'll get an email if they change them." : "You'll get their answers by email once they send them.",
    ],
    cta: { label: 'Open your organizer page', url: L.manage },
  };
}

export function spotRemovedEmail(t, inv, before, after, recipients) {
  const who = whoOf(inv), cost = t.stay_total_cost_cents / 100;
  const oldShare = cost / before, newShare = cost / after;
  return {
    kind: 'spot_removed', to: recipients, replyTo: t.organizer_email,
    subject: `Cost update: ${t.destination_name} trip`,
    title: 'The rental cost has changed',
    paras: [
      `${who} can't make the trip, so ${stayWord(t)} is now split ${after} ways and the cost is going up ${money(newShare - oldShare)} per person. Please contact ${t.organizer_name} with any questions.`,
      `New share: ${money(newShare)} per person (was ${money(oldShare)}).`,
    ],
  };
}

/** The combined itinerary for the whole group. `people` are the invitees still on the trip. */
/** opts.onlyResponded: send to the organizer and people who have answered (the 7-day email).
    opts.subject: override the subject line. */
export function itineraryEmail(t, people, why, origin, opts = {}) {
  const L = links(origin, t);
  const lines = [
    `Group lands at ${t.arrival_airport} around ${clock(t.group_arrive_local)} on ${day(t.start_date)} and leaves around ${clock(t.group_depart_local)} on ${day(t.end_date)}.`,
    `Stay: ${t.stay_name}`, '',
    `${t.organizer_name} (organizer)`, `  Flight: ${flightText(t.organizer_flight)}`, `  Stay: ${t.stay_name}`, '',
  ];
  for (const p of people) {
    lines.push(whoOf(p));
    if (p.declined_at) { lines.push("  Can't make it", ''); continue; }
    if (!p.responded_at) { lines.push("  Hasn't responded yet", ''); continue; }
    lines.push(`  Flight: ${flightText(p.flight)}`, `  Stay: ${p.stay === 'group' ? t.stay_name : p.other_stay_name || 'Elsewhere'}`, '');
  }
  const going = people.filter((p) => !p.declined_at && (!opts.onlyResponded || p.responded_at)).map((p) => p.email);
  return {
    kind: 'itinerary', to: [t.organizer_email, ...going], replyTo: t.organizer_email,
    subject: opts.subject || `Your ${t.destination_name} trip itinerary`,
    title: `${t.destination_name} · ${rangeText(t)}`,
    paras: [`Here's who's flying in when and where everyone's staying. ${why}`],
    block: lines.join('\n').trim(),
    cta: { label: 'See the trip', url: L.join },
  };
}
