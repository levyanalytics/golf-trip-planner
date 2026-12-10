/* App logic. The pipeline functions (search, cost, season) are inlined from
   packages/core/src by scripts/bundle-web.mjs, so the browser and the server
   run identical filter code. */

const AMENITY_COPY = {
  sightseeing: ['Sightseeing', 'Parks, museums, scenery worth a non-golf morning'],
  nightlife: ['Bars & nightlife', 'Somewhere to go after the round'],
  sports: ['Live sports', 'Pro or major-college teams in town'],
  dining: ['Dining', 'Restaurants beyond the clubhouse'],
};
const ACCESS_LABEL = { resort: 'resort', public: 'public', semi: 'semi-private', private: 'private' };
const BOOKING_COPY = {
  online: ['Book online', 'Public tee times you can reserve on a website'],
  resort: ['Through the resort', 'Tied to a stay \u2014 usually a stay-and-play package'],
  phone:  ['By phone', 'You have to call the club'],
};
const BOOKING_SHORT = { online: 'online', resort: 'resort', phone: 'call' };
const LODGING_STYLES = {
  any:    ['No preference', 'Show everywhere'],
  onsite: ['On the golf resort', 'Sleep where you play \u2014 rooms on the property'],
  nearby: ['Hotels or rentals nearby', 'Separate lodging: hotels, or a real short-term rental market'],
};
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

const $ = (id) => document.getElementById(id);
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');

const state = {
  groupSize: 4,
  budgets: [1e6, 1e6, 1e6, 1e6], // the pipeline's per-golfer caps are unused; one budget below
  budget: 2500,
  origin: 'DFW',
  start: '',
  end: '',
  amenities: [],
  bookingChannels: ['online', 'resort', 'phone'],
  lodgingStyle: 'any',
  hideOffSeason: false,
  sort: 'quality',
  loyalty: { airline: '', airlineStatus: 'none', hotel: '', hotelStatus: 'none' },
};

/* ---------- boot ---------- */
function defaultDates() {
  // Next spring Thursday-Sunday: the shape a real golf trip takes.
  const now = new Date();
  const y = now.getMonth() >= 4 ? now.getFullYear() + 1 : now.getFullYear();
  const d = new Date(Date.UTC(y, 4, 1));
  while (d.getUTCDay() !== 4) d.setUTCDate(d.getUTCDate() + 1);
  const end = new Date(d);
  end.setUTCDate(end.getUTCDate() + 3);
  return [d.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
}

function init() {
  const [s, e] = defaultDates();
  state.start = s;
  state.end = e;
  $('start').value = s;
  $('end').value = e;

  const gs = $('groupSize');
  for (let i = 2; i <= 16; i++) {
    gs.insertAdjacentHTML('beforeend', `<option value="${i}"${i === state.groupSize ? ' selected' : ''}>${i} golfers</option>`);
  }

  const origin = $('origin');
  const hubs = AIRPORTS.filter((a) => a.tier === 'L' || a.tier === 'M')
    .sort((a, b) => a.city.localeCompare(b.city));
  for (const a of hubs) {
    origin.insertAdjacentHTML('beforeend',
      `<option value="${a.iata}"${a.iata === state.origin ? ' selected' : ''}>${a.city}, ${a.state} (${a.iata})</option>`);
  }

  const am = $('amenities');
  for (const [key, [label, help]] of Object.entries(AMENITY_COPY)) {
    am.insertAdjacentHTML('beforeend', `
      <label class="check" for="am-${key}">
        <input type="checkbox" id="am-${key}" value="${key}">
        <span>${label}<em>${help}</em></span>
      </label>`);
  }

  const bk = $('booking');
  for (const [key, [label, help]] of Object.entries(BOOKING_COPY)) {
    bk.insertAdjacentHTML('beforeend', `
      <label class="check" for="bk-${key}">
        <input type="checkbox" id="bk-${key}" value="${key}" checked>
        <span>${label}<em>${help}</em></span>
      </label>`);
  }

  const ls = $('lodgingStyle');
  for (const [key, [label, help]] of Object.entries(LODGING_STYLES)) {
    ls.insertAdjacentHTML('beforeend', `
      <label class="check" for="ls-${key}">
        <input type="radio" name="lodgingStyle" id="ls-${key}" value="${key}"${key === 'any' ? ' checked' : ''}>
        <span>${label}<em>${help}</em></span>
      </label>`);
  }

  renderMap();
  renderFunnel();
  renderBudgets();
  bind();
  run();
}

function bind() {
  $('groupSize').addEventListener('change', (ev) => {
    state.groupSize = Number(ev.target.value);
    resizeBudgets();
    renderBudgets();
    run();
  });
  $('origin').addEventListener('change', (ev) => { state.origin = ev.target.value; run(); });
  $('start').addEventListener('change', (ev) => { state.start = ev.target.value; run(); });
  $('end').addEventListener('change', (ev) => { state.end = ev.target.value; run(); });
  $('sort').addEventListener('change', (ev) => { state.sort = ev.target.value; run(); });
  $('hideOffSeason').addEventListener('change', (ev) => { state.hideOffSeason = ev.target.checked; run(); });
  $('amenities').addEventListener('change', () => {
    state.amenities = [...document.querySelectorAll('#amenities input:checked')].map((i) => i.value);
    run();
  });
  $('booking').addEventListener('change', () => {
    state.bookingChannels = [...document.querySelectorAll('#booking input:checked')].map((i) => i.value);
    run();
  });
  $('lodgingStyle').addEventListener('change', (ev) => {
    state.lodgingStyle = ev.target.value;
    run();
  });
  for (const id of ['airline', 'airlineStatus', 'hotel', 'hotelStatus']) {
    $(id).addEventListener('change', (ev) => { state.loyalty[id] = ev.target.value; run(); });
  }
}

function resizeBudgets() {
  state.budgets = Array(state.groupSize).fill(1e6);
}

function renderBudgets() {
  const el = $('budget');
  el.value = state.budget;
  el.oninput = () => { state.budget = Number(el.value) || 0; run(); };
}

function renderBinding() {}

/* Contour lines of a green, drawn behind the hero. Colors come from CSS variables
   so the map follows light and dark mode. */
function renderMap(id = 'map') {
  const svg = $(id);
  if (!svg) return;
  let out = '';
  for (let i = 1; i <= 14; i++) {
    const r = i * 34, pts = [];
    for (let a = 0; a <= 64; a++) {
      const t = a / 64 * Math.PI * 2, w = 1 + 0.08 * Math.sin(t * 3 + i) + 0.05 * Math.cos(t * 5 - i * 0.7);
      pts.push(`${(930 + Math.cos(t) * r * 1.5 * w).toFixed(1)},${(200 + Math.sin(t) * r * w).toFixed(1)}`);
    }
    out += `<polyline points="${pts.join(' ')}" fill="none" style="stroke:${i < 4 ? 'var(--accent)' : 'var(--ring)'}" stroke-opacity="${i < 4 ? 0.55 - i * 0.1 : 0.9}" stroke-width="1"/>`;
  }
  svg.innerHTML = out + '<circle cx="930" cy="200" r="5" style="fill:var(--accent)"/>'
    + '<line x1="930" y1="200" x2="930" y2="150" style="stroke:var(--pole)" stroke-width="2"/>'
    + '<path d="M930 150 l22 8 l-22 8z" style="fill:var(--accent)"/>';
}

function renderFunnel() {
  const f = INDEX.floor;
  $('funnel').innerHTML = [
    [f.universeSize.toLocaleString(), 'Ranked courses'],
    [f.keptCourses, `Above the ${Math.round(INDEX.config.qualityFloorPercentile * 100)}% floor`],
    [f.playableAfterAccessFilter, 'Bookable'],
    [INDEX.destinations.length, 'Viable destinations'],
  ].map(([n, l]) => `<div><b class="num">${n}</b><span>${l}</span></div>`).join('');
}

/* ---------- search + render ---------- */
function run() {
  const airportsByIata = Object.fromEntries(AIRPORTS.map((a) => [a.iata, a]));
  const out = search(INDEX, {
    groupSize: state.groupSize,
    budgets: state.budgets,
    amenities: state.amenities,
    bookingChannels: state.bookingChannels,
    lodgingStyle: state.lodgingStyle,
    startDate: state.start,
    endDate: state.end,
    originIata: state.origin,
    loyalty: state.loyalty,
    airportsByIata,
  });

  // One per-person budget covers everything on the ground; flights are separate.
  let rows = out.results.map((r) => {
    const c = r.cost.perPerson;
    const ground = c.total - c.airfare;
    return { ...r, ground, withinBudget: ground <= state.budget, budgetHeadroom: state.budget - ground };
  });
  if (state.hideOffSeason) rows = rows.filter((r) => r.inSeason);

  const sorters = {
    quality: (a, b) => b.topScore - a.topScore,
    price: (a, b) => a.ground - b.ground,
    depth: (a, b) => b.courseCount - a.courseCount,
    drive: (a, b) => a.airports[0].driveMinutes - b.airports[0].driveMinutes,
  };
  rows = [...rows].sort((a, b) => {
    if (a.withinBudget !== b.withinBudget) return a.withinBudget ? -1 : 1;
    if (a.inSeason !== b.inSeason) return a.inSeason ? -1 : 1;
    return sorters[state.sort](a, b);
  });

  const fit = rows.filter((r) => r.withinBudget).length;
  $('resultCount').textContent = rows.length === 0
    ? 'No destinations match'
    : `${fit} of ${rows.length} destinations fit ${money(state.budget)} a head`;

  $('results').innerHTML = rows.length
    ? rows.map((r) => destRow(r, out.query)).join('')
    : `<div class="empty"><b>Nothing clears every filter.</b>
        ${state.bookingChannels.length === 1 && state.bookingChannels[0] === 'online'
          ? 'Online-only booking is the likely culprit — most of the top destination courses are sold through their resort. Try allowing those back in.'
          : 'Loosen the amenity requirements, widen the dates, or raise the budget.'}</div>`;

  $('note').innerHTML = `
    <b>How to read this.</b> Costs are modeled, not quoted: green fees from course tier and season,
    lodging from local inventory depth, airfare from distance band and airport size. Elite status does not
    cut fares, so it is applied where it actually pays — waived bag fees and a per-night resort-fee credit.
    Connect a flight provider for live pricing. Drive times are estimated from road-adjusted distance;
    plug in a routing provider to replace them. Index built ${new Date(INDEX.generatedAt).toLocaleDateString('en-US', { dateStyle: 'medium' })}.`;

  const byReason = {};
  for (const r of INDEX.rejected) (byReason[r.reason] ||= []).push(r.name);
  const REASON = {
    no_courses_above_floor: 'No course above the quality floor',
    no_airport_within_drive_time: `No airport within ${INDEX.config.maxDriveMinutes} minutes`,
    insufficient_quality_lodging: 'Not enough quality lodging',
  };
  $('rejected').innerHTML = Object.entries(byReason)
    .map(([k, names]) => `<li><b>${REASON[k] || k}</b> — ${names.sort().join(', ')}</li>`)
    .join('');

  LAST.rows = rows;
  LAST.query = out.query;
  renderPricingNote();
  scheduleHydrate(rows, out.query);
}

function destRow(r, q) {
  const c = r.cost.perPerson;
  const stripe = !r.inSeason ? 'off' : r.withinBudget === false ? 'over' : '';
  const ap = r.airports[0];
  const season = r.seasonMonths.length === 12
    ? 'Year-round'
    : `${MONTHS[r.seasonMonths[0] - 1]}–${MONTHS[r.seasonMonths[r.seasonMonths.length - 1] - 1]}`;

  const shown = r.courses.slice(0, 5);
  const hidden = r.courseCount - shown.length;

  const amenityBadges = Object.entries(r.amenities)
    .filter(([, v]) => v >= 2)
    .map(([k]) => `<span class="badge">${AMENITY_COPY[k][0]}</span>`)
    .join('');

  const headroom = r.budgetHeadroom === null ? ''
    : r.budgetHeadroom >= 0
      ? `<div class="headroom ok">${money(r.budgetHeadroom)} under budget</div>`
      : `<div class="headroom over">${money(-r.budgetHeadroom)} over budget</div>`;

  return `
  <article class="dest" id="dest-${r.id}">
    <div class="stripe ${stripe}"></div>
    <div class="dest-main">
      <div class="dest-title">
        <h3><a href="#trip/${r.id}">${r.name}</a></h3>
        <span class="state">${r.state}</span>
      </div>
      <div class="badges">
        <span class="badge air">${ap.iata} · ${ap.driveMinutes} min</span>
        <span class="badge ${r.inSeason ? 'ok' : 'warn'}">${r.inSeason ? 'In season' : 'Off season'} · ${season}</span>
        ${r.stayAndPlay && r.stayAndPlay.onSite
          ? `<span class="badge onsite" title="${r.stayAndPlay.resort}">Stay on site</span>` : ''}
        <span class="badge">${r.lodging.basis === 'resort_capacity'
          ? `${r.lodging.anchorResortRooms} resort rooms`
          : `${r.lodging.quality4Plus} quality hotels`}</span>
        ${amenityBadges}
      </div>
      <ul class="courses">
        ${shown.map((co) => `
          <li>
            <span class="rk">#${co.rank}</span>
            <span class="nm">${co.name}</span>
            <span class="ac ${co.booking}" title="${co.bookingNote || ''}">${BOOKING_SHORT[co.booking] || ACCESS_LABEL[co.access]}</span>
            <span class="sc">${co.score.toFixed(1)}</span>
          </li>`).join('')}
      </ul>
      ${hidden > 0 ? `<div class="more">+ ${hidden} more above the floor</div>` : ''}
      ${r.allCourseCount && r.allCourseCount > r.courseCount
        ? `<div class="more">${r.allCourseCount - r.courseCount} more here need a booking method you excluded</div>` : ''}
    </div>
    <div class="card">
      <div class="total">
        <div class="amt" id="tot-${r.id}">${money(r.ground)}</div>
        <div class="per">per golfer on the ground · ${q.tripNights} nights</div>
        <div class="grp">${money(r.ground * q.groupSize)} for ${q.groupSize}</div>
      </div>
      <div class="ledger">
        <div><span>Golf · ${q.tripRounds} rounds</span><span>${money(c.golf)}</span></div>
        <div><span>Lodging</span><span>${money(c.lodging)}</span></div>
        <div><span>Ground</span><span>${money(c.ground)}</span></div>
        <div><span>Food</span><span>${money(c.dining)}</span></div>
      </div>
      ${headroom}
      <div class="ledger flightline"><div><span>+ Flight from ${q.originIata}<em class="src" id="src-${r.id}">est.</em></span><span id="air-${r.id}">${money(c.airfare)}</span></div></div>
      <a class="plan" href="#trip/${r.id}">Plan this trip →</a>
    </div>
  </article>`;
}

/* ---------- live fares ----------
   The page works entirely on modeled estimates. If a flight backend is
   deployed alongside it, the top results are re-priced from real offers and
   relabeled. A missing or unconfigured backend is not an error here. */
let backendState = 'unknown'; // unknown | live | test | absent

/* Live fares cost money per call, so they are rationed three ways:
   1. debounced, so dragging a slider or typing a budget fetches nothing
   2. cached by route and dates, so re-renders and re-sorts are free
   3. capped at the top few results, since nobody books result #40
   The server rations them again — see packages/server/src/rateLimit.js. */
const FARE_CACHE = new Map();
const HYDRATE_DELAY_MS = 700;
const FARE_RESULTS = 3;
let hydrateTimer = null;
let hydrateToken = 0;

function fareKey(q, iata) {
  return [q.originIata, iata, state.start, state.end, state.groupSize].join('|');
}

/** Public entry point: never fetches immediately. */
function scheduleHydrate(rows, q) {
  clearTimeout(hydrateTimer);
  const token = ++hydrateToken;
  // Paint anything already cached right away — free, and usually most of them.
  applyCached(rows, q);
  hydrateTimer = setTimeout(function () { hydrateFares(rows, q, token); }, HYDRATE_DELAY_MS);
}

function applyCached(rows, q) {
  if (!q.originIata) return;
  for (const r of rows.slice(0, FARE_RESULTS)) {
    const dest = r.airports[0];
    if (!dest) continue;
    const hit = FARE_CACHE.get(fareKey(q, dest.iata));
    if (hit) paintFare(r, hit);
  }
}

function paintFare(r, data) {
  const c = r.cost.perPerson;
  const airEl = document.getElementById('air-' + r.id);
  const totEl = document.getElementById('tot-' + r.id);
  const srcEl = document.getElementById('src-' + r.id);
  if (airEl) airEl.textContent = money(data.perPerson);
  if (srcEl) {
    srcEl.textContent = data.live ? 'live' : 'sample';
    srcEl.className = 'src ' + (data.live ? 'live' : 'sample');
  }
}

async function hydrateFares(rows, q, token) {
  if (backendState === 'absent' || !q.originIata || !state.start) return;

  for (const r of rows.slice(0, FARE_RESULTS)) {
    if (token !== hydrateToken) return; // a newer search superseded this one
    const dest = r.airports[0];
    if (!dest || dest.iata === q.originIata) continue;

    const key = fareKey(q, dest.iata);
    if (FARE_CACHE.has(key)) { paintFare(r, FARE_CACHE.get(key)); continue; }

    try {
      const res = await fetch('/api/flights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          origin: q.originIata,
          destination: dest.iata,
          depart: state.start,
          returnDate: state.end,
          passengers: state.groupSize,
          airline: state.loyalty.airline,
        }),
      });
      if (res.status === 503 || res.status === 404) { backendState = 'absent'; return; }
      // 429 means the daily ceiling or the per-visitor limit is reached.
      // Modeled estimates are a fine answer; stop asking.
      if (res.status === 429) { backendState = 'capped'; renderPricingNote(); return; }
      if (!res.ok) continue;

      const data = await res.json();
      if (data.perPerson == null) continue;
      backendState = data.live ? 'live' : 'test';

      FARE_CACHE.set(key, data);
      if (token === hydrateToken) paintFare(r, data);
    } catch { backendState = 'absent'; return; }
  }
  renderPricingNote();
}

function renderPricingNote() {
  const el = $('pricing');
  if (!el) return;
  const map = {
    live: ['live', 'Airfare on the top results is quoted live from Amadeus. Everything else is modeled.'],
    test: ['sample', 'Amadeus is connected to its test environment, which returns cached sample fares — useful for checking the wiring, not for booking. Switch to production keys for real prices.'],
    absent: ['est', 'All costs are modeled. Connect a flight provider for live airfare.'],
    capped: ['est', 'Live fare lookups have hit today\'s limit, so these are modeled estimates. Prices on the providers\' own sites are unaffected.'],
    unknown: ['est', 'All costs are modeled.'],
  };
  const [cls, text] = map[backendState];
  el.className = 'pricing ' + cls;
  el.textContent = text;
}

/* ================= Trip booking page (#trip/<id>) =================
   The organizer books here, in order: Flights, Where the group stays, Courses,
   then Save trip & invite. Flights and hotels come live from /api/fares and
   /api/hotels; every Book button opens the airline's or hotel's own site.
   Saving the trip and emailing friends arrives in the next build step, so that
   button is shown but turned off. */

const LAST = { rows: [], query: null };
const AIRLINE_NAMES = { AA: 'American', DL: 'Delta', UA: 'United', WN: 'Southwest', AS: 'Alaska', B6: 'JetBlue', F9: 'Frontier', NK: 'Spirit', G4: 'Allegiant', HA: 'Hawaiian', SY: 'Sun Country', MX: 'Breeze', XP: 'Avelo' };
const HOW = { online: 'Book online', resort: 'Through resort', phone: 'Call the club' };
const PIN = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1v12M7 1l6 2.5L7 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDay = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const fmtShort = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const tripNights = () => Math.max(1, Math.round((Date.parse(state.end) - Date.parse(state.start)) / 864e5));
/** "2027-05-06T07:05:00" -> "7:05a" */
function fmtTime(local) {
  const m = /T(\d{2}):(\d{2})/.exec(local || '');
  if (!m) return '';
  const h = +m[1];
  return `${((h + 11) % 12) + 1}:${m[2]}${h < 12 ? 'a' : 'p'}`;
}
/** "2027-05-06T07:05:00" -> "07:05" for a time input */
const hhmm = (local) => { const m = /T(\d{2}:\d{2})/.exec(local || ''); return m ? m[1] : ''; };
/** "07:05" -> "7:05a" */
const nextDay = (a, b) => (a && b && b.slice(0, 10) > a.slice(0, 10) ? '<sup>+1</sup>' : '');
const fmtDur = (min) => (Number.isFinite(min) ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : '');
const stopsText = (l) => (l.stops === 0 ? 'Nonstop' : `${l.stops} stop${l.stops > 1 ? 's' : ''}${l.via && l.via.length ? ' (' + l.via.join(', ') + ')' : ''}`);
const airlineName = (l) => AIRLINE_NAMES[l.carrierCode] || l.carrier || l.carrierCode || 'Airline';
const emailOk = (x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x);

function freshTrip(id) {
  return {
    id, key: tripKey(id), airport: null, travelers: 1,
    flights: null, flightNote: '', flight: null, arrive: '', depart: '',
    stayMode: 'hotel', hotels: null, hotelNote: '', hotel: null,
    rental: { url: '', title: '', bedrooms: '', cost: '' },
    name: '', email: '', friends: '',
  };
}
const tripKey = (id) => [id, state.origin, state.start, state.end].join('|');
let trip = freshTrip(null);
let searchScrollY = 0;

/* ---------- routing ---------- */
function route() {
  const m = /^#trip\/([\w-]+)$/.exec(location.hash);
  const r = m && findDest(m[1]);
  if (m && !r) { history.replaceState(null, '', location.pathname); }
  if (!r) {
    const wasTrip = !$('tripView').hidden;
    $('tripView').hidden = true;
    $('searchView').hidden = false;
    document.title = 'Fourball — Golf trips your group can book';
    if (wasTrip) window.scrollTo(0, searchScrollY);
    return;
  }
  if (!$('searchView').hidden) searchScrollY = window.scrollY;
  $('searchView').hidden = true;
  $('tripView').hidden = false;
  window.scrollTo(0, 0);
  // New destination, or the search's airport or dates changed: start over.
  if (trip.key !== tripKey(r.id)) { trip = freshTrip(r.id); trip.airport = r.airports[0].iata; }
  document.title = `${r.name} · Fourball`;
  renderTrip(r);
  if (!trip.flights) loadFlights(r);
  if (!trip.hotels) loadHotels(r);
}
window.addEventListener('hashchange', route);

/** The destination as priced by the current search. If the filters hide it,
    price it with the filters relaxed so a shared link still opens. */
function findDest(id) {
  const hit = LAST.rows.find((x) => x.id === id);
  if (hit) return hit;
  if (!INDEX.destinations.some((d) => d.id === id)) return null;
  const out = search(INDEX, {
    groupSize: state.groupSize, budgets: state.budgets, amenities: [], bookingChannels: ['online', 'resort', 'phone'],
    lodgingStyle: 'any', startDate: state.start, endDate: state.end, originIata: state.origin, loyalty: state.loyalty,
    airportsByIata: Object.fromEntries(AIRPORTS.map((a) => [a.iata, a])),
  });
  const r = out.results.find((x) => x.id === id);
  if (!r) return null;
  const ground = r.cost.perPerson.total - r.cost.perPerson.airfare;
  return { ...r, ground, withinBudget: ground <= state.budget, budgetHeadroom: state.budget - ground };
}
const currentDest = () => (trip.id ? findDest(trip.id) : null);
function rerender() { const r = currentDest(); if (!r) return; const y = window.scrollY; renderTrip(r); window.scrollTo(0, y); }

/* ---------- page ---------- */
function renderTrip(r) {
  const n = state.groupSize, nights = tripNights();
  const place = hotelPlace(r);
  $('tripHero').innerHTML = `
    <a class="back" href="#">← All destinations</a>
    <h1>${esc(r.name)}</h1>
    <p class="tmeta"><b>${n} golfers</b> · from <b>${esc(state.origin)}</b> · <b>${fmtShort(state.start)}–${fmtShort(state.end)}, ${state.start.slice(0, 4)}</b> · ${nights} ${nights === 1 ? 'night' : 'nights'}</p>`;

  $('tripMain').innerHTML = `<div class="in grid">
  <div>
  <section class="sec" aria-labelledby="h-fl"><h2 id="h-fl"><i>1</i>Flights</h2>
    <p class="lede">Book your flight on the airline's site, then mark which one you booked. Its times become the group's arrival and departure.</p>
    <div class="ctl"><div>Travelers<div class="stepper"><button type="button" data-tv="-1" aria-label="Fewer travelers">−</button><span>${trip.travelers} ${trip.travelers === 1 ? 'traveler' : 'travelers'}</span><button type="button" data-tv="1" aria-label="More travelers">+</button></div></div></div>
    <div class="picker" role="group" aria-label="Fly into">${r.airports.slice(0, 3).map((a) => `<button type="button" class="pick" data-ap="${a.iata}" aria-pressed="${a.iata === trip.airport}">${a.iata} · ${esc(a.city)}<small>${a.driveMinutes} min to the courses</small></button>`).join('')}</div>
    ${trip.flight ? flightPin() : ''}
    <div id="flightList">${flightListHtml(r)}</div>
  </section>

  <section class="sec" aria-labelledby="h-st"><h2 id="h-st"><i>2</i>Where the group stays</h2>
    <div class="tabs" role="group" aria-label="Stay type"><button type="button" data-mode="hotel" aria-pressed="${trip.stayMode === 'hotel'}">Hotel</button><button type="button" data-mode="rental" aria-pressed="${trip.stayMode === 'rental'}">Airbnb or rental</button></div>
    ${trip.stayMode === 'hotel' ? `
      ${r.stayAndPlay && r.stayAndPlay.onSite ? `<div class="callout"><b>Stay on site: ${esc(r.stayAndPlay.resort)}.</b> Resort rooms usually come with tee-time access, so ask the resort for its stay-and-play package.</div>` : ''}
      <p class="lede">Pick the hotel for the group. Friends will see it pinned with its rate, plus nearby options.</p>
      ${trip.hotel ? `<div class="pin"><div class="tag">${PIN}The group's hotel</div><h3>${esc(trip.hotel.name)}</h3><p>From ${money(trip.hotel.rate)} a night · ${trip.hotel.miles} mi from ${esc(r.name)}</p></div>` : ''}
      <div id="hotelList">${hotelListHtml(r, place)}</div>`
    : `
      <p class="lede">Paste the listing link and fill in the details. Friends see it as the group's stay, with their share of the cost.</p>
      <label class="f">Listing link<input type="url" id="rUrl" placeholder="https://www.airbnb.com/rooms/…" value="${esc(trip.rental.url)}"></label>
      <div class="row2" style="margin-top:12px">
        <label class="f" style="grid-column:1/-1">Listing title<input type="text" id="rTitle" placeholder="Ocean-view home near the courses" value="${esc(trip.rental.title)}"></label>
        <label class="f">Bedrooms<input type="number" id="rBeds" min="1" value="${esc(trip.rental.bedrooms)}"></label>
        <label class="f">Total cost for the stay<input type="number" id="rCost" min="0" step="50" placeholder="e.g. 1800" value="${esc(trip.rental.cost)}"></label>
      </div>
      <div id="rentalPin">${rentalPinHtml()}</div>
      <p class="fine">Coming in a later update: Fourball fills in the title, photo and bedrooms from the link for you.</p>`}
  </section>

  <section class="sec" aria-labelledby="h-co"><h2 id="h-co"><i>3</i>Courses</h2>
    <p class="lede">You'll book tee times once friends share which courses they want and when they can play.</p>
    ${r.courses.map((c) => `<div class="crow"><span class="rk">#${c.rank}</span><span class="nm">${esc(c.name)}</span><span class="how ${c.booking}">${HOW[c.booking] || esc(c.access)}</span>${c.bookingNote ? `<span class="cn">${esc(c.bookingNote)}</span>` : ''}</div>`).join('')}
  </section>

  <section class="sec" aria-labelledby="h-sv"><h2 id="h-sv"><i>4</i>Save trip &amp; invite</h2>
    <p class="lede">Send this once your flight and the group's stay are set. Fourball emails each friend a Join trip link.</p>
    <div class="row2"><label class="f">Your name<input type="text" id="oName" value="${esc(trip.name)}" placeholder="Alex" autocomplete="name"></label><label class="f">Your email<input type="email" id="oEmail" value="${esc(trip.email)}" placeholder="you@example.com" autocomplete="email"></label></div>
    <label class="f" style="margin-top:12px">Friends' emails<textarea id="oFriends" placeholder="sam@example.com, jordan@example.com, chris@example.com">${esc(trip.friends)}</textarea></label>
    <button type="button" class="btn go big" style="margin-top:16px" disabled>Save trip &amp; send invites</button>
    <p class="fine">Coming next: saving the trip and emailing invites. Everything above already works.</p>
  </section>
  </div>
  <aside class="side"><div class="card" id="tripCost"></div></aside></div>`;
  renderTripCost(r);
  bindTrip();
}

function rentalPinHtml() {
  const n = state.groupSize, cost = +trip.rental.cost;
  if (!(cost > 0 && trip.rental.title.trim())) return '';
  return `<div class="pin" style="margin-top:16px;margin-bottom:0"><div class="tag">${PIN}The group's stay</div><h3>${esc(trip.rental.title)}</h3><p>${money(cost)} total · ${money(cost / n)} per person for ${n}</p></div>`;
}

function flightPin() {
  const f = trip.flight;
  return `<div class="pin"><div class="tag">${PIN}Your flight, sets the group's times</div>
    <h3>${esc(airlineName(f.out))} ${esc(f.out.flights.join(' / '))}</h3>
    <p>Out ${fmtDay(state.start)}: ${esc(f.out.from)} ${fmtTime(f.out.depart)} → ${esc(f.out.to)} ${fmtTime(f.out.arrive)}${f.back ? ` · Back ${fmtDay(state.end)}: ${esc(f.back.from)} ${fmtTime(f.back.depart)} → ${esc(f.back.to)} ${fmtTime(f.back.arrive)}` : ''}</p>
    <div class="row2" style="margin-top:12px"><label class="f">Group lands (${fmtDay(state.start)})<input type="time" id="gArr" value="${trip.arrive}"></label><label class="f">Group leaves (${fmtDay(state.end)})<input type="time" id="gDep" value="${trip.depart}"></label></div>
    <p class="fine">Adjust these if the group should aim for different times than your flight.</p></div>`;
}

function flightQuery() {
  return { from: state.origin, to: trip.airport, depart: state.start, ret: state.end, adults: trip.travelers };
}

function flightListHtml(r) {
  const q = flightQuery(), gf = googleFlightsUrl(q);
  if (q.from === q.to) return `<p class="fine">You're flying from ${esc(q.from)}, which is this trip's airport. No flight needed.</p>`;
  if (trip.flights === null) return '<div class="loading">Finding flights…</div>';
  if (trip.flights === 'unavailable') return `<div class="soon"><b>Live flight prices aren't available right now.</b> ${esc(trip.flightNote)}</div><a class="btn go" href="${gf}" target="_blank" rel="noopener">Compare flights on Google Flights ↗</a>`;
  if (!trip.flights.length) return `<div class="soon"><b>No round trips found ${esc(q.from)} → ${esc(q.to)} for these dates.</b> Try another airport above, or compare on Google Flights.</div><a class="btn" href="${gf}" target="_blank" rel="noopener">Google Flights ↗</a>`;
  return `<div class="offers">${trip.flights.map((f, i) => {
    const name = airlineName(f.out), chosen = trip.flight && trip.flight.id === f.id;
    const link = `/api/fare-link?${new URLSearchParams({ id: f.id, fallback: gf })}`;
    return `<div class="offer${chosen ? ' chosen' : ''}">
      <div class="who">${esc(name)}${f.mixed ? ' + partner' : ''}<span class="pill grey">${esc(f.out.flights.join(' / '))}</span></div>
      <div class="legs">
        <div>${fmtTime(f.out.depart)} → ${fmtTime(f.out.arrive)}${nextDay(f.out.depart, f.out.arrive)} <span class="m">· ${esc(f.out.from)}–${esc(f.out.to)} · ${stopsText(f.out)} · ${fmtDur(f.out.minutes)}</span></div>
        ${f.back ? `<div>${fmtTime(f.back.depart)} → ${fmtTime(f.back.arrive)}${nextDay(f.back.depart, f.back.arrive)} <span class="m">· ${esc(f.back.from)}–${esc(f.back.to)} · ${stopsText(f.back)} · ${fmtDur(f.back.minutes)}</span></div>` : ''}
      </div>
      <div class="price"><b>${money(f.price)}</b><small>per person</small></div>
      <div class="acts"><a class="btn go small" href="${link}" target="_blank" rel="noopener">Book on ${esc(name)} ↗</a><button type="button" class="btn small" data-fl="${i}">${chosen ? '✓ Booked this' : 'I booked this'}</button></div>
    </div>`;
  }).join('')}</div>
  <p class="fine">Nonstops first, then flights with a layover, cheapest first in each. Round trip, per person, as of the latest search. The airline's site shows the final fare${trip.travelers === 2 ? ' for both travelers' : trip.travelers > 2 ? ` for all ${trip.travelers} travelers` : ''}. <a href="${gf}" target="_blank" rel="noopener">Compare on Google Flights ↗</a></p>`;
}

function hotelListHtml(r, place) {
  if (trip.hotels === null) return '<div class="loading">Finding hotels…</div>';
  const gh = `https://www.google.com/travel/search?q=${encodeURIComponent('hotels near ' + place)}`;
  if (trip.hotels === 'unavailable') return `<div class="soon"><b>Live hotel rates aren't available right now.</b> ${esc(trip.hotelNote)}</div><a class="btn go" href="${gh}" target="_blank" rel="noopener">Search hotels near ${esc(place)} ↗</a>`;
  if (!trip.hotels.length) return `<div class="soon"><b>No hotels with rates found near ${esc(place)} for these dates.</b></div><a class="btn" href="${gh}" target="_blank" rel="noopener">Search on Google Hotels ↗</a>`;
  return `<div class="offers">${trip.hotels.map((h, i) => {
    const chosen = trip.hotel && trip.hotel.name === h.name;
    const url = h.url || `https://www.google.com/travel/search?q=${encodeURIComponent(h.name + ' ' + place)}`;
    return `<div class="offer${chosen ? ' chosen' : ''}">
      <div class="who">${esc(h.name)}</div>
      <div class="legs"><div>${h.miles} mi from ${esc(r.name)} <span class="m">${h.stars ? `· ${h.stars}-star ` : ''}${h.rating ? `· ${h.rating} rating` : ''}</span></div></div>
      <div class="price"><b>${money(h.rate)}</b><small>from, per night</small></div>
      <div class="acts"><a class="btn go small" href="${esc(url)}" target="_blank" rel="noopener">Book direct ↗</a><button type="button" class="btn small" data-ho="${i}">${chosen ? '✓ Group hotel' : 'Choose for group'}</button></div>
    </div>`;
  }).join('')}</div>
  <p class="fine">Lowest nightly rate for your dates, before the hotel's taxes and fees. Closest first.</p>`;
}

/* ---------- cost card ---------- */
function tripLodgingPP(r) {
  const n = state.groupSize;
  if (trip.stayMode === 'rental' && +trip.rental.cost) return { v: +trip.rental.cost / n, live: true };
  if (trip.stayMode === 'hotel' && trip.hotel) return { v: (trip.hotel.rate * tripNights() * defaultRooms(n)) / n, live: true };
  return { v: r.cost.perPerson.lodging, live: false };
}
function renderTripCost(r) {
  const c = r.cost.perPerson, l = tripLodgingPP(r);
  const ground = c.golf + l.v + c.ground + c.dining;
  const head = state.budget - ground;
  const fl = trip.flight ? trip.flight.price : null;
  $('tripCost').innerHTML = `<div class="tot">${money(ground)}</div><div class="sub">per person on the ground · budget ${money(state.budget)}</div>
    <div class="ledger">
      <div><span>Golf · ${LAST.query ? LAST.query.tripRounds : tripNights()} rounds<em class="src">est.</em></span><span>${money(c.golf)}</span></div>
      <div><span>Lodging<em class="src${l.live ? ' live' : ''}">${l.live ? 'chosen' : 'est.'}</em></span><span>${money(l.v)}</span></div>
      <div><span>Ground</span><span>${money(c.ground)}</span></div>
      <div><span>Food</span><span>${money(c.dining)}</span></div>
    </div>
    <div style="margin-top:12px"><span class="pill${head < 0 ? ' over' : ''}">${head >= 0 ? money(head) + ' under budget' : money(-head) + ' over budget'}</span></div>
    <div class="ledger" style="margin-top:14px"><div><span>Your flight${fl != null ? '<em class="src live">booked</em>' : ''}</span><span>${fl != null ? money(fl) : '—'}</span></div></div>
    <p class="fine">Flights are separate from the budget, since each person flies from somewhere different.${l.live && trip.stayMode === 'hotel' ? ' Hotel lodging assumes two to a room.' : ''}</p>`;
}

/* ---------- live data ---------- */
async function loadFlights(r) {
  const q = flightQuery(), id = trip.id, ap = trip.airport;
  if (q.from === q.to) { trip.flights = []; return; }
  trip.flights = null;
  let data = null, status = 0;
  try {
    const res = await fetch(`/api/fares?${new URLSearchParams({ from: q.from, to: q.to, depart: q.depart, ret: q.ret })}`);
    status = res.status;
    data = await res.json().catch(() => null);
  } catch { /* offline, or no backend */ }
  if (trip.id !== id || trip.airport !== ap) return; // the page moved on
  if (data && Array.isArray(data.flights)) { trip.flights = data.flights; }
  else {
    trip.flights = 'unavailable';
    trip.flightNote = status === 429 ? 'Too many searches in a short time. Try again in a minute.' : 'Every airline still has these flights on its own site.';
  }
  const el = $('flightList');
  if (el) el.innerHTML = flightListHtml(r);
}

async function loadHotels(r) {
  const id = trip.id, place = hotelPlace(r);
  trip.hotels = null;
  let data = null, status = 0;
  try {
    const params = new URLSearchParams({ place, lat: r.lat, lon: r.lon, checkIn: state.start, checkOut: state.end, adults: 2 });
    const res = await fetch(`/api/hotels?${params}`);
    status = res.status;
    data = await res.json().catch(() => null);
  } catch { /* offline, or no backend */ }
  if (trip.id !== id) return;
  if (data && Array.isArray(data.hotels)) { trip.hotels = data.hotels; }
  else {
    trip.hotels = 'unavailable';
    trip.hotelNote = status === 429 ? 'Too many searches in a short time. Try again in a minute.' : 'You can still search hotels near the courses directly.';
  }
  const el = $('hotelList');
  if (el) el.innerHTML = hotelListHtml(r, place);
}

/* ---------- interactions ---------- */
function bindTrip() {
  const keep = { oName: 'name', oEmail: 'email', oFriends: 'friends' };
  for (const [elId, key] of Object.entries(keep)) { const el = $(elId); if (el) el.oninput = () => { trip[key] = el.value; }; }
  if ($('gArr')) { $('gArr').oninput = (e) => { trip.arrive = e.target.value; }; $('gDep').oninput = (e) => { trip.depart = e.target.value; }; }
  if ($('rUrl')) {
    $('rUrl').oninput = (e) => { trip.rental.url = e.target.value; };
    $('rBeds').oninput = (e) => { trip.rental.bedrooms = e.target.value; };
    // Title and cost update the pin and the cost card as you type, without
    // redrawing the form (which would take you out of the field).
    for (const [elId, key] of [['rTitle', 'title'], ['rCost', 'cost']]) {
      $(elId).oninput = (e) => {
        trip.rental[key] = e.target.value;
        $('rentalPin').innerHTML = rentalPinHtml();
        const r = currentDest(); if (r) renderTripCost(r);
      };
    }
  }
}

document.addEventListener('click', (ev) => {
  if ($('tripView').hidden) return;
  const r = currentDest();
  if (!r) return;
  let b;
  if ((b = ev.target.closest('[data-tv]'))) {
    trip.travelers = Math.max(1, Math.min(9, trip.travelers + Number(b.dataset.tv)));
    rerender(); return;
  }
  if ((b = ev.target.closest('[data-ap]'))) {
    if (b.dataset.ap === trip.airport) return;
    trip.airport = b.dataset.ap; trip.flight = null; trip.arrive = trip.depart = '';
    trip.flights = null; rerender(); loadFlights(r); return;
  }
  if ((b = ev.target.closest('[data-fl]'))) {
    const f = Array.isArray(trip.flights) && trip.flights[Number(b.dataset.fl)];
    if (!f) return;
    trip.flight = f; trip.arrive = hhmm(f.out.arrive); trip.depart = f.back ? hhmm(f.back.depart) : '';
    rerender(); return;
  }
  if ((b = ev.target.closest('[data-mode]'))) { trip.stayMode = b.dataset.mode; rerender(); return; }
  if ((b = ev.target.closest('[data-ho]'))) {
    const h = Array.isArray(trip.hotels) && trip.hotels[Number(b.dataset.ho)];
    if (h) { trip.hotel = h; rerender(); }
  }
});

init();
renderMap('tripMap');
route();
