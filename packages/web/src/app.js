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
function renderMap(id = 'map', o = {}) {
  const svg = $(id);
  if (!svg) return;
  const cx = o.cx ?? 930, cy = o.cy ?? 200, rings = o.rings ?? 14, step = o.step ?? 34;
  let out = '';
  for (let i = 1; i <= rings; i++) {
    const r = i * step, pts = [];
    for (let a = 0; a <= 64; a++) {
      const t = a / 64 * Math.PI * 2, w = 1 + 0.08 * Math.sin(t * 3 + i) + 0.05 * Math.cos(t * 5 - i * 0.7);
      pts.push(`${(cx + Math.cos(t) * r * 1.5 * w).toFixed(1)},${(cy + Math.sin(t) * r * w).toFixed(1)}`);
    }
    out += `<polyline points="${pts.join(' ')}" fill="none" style="stroke:${i < 4 ? 'var(--accent)' : 'var(--ring)'}" stroke-opacity="${i < 4 ? 0.55 - i * 0.1 : 0.9}" stroke-width="1"/>`;
  }
  if (o.pin === false) { svg.innerHTML = out; return; }
  svg.innerHTML = out + `<circle cx="${cx}" cy="${cy}" r="5" style="fill:var(--accent)"/>`
    + `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - 50}" style="stroke:var(--pole)" stroke-width="2"/>`
    + `<path d="M${cx} ${cy - 50} l22 8 l-22 8z" style="fill:var(--accent)"/>`;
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
    stayMode: 'hotel', hotels: null, hotelNote: '', hotel: null, resorts: null,
    rental: { url: '', title: '', bedrooms: '', cost: '', photo: '', read: '', readState: '' },
    name: '', email: '', friends: '',
  };
}
const tripKey = (id) => [id, state.origin, state.start, state.end].join('|');
let trip = freshTrip(null);
let searchScrollY = 0;

/* ---------- routing ---------- */
function route() {
  closeMenus();
  const g = /^#(join|cant|manage)\/([\w-]+)$/.exec(location.hash);
  if (g) return groupRoute(g[1], g[2]);
  const page = sitePage();
  if (page === 'cover' && /^#trip\//.test(location.hash)) { location.replace('/book/' + location.hash); return; }
  if (page !== 'book') return showSite(page);
  hideSite();
  const m = /^#trip\/([\w-]+)$/.exec(location.hash);
  const r = m && findDest(m[1]);
  if (m && !r) { history.replaceState(null, '', location.pathname); }
  if (!r) {
    const wasTrip = !$('tripView').hidden;
    $('tripView').hidden = true;
    $('searchView').hidden = false;
    document.title = 'FourBall — Golf trips your group can book';
    if (wasTrip) window.scrollTo(0, searchScrollY);
    return;
  }
  showTripView();
  setLogoClickable(true);
  window.scrollTo(0, 0);
  // New destination, or the search's airport or dates changed: start over.
  if (trip.key !== tripKey(r.id)) { trip = freshTrip(r.id); trip.airport = r.airports[0].iata; }
  document.title = `${r.name} · FourBall`;
  renderTrip(r);
  if (!trip.flights) loadFlights(r);
  if (!trip.hotels) loadHotels(r);
  if (!trip.resorts && resortProps(r).length) loadResorts(r);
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
    <p class="tmeta"><b>${n} golfers</b> · from <b>${esc(state.origin)}</b> · <b>${shortRange(state.start, state.end)}, ${state.start.slice(0, 4)}</b> · ${nights} ${nights === 1 ? 'night' : 'nights'}</p>`;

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
      <div id="resortCard">${resortCardHtml(r, place)}</div>
      <p class="lede">Pick the hotel for the group. Friends will see it pinned with its rate, plus nearby options.</p>
      ${trip.hotel ? `<div class="pin"><div class="tag">${PIN}The group's hotel</div><h3>${esc(trip.hotel.name)}</h3><p>${trip.hotel.rate ? `From ${money(trip.hotel.rate)} a night` : "Rate on the resort's site"}${trip.hotel.miles != null ? ` · ${trip.hotel.miles} mi from ${esc(r.name)}` : ''}</p></div>` : ''}
      <div id="hotelList">${hotelListHtml(r, place)}</div>`
    : `
      <p class="lede">Paste the listing link and FourBall fills in what it can. Add the total cost. Friends see it as the group's stay, with their share of the cost.</p>
      <label class="f">Listing link<input type="url" id="rUrl" placeholder="https://www.airbnb.com/rooms/…" value="${esc(trip.rental.url)}"></label>
      <p class="fine" id="rRead" role="status" style="margin-top:6px">${readNote()}</p>
      <div class="row2" style="margin-top:12px">
        <label class="f" style="grid-column:1/-1">Listing title<input type="text" id="rTitle" placeholder="Ocean-view home near the courses" value="${esc(trip.rental.title)}"></label>
        <label class="f">Bedrooms<input type="number" id="rBeds" min="1" value="${esc(trip.rental.bedrooms)}"></label>
        <label class="f">Total cost for the stay<input type="number" id="rCost" min="0" step="50" placeholder="e.g. 1800" value="${esc(trip.rental.cost)}"></label>
      </div>
      <div id="rentalPin">${rentalPinHtml()}</div>
`}
  </section>

  <section class="sec" aria-labelledby="h-co"><h2 id="h-co"><i>3</i>Courses</h2>
    <p class="lede">You'll book tee times once friends share which courses they want and when they can play.</p>
    ${r.courses.map((c) => `<div class="crow"><span class="rk">#${c.rank}</span><span class="nm">${esc(c.name)}</span><span class="how ${c.booking}">${HOW[c.booking] || esc(c.access)}</span>${c.booking === 'resort' && courseProps(r, c).length ? `<span class="cn">Book through ${esc(orList(courseProps(r, c)))}, usually with a stay. Ask for the stay-and-play package.</span>` : c.bookingNote ? `<span class="cn">${esc(c.bookingNote)}</span>` : ''}</div>`).join('')}
  </section>

  <section class="sec" aria-labelledby="h-sv"><h2 id="h-sv"><i>4</i>Save trip &amp; invite</h2>
    <p class="lede">Send this once your flight and the group's stay are set. FourBall emails each friend a Join trip link.</p>
    <div class="row2"><label class="f">Your name<input type="text" id="oName" value="${esc(trip.name)}" placeholder="Alex" autocomplete="name"></label><label class="f">Your email<input type="email" id="oEmail" value="${esc(trip.email)}" placeholder="you@example.com" autocomplete="email"></label></div>
    <label class="f" style="margin-top:12px">Friends' emails<textarea id="oFriends" placeholder="sam@example.com, jordan@example.com, chris@example.com">${esc(trip.friends)}</textarea></label>
    <div class="err" id="saveErr" hidden></div>
    <button type="button" class="btn go big" id="saveTrip" style="margin-top:16px">Save trip &amp; send invites</button>
    <p class="fine">Each friend gets an email with their Join trip link. You get one with your private organizer link.</p>
    <div id="saved">${trip.saved ? savedHtml() : ''}</div>
  </section>
  </div>
  <aside class="side"><div class="card" id="tripCost"></div></aside></div>`;
  renderTripCost(r);
  bindTrip();
}

function savedHtml() {
  const base = `${location.origin}${location.pathname}`;
  const join = `${base}#join/${trip.saved.friendToken}`, mine = `${base}#manage/${trip.saved.organizerToken}`;
  const n = trip.saved.invited ? trip.saved.invited.length : 0, e = trip.saved.emailed || { sent: 0, failed: 0 };
  const head = e.failed ? `Trip saved, but the invite emails didn't send.` : `Trip saved. Invites sent to ${n} ${n === 1 ? 'friend' : 'friends'}.`;
  const note = e.failed ? `<p class="err" style="margin:0 0 8px">Send your friends the link below yourself, and keep your organizer link somewhere safe.</p>` : `<p style="margin:0 0 8px;color:var(--ink2);font-size:14px">We also emailed you your private organizer link.</p>`;
  return `<div class="done"><h3>${head}</h3>${note}
    <div class="linkbox"><b>Your friends' link</b> The same link that's in their invite.<code>${esc(join)}</code><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn small" data-copy="${esc(join)}">Copy link</button><a class="btn small" href="#join/${trip.saved.friendToken}">Open as a friend →</a></div></div>
    <div class="linkbox" style="margin-top:14px"><b>Your private organizer link</b> Keep this one to yourself: it's how you see everyone's answers.<code>${esc(mine)}</code><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn small" data-copy="${esc(mine)}">Copy link</button><a class="btn small go" href="#manage/${trip.saved.organizerToken}">Open your organizer page →</a></div></div></div>`;
}

async function saveTrip(r) {
  const err = $('saveErr'), btn = $('saveTrip');
  const friends = trip.friends.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const missing = [];
  if (!trip.flight) missing.push('mark the flight you booked');
  if (trip.stayMode === 'hotel' && !trip.hotel) missing.push('choose the group hotel');
  if (trip.stayMode === 'rental' && !(+trip.rental.cost > 0 && trip.rental.title.trim())) missing.push("add the rental's title and total cost");
  if (!trip.name.trim()) missing.push('add your name');
  if (!emailOk(trip.email.trim())) missing.push('add your email');
  if (!friends.length) missing.push("add at least one friend's email");
  const badOnes = friends.filter((x) => !emailOk(x));
  if (badOnes.length) missing.push(`fix ${badOnes.join(', ')}`);
  if (trip.flight && (!trip.arrive || !trip.depart)) missing.push("set the group's arrival and departure times");
  if (missing.length) { err.hidden = false; err.textContent = 'Before saving: ' + missing.join(', ') + '.'; return; }
  err.hidden = true; btn.disabled = true; btn.textContent = 'Saving and sending…';
  const stay = trip.stayMode === 'rental'
    ? { type: 'rental', name: trip.rental.title.trim(), url: trip.rental.url.trim(), bedrooms: +trip.rental.bedrooms || null, totalCost: +trip.rental.cost, photo: trip.rental.photo || undefined, lat: r.lat, lon: r.lon }
    : { type: 'hotel', name: trip.hotel.name, url: trip.hotel.url, nightlyRate: trip.hotel.rate || undefined, lat: trip.hotel.lat, lon: trip.hotel.lon };
  const res = await api('/api/trips', {
    organizerName: trip.name.trim(), organizerEmail: trip.email.trim(), friends,
    destinationId: r.id, destinationName: r.name, start: state.start, end: state.end, groupSize: state.groupSize, budget: state.budget,
    homeAirport: state.origin, arrivalAirport: trip.airport, arrive: trip.arrive, depart: trip.depart, flight: trip.flight, stay,
  });
  if (!res.ok) { btn.disabled = false; btn.textContent = 'Save trip & send invites'; err.hidden = false; err.textContent = res.data.detail || "Couldn't save the trip. Try again."; return; }
  trip.saved = res.data;
  btn.textContent = '✓ Trip saved';
  $('saved').innerHTML = savedHtml();
  $('saved').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function rentalPinHtml() {
  const n = state.groupSize, cost = +trip.rental.cost, R = trip.rental;
  if (!R.title.trim()) return '';
  const beds = +R.bedrooms > 0 ? `${+R.bedrooms} bedroom${+R.bedrooms === 1 ? '' : 's'}` : '';
  return `<div class="pin" style="margin-top:16px;margin-bottom:0"><div class="tag">${PIN}The group's stay</div>${listingPhotoHtml(R.photo)}<h3>${esc(R.title)}</h3><p>${[beds, cost > 0 ? `${money(cost)} total · ${money(cost / n)} per person for ${n}` : 'Add the total cost'].filter(Boolean).join(' · ')}</p></div>`;
}

/** The listing photo, or the FourBall contour graphic when there isn't one. */
function listingPhotoHtml(url) {
  if (url && /^https:\/\//.test(url)) return `<div class="lphoto"><img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('ph');this.remove()"></div>`;
  return '<div class="lphoto ph" aria-hidden="true"></div>';
}

const READ_NOTES = {
  reading: 'Reading listing…',
  filled: 'Filled in from the listing. Check the details below.',
  blocked: "Couldn't read this listing — add the details below.",
};
const readNote = () => READ_NOTES[trip.rental.readState] || '';

/** Read an Airbnb or VRBO link once it's pasted, and fill what we can. */
let readTimer = null;
function queueListingRead() {
  clearTimeout(readTimer);
  const url = trip.rental.url.trim();
  if (!/^https:\/\/[^\s]+\.[^\s]+/.test(url) || url === trip.rental.read) return;
  readTimer = setTimeout(() => readListing(url), 350);
}
async function readListing(url) {
  const R = trip.rental, keyBefore = trip.key;
  R.read = url; R.readState = 'reading'; showReadNote();
  let data = null;
  try { const res = await fetch('/api/listing?url=' + encodeURIComponent(url)); if (res.ok) data = await res.json(); } catch { /* treated as blocked */ }
  if (trip.key !== keyBefore || trip.rental !== R || R.url.trim() !== url) return; // they moved on
  if (!data || data.blocked) {
    R.readState = 'blocked'; R.photo = '';
    // Clear what an earlier link filled in; keep anything typed by hand.
    if (R.autoTitle && R.title === R.autoTitle) R.title = '';
    if (R.autoBeds && R.bedrooms === R.autoBeds) R.bedrooms = '';
    R.autoTitle = R.autoBeds = '';
  }
  else {
    R.readState = 'filled';
    // Fill only fields that are empty or were filled from an earlier link.
    if (data.title && (!R.title.trim() || R.autoTitle === R.title)) { R.title = data.title; R.autoTitle = data.title; }
    if (data.bedrooms > 0 && (!R.bedrooms || R.autoBeds === R.bedrooms)) { R.bedrooms = String(data.bedrooms); R.autoBeds = R.bedrooms; }
    R.photo = data.photo || '';
  }
  if ($('rTitle')) {
    if (document.activeElement !== $('rTitle')) $('rTitle').value = R.title;
    if (document.activeElement !== $('rBeds')) $('rBeds').value = R.bedrooms;
    $('rentalPin').innerHTML = rentalPinHtml();
    showReadNote();
    const r = currentDest(); if (r) renderTripCost(r);
  }
}
function showReadNote() { const el = $('rRead'); if (el) el.textContent = readNote(); }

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

function resortCardHtml(r, place) {
  const props = resortProps(r);
  if (!props.length) return '';
  const rc = resortCourses(r);
  const rows = trip.resorts === null ? '<div class="loading">Looking up the resort…</div>' : `<div class="offers">${trip.resorts.map((x, i) => {
    const chosen = trip.hotel && trip.hotel.name === x.name;
    const home = rc.filter((c) => courseProps(r, c).length && courseProps(r, c).length < props.length && courseProps(r, c).includes(x.name)).map((c) => c.name);
    return `<div class="offer${chosen ? ' chosen' : ''}">
      <div class="who">${esc(x.name)}</div>
      <div class="legs"><div>${home.length ? `Home of ${esc(orList(home).replace(/ or /, ' and '))}` : 'Resort courses with a stay'}${x.rating ? ` <span class="m">· ${x.rating} rating</span>` : ''}</div></div>
      <div class="price">${x.rate ? `<b>${money(x.rate)}</b><small>from, per night</small>` : `<small>Rate on the resort's site</small>`}</div>
      <div class="acts"><a class="btn go small" href="${esc(resortUrl(x, place))}" target="_blank" rel="noopener">${x.rate ? 'Book with the resort' : 'Check rates'} ↗</a><button type="button" class="btn small" data-rs="${i}">${chosen ? '✓ Group hotel' : 'Choose for group'}</button></div>
    </div>`;
  }).join('')}</div>`;
  return `<div class="pin resort"><div class="tag">${PIN}Stay-and-play resort</div>
    <p style="margin:0 0 10px">${rc.length ? `${esc(orList(rc.map((c) => c.name)).replace(/ or ([^,]*)$/, ' and $1'))} ${rc.length === 1 ? 'is' : 'are'} booked through the resort, usually with a stay.` : 'Staying here usually comes with tee times at the resort courses.'}</p>
    ${rows}</div>`;
}

async function loadResorts(r) {
  const id = trip.id;
  trip.resorts = null;
  const list = await fetchResorts(r, state.start, state.end);
  if (trip.id !== id) return;
  trip.resorts = list;
  const el = $('resortCard');
  if (el) el.innerHTML = resortCardHtml(r, hotelPlace(r));
}

function hotelListHtml(r, place) {
  if (trip.hotels === null) return '<div class="loading">Finding hotels…</div>';
  const gh = `https://www.google.com/travel/search?q=${encodeURIComponent('hotels near ' + place)}`;
  if (trip.hotels === 'unavailable') return `<div class="soon"><b>Live hotel rates aren't available right now.</b> ${esc(trip.hotelNote)}</div><a class="btn go" href="${gh}" target="_blank" rel="noopener">Search hotels near ${esc(place)} ↗</a>`;
  if (!trip.hotels.length) return `<div class="soon"><b>No hotels with rates found near ${esc(place)} for these dates.</b></div><a class="btn" href="${gh}" target="_blank" rel="noopener">Search on Google Hotels ↗</a>`;
  const props = resortProps(r);
  return `<div class="offers">${trip.hotels.map((h, i) => {
    if (props.some((p) => sameName(p, h.name))) return '';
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


/* ---------- stay-and-play resorts ----------
   Google's "hotels near <town>" list often leaves out the resort itself, so each
   resort property is looked up by name (/api/hotels?resort=) and pinned. */
const NAME_STOP = new Set(['the', 'at', 'a', 'of', 'and', 'on', 'hotel', 'resort', 'resorts', 'inn', 'lodge', 'spa', 'golf', 'club', 'course', 'links', 'no']);
const nameWords = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !NAME_STOP.has(w) && !/^\d+$/.test(w));
function sameName(a, b) { const w = nameWords(a), c = new Set(nameWords(b)); return w.length > 0 && w.filter((x) => c.has(x)).length / w.length >= 0.5; }
/** The resort properties named for a destination, e.g. ["The Lodge at Pebble Beach", "Inn at Spanish Bay"]. */
function resortProps(d) {
  if (!d || !d.stayAndPlay || !d.stayAndPlay.resort) return [];
  return d.stayAndPlay.resort.split(' / ').map((x) => x.trim().replace(/\s+(properties|resorts|lodging)$/i, ''))
    .filter((x) => x && !/^local\b/i.test(x)).slice(0, 3);
}
const resortCourses = (d) => (d ? d.courses.filter((c) => c.booking === 'resort') : []);
/** Which properties a resort course is booked through: the ones that share its name, else all of them. */
function courseProps(d, c) {
  const props = resortProps(d);
  const hit = props.filter((p) => nameWords(p).some((w) => nameWords(c.name).includes(w)));
  if (hit.length) return hit;
  return /\b(lodge|inn)\b/i.test(c.name) ? [] : props;
}
const orList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);
function milesBetween(a, b, c, d2) { const r = (x) => (x * Math.PI) / 180; const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d2 - b) / 2) ** 2; return 3958.8 * 2 * Math.asin(Math.sqrt(h)); }

async function fetchResorts(d, start, end) {
  const place = hotelPlace(d);
  return Promise.all(resortProps(d).map(async (name) => {
    try {
      const res = await fetch(`/api/hotels?${new URLSearchParams({ resort: name, place, lat: d.lat, lon: d.lon, checkIn: start, checkOut: end, adults: 2 })}`);
      const data = await res.json().catch(() => null);
      return data && data.resort ? data.resort : { name, found: false };
    } catch { return { name, found: false }; }
  }));
}
const resortUrl = (x, place) => x.url || `https://www.google.com/search?q=${encodeURIComponent(x.name + ' ' + place)}`;

/* ---------- cost card ---------- */
function tripLodgingPP(r) {
  const n = state.groupSize;
  if (trip.stayMode === 'rental' && +trip.rental.cost) return { v: +trip.rental.cost / n, live: true };
  if (trip.stayMode === 'hotel' && trip.hotel && trip.hotel.rate) return { v: (trip.hotel.rate * tripNights() * defaultRooms(n)) / n, live: true };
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
  if ($('saveTrip')) { if (trip.saved) { $('saveTrip').disabled = true; $('saveTrip').textContent = '✓ Trip saved'; } $('saveTrip').onclick = () => { const r = currentDest(); if (r) saveTrip(r); }; }
  if ($('gArr')) { $('gArr').oninput = (e) => { trip.arrive = e.target.value; }; $('gDep').oninput = (e) => { trip.depart = e.target.value; }; }
  if ($('rUrl')) {
    $('rUrl').oninput = (e) => {
      trip.rental.url = e.target.value;
      if (!e.target.value.trim()) { trip.rental.readState = ''; trip.rental.read = ''; trip.rental.photo = ''; showReadNote(); $('rentalPin').innerHTML = rentalPinHtml(); }
      queueListingRead();
    };
    $('rBeds').oninput = (e) => { trip.rental.bedrooms = e.target.value; $('rentalPin').innerHTML = rentalPinHtml(); };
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
  if ((b = ev.target.closest('[data-rs]'))) {
    const x = Array.isArray(trip.resorts) && trip.resorts[Number(b.dataset.rs)];
    if (x) { trip.hotel = { name: x.name, rate: x.rate, url: resortUrl(x, hotelPlace(r)), lat: x.lat, lon: x.lon, miles: x.miles }; rerender(); }
    return;
  }
  if ((b = ev.target.closest('[data-ho]'))) {
    const h = Array.isArray(trip.hotels) && trip.hotels[Number(b.dataset.ho)];
    if (h) { trip.hotel = h; rerender(); }
  }
});

/* ================= Group trips: Join trip, can't make it, organizer page =================
   #join/<friendToken>            friends answer: flight, stay, courses, availability
   #cant/<friendToken>-<token>    one person says they can't make it (from their invite email)
   #manage/<organizerToken>       the organizer's private page
   Data lives in the database behind /api/trips and /api/manage. */

const G = { join: null, manage: null, joinUI: {}, mUI: { rep: null, rem: null }, joinFlights: {}, joinHotels: {}, joinResorts: {} };

async function api(path, body) {
  const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  let res, data = null;
  try { res = await fetch(path, opt); data = await res.json().catch(() => null); } catch { return { ok: false, status: 0, data: { detail: "Couldn't reach FourBall. Check your connection and try again." } }; }
  return { ok: res.ok, status: res.status, data: data || {} };
}

const nm = (e) => String(e || '').split('@')[0];
/** A friend's name from the Join page, or the front of their email until they give one. */
const whoName = (f) => (f && f.name) || nm(f && f.email);
const toMin = (hhmmStr) => { const m = /^(\d{2}):(\d{2})/.exec(hhmmStr || ''); return m ? +m[1] * 60 + +m[2] : null; };
const legMin = (local) => { const m = /T(\d{2}):(\d{2})/.exec(local || ''); return m ? +m[1] * 60 + +m[2] : null; };
const hm12 = (hhmmStr) => (hhmmStr ? fmtTime('T' + hhmmStr) : '');
const tripDays = (a, b) => { const out = []; const d = new Date(a + 'T12:00:00'); const e = new Date(b + 'T12:00:00'); while (d <= e && out.length < 15) { out.push(d.toISOString().slice(0, 10)); d.setDate(d.getDate() + 1); } return out; };
const dayLabel = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
const longRange = (a, b) => `${fmtDay(a)} – ${fmtDay(b)}`;
/** "May 6–9", or "May 30–Jun 2" across months */
const shortRange = (a, b) => (a.slice(0, 7) === b.slice(0, 7) ? `${fmtShort(a)}–${+b.slice(8)}` : `${fmtShort(a)}–${fmtShort(b)}`);
const destOf = (id) => INDEX.destinations.find((d) => d.id === id) || null;
const HUBS = () => AIRPORTS.filter((a) => a.tier === 'L' || a.tier === 'M').sort((a, b) => a.city.localeCompare(b.city));

function diffTag(mine, group, kind) {
  if (mine == null || group == null) return '';
  const d = mine - group, a = Math.abs(d);
  const verb = kind === 'land' ? 'Lands' : 'Leaves';
  if (a <= 60) return `<span class="tt ok">${verb} with the group</span>`;
  const t = `${Math.floor(a / 60)}h ${String(a % 60).padStart(2, '0')}m`;
  return `<span class="tt ${a > 180 ? 'far' : 'warn'}">${verb} ${t} ${d > 0 ? 'after' : 'before'} the group</span>`;
}

/** Modeled on-the-ground costs for a saved trip's destination and dates. */
function estimateFor(t) {
  const out = search(INDEX, {
    groupSize: t.groupSize, budgets: Array(t.groupSize).fill(1e6), amenities: [], bookingChannels: ['online', 'resort', 'phone'],
    lodgingStyle: 'any', startDate: t.start, endDate: t.end, originIata: t.homeAirport, loyalty: {},
    airportsByIata: Object.fromEntries(AIRPORTS.map((a) => [a.iata, a])),
  });
  const r = out.results.find((x) => x.id === t.destinationId);
  return r ? { ...r.cost.perPerson, rounds: out.query.tripRounds } : null;
}

function setLogoClickable(on) {
  const l = $('tripLogo');
  l.style.pointerEvents = on ? '' : 'none';
  if (on) { l.removeAttribute('aria-disabled'); l.href = '/'; } else { l.setAttribute('aria-disabled', 'true'); l.removeAttribute('href'); }
  // Join trip and can't-make-it pages have no way back to the site.
  document.body.classList.toggle('no-nav', !on);
}
function showTripView() {
  hideSite();
  if (!$('searchView').hidden) searchScrollY = window.scrollY;
  $('searchView').hidden = true;
  $('tripView').hidden = false;
}
function groupRoute(kind, token) {
  showTripView();
  window.scrollTo(0, 0);
  setLogoClickable(kind === 'manage');
  if (kind === 'join') return openJoin(token);
  if (kind === 'cant') return openCant(token);
  return openManage(token);
}
/** A link that doesn't open: the trip was deleted (30 days after it ended) or never existed,
    or FourBall couldn't be reached. */
function linkInvalid(what, res) {
  if (res && res.status === 404) return tripEnded();
  $('tripHero').innerHTML = `<h1>Couldn't open this ${what ? what + ' ' : ''}link</h1><p class="tmeta">${esc((res && res.data && res.data.detail) || 'Something went wrong. Try again in a minute.')}</p>`;
  $('tripMain').innerHTML = '';
  document.title = 'FourBall';
}
function tripEnded() {
  setLogoClickable(true);
  $('tripHero').innerHTML = `<h1>This trip has ended</h1><p class="tmeta">It's no longer available on FourBall.</p>`;
  $('tripMain').innerHTML = `<div class="in grid one"><section class="sec"><p class="lede">Planning the next one?</p><a class="btn go" href="/book/">Plan a new trip →</a></section></div>`;
  document.title = 'Trip ended · FourBall';
}
const loadingHero = () => { $('tripHero').innerHTML = '<p class="tmeta">Loading the trip…</p>'; $('tripMain').innerHTML = ''; };

/* ---------------- Join trip ---------------- */

async function openJoin(token, keepScroll) {
  if (!keepScroll) loadingHero();
  const res = await api(`/api/trips/${token}`);
  if (location.hash !== '#join/' + token) return;
  if (!res.ok) return linkInvalid('trip', res);
  G.join = { token, t: res.data };
  renderJoin();
}

function joinUI(t) {
  const key = G.join.token;
  return G.joinUI[key] || (G.joinUI[key] = freshJoinUI(t, ''));
}
function freshJoinUI(t, who) {
  return { who, name: '', loaded: false, home: '', travelers: 1, airport: t.airport, flight: null, stay: null, showHotels: false, courses: {}, avail: {} };
}

function renderJoin() {
  const t = G.join.t, ui = joinUI(t), d = destOf(t.destinationId);
  if (!ui.airport) ui.airport = t.airport;
  const me = t.friends.find((f) => f.email === ui.who) || null;
  if (ui.who && !me) ui.who = '';
  if (me && me.name && !ui.name) ui.name = me.name;
  if (me && me.answers && !ui.loaded) {
    const a = me.answers;
    Object.assign(ui, { home: a.home || ui.home, travelers: a.travelers || 1, airport: a.airport || t.airport, flight: a.flight || null,
      stay: a.stay || null, courses: Object.fromEntries((a.courses || []).map((c) => [c, true])), avail: JSON.parse(JSON.stringify(a.avail || {})) });
    ui.loaded = true;
  }
  document.title = `${t.destinationName} golf trip · FourBall`;
  const st = t.stay;
  $('tripHero').innerHTML = `<div class="eyebrow">${esc(t.organizer)} invited you</div><h1>${esc(t.destinationName)} golf trip</h1>
    <div class="facts"><div class="fact">Dates<b>${longRange(t.start, t.end)}</b></div><div class="fact">Group lands<b>${esc(t.airport)} · ${fmtShort(t.start)} ${hm12(t.arrive)}</b></div><div class="fact">Group leaves<b>${fmtShort(t.end)} ${hm12(t.depart)}</b></div><div class="fact">Staying at<b>${esc(st.name)}</b></div></div>
    <p class="cantlink"><button type="button" class="btn link" id="cantMake">I can't make it this time</button></p>`;
  // From the Join page we know the person by email, so the confirm step runs inline here.
  $('cantMake').onclick = () => {
    if (!me) { toast('Pick your email below first'); $('whoSec').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    if (me.declined) { toast(`You've already told ${t.organizer}`); return; }
    ui.confirmCant = true; renderJoinKeep();
  };

  const picker = `<section class="sec" id="whoSec"><h2><i>✓</i>Which one are you?</h2>
    <p class="lede">Pick your email so ${esc(t.organizer)} knows who's answering.</p>
    <div class="picker" role="group" aria-label="Your email">${t.friends.map((f) => `<button type="button" class="pick" data-who="${esc(f.email)}" aria-pressed="${f.email === ui.who}">${esc(f.email)}${f.declined ? "<small>Said they can't make it</small>" : f.answers ? '<small>Answered · you can update it</small>' : ''}</button>`).join('')}</div>
    ${me && !me.declined ? `<label class="f" style="margin-top:6px;max-width:360px">Your name<input type="text" id="jName" autocomplete="name" maxlength="60" placeholder="First and last name" value="${esc(ui.name)}"></label>` : ''}
  </section>`;

  if (me && ui.confirmCant && !me.declined) {
    $('tripMain').innerHTML = `<div class="in grid one">${picker}${cantForm(t, me.email)}</div>`;
    bindCantForm(async (note) => {
      const r = await api(`/api/trips/${G.join.token}/decline`, { email: me.email, note, name: String(ui.name || '').trim() });
      if (!r.ok) return r;
      ui.confirmCant = false; await openJoin(G.join.token, true); toast(`Sent to ${t.organizer}`); return r;
    }, () => { ui.confirmCant = false; renderJoinKeep(); });
    return;
  }
  if (me && me.declined) {
    $('tripMain').innerHTML = `<div class="in grid one">${picker}
      <section class="sec"><h2><i>1</i>You can't make this one</h2>
        <p class="lede">You told ${esc(t.organizer)} you can't make the trip.${me.note ? ` Your note: “${esc(me.note)}”` : ''}</p>
        <button type="button" class="btn go big" id="backIn">I can make it after all</button>
        <p class="fine">Then fill in your flight, where you're staying and when you can golf.</p>
      </section></div>`;
    $('backIn').onclick = async () => {
      const r = await api(`/api/trips/${G.join.token}/rejoin`, { email: me.email });
      if (!r.ok) { toast(r.data.detail || "Couldn't update that. Try again."); return; }
      ui.loaded = false; await openJoin(G.join.token, true); toast(`${t.organizer} will see you're back in`);
    };
    return;
  }

  const homes = HUBS();
  if (!ui.home) ui.home = '';
  const fk = `${ui.home}|${ui.airport}`;
  const fl = G.joinFlights[fk];
  const ins = t.friends.filter((f) => !f.declined && f.answers && f.answers.stay === 'in');
  const inCount = 1 + ins.length;
  const pending = me && me.extra && !(me.answers && me.answers.stay === 'in') ? 1 : 0;
  const nSplit = t.split + pending;
  const share = st.type === 'rental' && st.totalCost ? st.totalCost / nSplit : 0;
  const placeName = d ? hotelPlace(d) : t.destinationName;
  const stayUrl = st.url || `https://www.google.com/travel/search?q=${encodeURIComponent(st.name + ' ' + placeName)}`;
  const showHotels = st.type === 'hotel' || ui.showHotels;
  const hotels = G.joinHotels[G.join.token];
  const days = tripDays(t.start, t.end);

  $('tripMain').innerHTML = `<div class="in grid"><div>
  ${picker}
  <section class="sec" aria-labelledby="jh-fl"><h2 id="jh-fl"><i>1</i>Flights</h2>
    <div class="pin"><div class="tag">${PIN}${esc(t.organizer)}'s flight, the group's times</div><h3>Lands ${esc(t.airport)} ${fmtShort(t.start)} ${hm12(t.arrive)} · Leaves ${fmtShort(t.end)} ${hm12(t.depart)}</h3><p>${esc(airlineName(t.flight.out))} ${esc((t.flight.out.flights || []).join(' / '))} from ${esc(t.homeAirport)}</p></div>
    <div class="ctl"><div>Your home airport<select id="jHome"><option value="">Choose your airport</option>${homes.map((a) => `<option value="${a.iata}" ${a.iata === ui.home ? 'selected' : ''}>${esc(a.city)}, ${esc(a.state)} (${a.iata})</option>`).join('')}</select></div>
      <div>Travelers<div class="stepper"><button type="button" data-jtv="-1" aria-label="Fewer travelers">−</button><span>${ui.travelers} ${ui.travelers === 1 ? 'traveler' : 'travelers'}</span><button type="button" data-jtv="1" aria-label="More travelers">+</button></div></div></div>
    ${d ? `<div class="picker" role="group" aria-label="Fly into">${d.airports.slice(0, 3).map((a) => `<button type="button" class="pick" data-jap="${a.iata}" aria-pressed="${a.iata === ui.airport}">${a.iata} · ${esc(a.city)}<small>${a.driveMinutes} min to the courses</small></button>`).join('')}</div>` : ''}
    ${ui.flight ? `<div class="pin"><div class="tag">${PIN}Your flight</div><h3>${esc(airlineName(ui.flight.out))} ${esc((ui.flight.out.flights || []).join(' / '))}</h3><p>${esc(ui.flight.out.from)} ${fmtTime(ui.flight.out.depart)} → ${esc(ui.flight.out.to)} ${fmtTime(ui.flight.out.arrive)}${ui.flight.back ? ` · back ${fmtTime(ui.flight.back.depart)} → ${fmtTime(ui.flight.back.arrive)}` : ''}</p></div>` : ''}
    <div id="jFlights">${joinFlightsHtml(t, ui, fl)}</div>
  </section>

  <section class="sec" aria-labelledby="jh-st"><h2 id="jh-st"><i>2</i>Where you're staying</h2>
    ${st.type === 'rental' ? `
      <div class="pin"><div class="tag">${PIN}The group is staying here</div>
        ${listingPhotoHtml(st.photo)}<h3>${esc(st.name)}</h3><p>${st.bedrooms ? `${st.bedrooms} bedrooms · ` : ''}${st.url ? `<a href="${esc(st.url)}" target="_blank" rel="noopener">View listing ↗</a>` : ''}</p>
        <div class="ledger" style="margin-top:10px"><div><span>Total for the stay</span><span>${money(st.totalCost)}</span></div><div><span>Your share (÷ ${nSplit})</span><span>${money(share)}</span></div></div>
        <p style="margin-top:10px"><span class="pill">${inCount} of ${t.split} in</span> <span class="m" style="color:var(--muted);font-size:13px">${esc(t.organizer)}${ins.map((f) => ', ' + esc(whoName(f))).join('')}</span></p>
        <div style="margin-top:14px">${ui.stay === 'in' ? `<div class="btn go big" role="status" style="cursor:default">✓ You're in</div>` : `<button type="button" class="btn go big" id="optIn">Opt in: stay with the group</button>`}</div>
        <div style="text-align:center;margin-top:8px"><button type="button" class="btn link" id="cantStay">${ui.showHotels ? 'Hide other places' : "I can't stay with the group"}</button></div>
      </div>`
    : `<div class="pin"><div class="tag">${PIN}The group's hotel</div><h3>${esc(st.name)}</h3>${st.nightlyRate ? `<p>From ${money(st.nightlyRate)} a night</p>` : ''}
        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap"><a class="btn go" href="${esc(stayUrl)}" target="_blank" rel="noopener">Book a room here ↗</a><button type="button" class="btn" id="stayGroupHotel">${ui.stay === 'in' ? '✓ Staying here' : 'I booked here'}</button></div></div>`}
    ${showHotels ? `<p class="lede" style="margin-top:4px">Other places nearby, closest to ${st.type === 'rental' ? "the group's rental" : "the group's hotel"} first:</p><div id="jHotels">${joinHotelsHtml(t, ui, hotels, placeName)}</div>` : ''}
  </section>

  <section class="sec" aria-labelledby="jh-go"><h2 id="jh-go"><i>3</i>Golf</h2>
    <p class="lede">${esc(t.organizer)} books the tee times. Tick the courses you'd like to play, then when you can golf.</p>
    ${(d ? d.courses : []).map((c) => `<label class="crow box"><input type="checkbox" data-course="${esc(c.name)}" ${ui.courses[c.name] ? 'checked' : ''}><span class="rk">#${c.rank}</span><span class="nm">${esc(c.name)}</span><span class="how ${c.booking}">${HOW[c.booking] || ''}</span></label>`).join('')}
    <div class="avail"><table><thead><tr><th scope="col">Availability</th>${days.map((x) => `<th scope="col">${dayLabel(x)}</th>`).join('')}</tr></thead><tbody>
      ${[['am', 'AM'], ['pm', 'PM'], ['no', "Can't golf"]].map(([k, l]) => `<tr class="${k === 'no' ? 'cant' : ''}"><th scope="row">${l}</th>${days.map((x) => `<td><input type="checkbox" aria-label="${l} ${dayLabel(x)}" data-day="${x}" data-slot="${k}" ${(ui.avail[x] || {})[k] ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
  </section>

  <section class="sec" aria-labelledby="jh-sd"><h2 id="jh-sd"><i>4</i>Send your answers</h2>
    <p class="lede">${esc(t.organizer)} gets an email with your choices. You can come back to this link and change them anytime.</p>
    <div class="err" id="joinErr" hidden></div>
    <button type="button" class="btn go big" id="sendAnswers">Send my answers to ${esc(t.organizer)}</button>
  </section>
  </div>
  <aside class="side"><div class="card" id="joinCost"></div></aside></div>`;
  renderJoinCost(t, ui, fl, share);
  bindJoin(t, ui);
  if (ui.home && fl === undefined) loadJoinFlights(t, ui);
  if (showHotels && hotels === undefined) loadJoinHotels(t, placeName);
}
function renderJoinKeep() { const y = window.scrollY; renderJoin(); window.scrollTo(0, y); }

function joinFlightsHtml(t, ui, fl) {
  if (!ui.home) return '<p class="fine" style="margin-top:0">Choose your home airport to see flights.</p>';
  const q = { from: ui.home, to: ui.airport, depart: t.start, ret: t.end, adults: ui.travelers }, gf = googleFlightsUrl(q);
  if (q.from === q.to) return `<p class="fine">You live at the trip's airport. No flight needed.</p>`;
  if (fl === undefined || fl === null) return '<div class="loading">Finding flights…</div>';
  if (fl === 'unavailable') return `<div class="soon"><b>Live flight prices aren't available right now.</b> Every airline still has these flights on its own site.</div><a class="btn go" href="${gf}" target="_blank" rel="noopener">Compare flights on Google Flights ↗</a>`;
  if (!fl.length) return `<div class="soon"><b>No round trips found ${esc(q.from)} → ${esc(q.to)} for these dates.</b> Try another airport above.</div><a class="btn" href="${gf}" target="_blank" rel="noopener">Google Flights ↗</a>`;
  const ga = toMin(t.arrive), gd = toMin(t.depart);
  const off = (f) => Math.abs((legMin(f.out.arrive) ?? 9999) - ga) + (f.back ? Math.abs((legMin(f.back.depart) ?? 9999) - gd) : 0);
  const list = fl.map((f, i) => ({ f, i })).sort((a, b) => off(a.f) - off(b.f));
  return `<div class="offers">${list.map(({ f, i }) => {
    const name = airlineName(f.out), chosen = ui.flight && ui.flight.id === f.id;
    const link = `/api/fare-link?${new URLSearchParams({ id: f.id, fallback: gf })}`;
    return `<div class="offer${chosen ? ' chosen' : ''}">
      <div class="who">${esc(name)}<span class="pill grey">${esc(f.out.flights.join(' / '))}</span></div>
      <div class="legs">
        <div>${fmtTime(f.out.depart)} → ${fmtTime(f.out.arrive)}${nextDay(f.out.depart, f.out.arrive)} <span class="m">· ${esc(f.out.from)}–${esc(f.out.to)} · ${stopsText(f.out)}</span> ${diffTag(legMin(f.out.arrive), ga, 'land')}</div>
        ${f.back ? `<div>${fmtTime(f.back.depart)} → ${fmtTime(f.back.arrive)}${nextDay(f.back.depart, f.back.arrive)} <span class="m">· ${esc(f.back.from)}–${esc(f.back.to)} · ${stopsText(f.back)}</span> ${diffTag(legMin(f.back.depart), gd, 'leave')}</div>` : ''}
      </div>
      <div class="price"><b>${money(f.price)}</b><small>per person</small></div>
      <div class="acts"><a class="btn go small" href="${link}" target="_blank" rel="noopener">Book on ${esc(name)} ↗</a><button type="button" class="btn small" data-jfl="${i}">${chosen ? '✓ Booked this' : 'I booked this'}</button></div>
    </div>`;
  }).join('')}</div>
  <p class="fine">Closest to the group's times first. Round trip, per person. <a href="${gf}" target="_blank" rel="noopener">Compare on Google Flights ↗</a></p>`;
}

function joinResortRows(t, ui, placeName) {
  const list = G.joinResorts[G.join.token];
  if (!Array.isArray(list)) return '';
  return list.filter((x) => !sameName(x.name, t.stay.name)).map((x) => {
    const chosen = ui.stay === 'h:' + x.name;
    const mi = x.lat != null && t.stay.lat != null ? milesBetween(t.stay.lat, t.stay.lon, x.lat, x.lon).toFixed(1) : null;
    return `<div class="offer${chosen ? ' chosen' : ''}"><div class="who">${esc(x.name)}<span class="pill sky">Stay-and-play resort</span></div>
      <div class="legs"><div>${mi != null ? `${mi} mi away` : 'Resort courses with a stay'}${x.rating ? ` <span class="m">· ${x.rating} rating</span>` : ''}</div></div>
      <div class="price">${x.rate ? `<b>${money(x.rate)}</b><small>from, per night</small>` : `<small>Rate on the resort's site</small>`}</div>
      <div class="acts"><a class="btn go small" href="${esc(resortUrl(x, placeName))}" target="_blank" rel="noopener">${x.rate ? 'Book with the resort' : 'Check rates'} ↗</a><button type="button" class="btn small" data-jho="${esc(x.name)}">${chosen ? '✓ Booked this' : 'I booked this'}</button></div></div>`;
  }).join('');
}

function joinHotelsHtml(t, ui, hotels, placeName) {
  const resorts = joinResortRows(t, ui, placeName);
  if (hotels === undefined || hotels === null) return (resorts ? `<div class="offers">${resorts}</div>` : '') + '<div class="loading">Finding places to stay…</div>';
  const gh = `https://www.google.com/travel/search?q=${encodeURIComponent('hotels near ' + placeName)}`;
  if (hotels === 'unavailable' || !hotels.length) return (resorts ? `<div class="offers">${resorts}</div>` : '') + `<div class="soon"><b>Live hotel rates aren't available right now.</b></div><a class="btn" href="${gh}" target="_blank" rel="noopener">Search hotels near ${esc(placeName)} ↗</a>`;
  const d = destOf(t.destinationId), props = resortProps(d);
  return `<div class="offers">${resorts}${hotels.filter((h) => h.name !== t.stay.name && !props.some((p) => sameName(p, h.name))).map((h) => {
    const chosen = ui.stay === 'h:' + h.name;
    const url = h.url || `https://www.google.com/travel/search?q=${encodeURIComponent(h.name + ' ' + placeName)}`;
    return `<div class="offer${chosen ? ' chosen' : ''}"><div class="who">${esc(h.name)}</div>
      <div class="legs"><div>${h.distance} mi away <span class="m">${h.stars ? `· ${h.stars}-star ` : ''}${h.rating ? `· ${h.rating} rating` : ''}</span></div></div>
      <div class="price"><b>${money(h.rate)}</b><small>from, per night</small></div>
      <div class="acts"><a class="btn go small" href="${esc(url)}" target="_blank" rel="noopener">Book direct ↗</a><button type="button" class="btn small" data-jho="${esc(h.name)}">${chosen ? '✓ Booked this' : 'I booked this'}</button></div></div>`;
  }).join('')}</div>`;
}

function renderJoinCost(t, ui, fl, share) {
  const est = estimateFor(t);
  if (!est || !$('joinCost')) return;
  let lodg, label;
  if (ui.stay && ui.stay.startsWith('h:')) {
    const h = Array.isArray(G.joinHotels[G.join.token]) && G.joinHotels[G.join.token].find((x) => 'h:' + x.name === ui.stay);
    const rs = !h && Array.isArray(G.joinResorts[G.join.token]) && G.joinResorts[G.join.token].find((x) => 'h:' + x.name === ui.stay && x.rate);
    lodg = h ? h.rate * tripNightsOf(t) : rs ? rs.rate * tripNightsOf(t) : est.lodging; label = h || rs ? 'Your hotel' : 'Your stay (est.)';
  } else if (t.stay.type === 'rental' && t.stay.totalCost) { lodg = share; label = 'Rental share'; }
  else if (t.stay.type === 'hotel' && t.stay.nightlyRate) { lodg = (t.stay.nightlyRate * tripNightsOf(t)) / 2; label = 'Group hotel (shared room)'; }
  else { lodg = est.lodging; label = 'Lodging (est.)'; }
  const cheapest = Array.isArray(fl) && fl.length ? Math.min(...fl.map((f) => f.price)) : null;
  const flight = ui.flight ? ui.flight.price : cheapest;
  const ground = est.golf + lodg + est.ground + est.dining;
  $('joinCost').innerHTML = `<div class="tot">${money(ground + (flight || 0))}</div><div class="sub">your trip, per person${flight == null ? ', before your flight' : ''}</div>
    <div class="ledger">
      <div><span>Your flight${ui.flight ? '<em class="src live">booked</em>' : cheapest != null ? '<em class="src">cheapest</em>' : ''}</span><span>${flight != null ? money(flight) : '—'}</span></div>
      <div><span>${label}</span><span>${money(lodg)}</span></div>
      <div><span>Golf · ${est.rounds} rounds<em class="src">est.</em></span><span>${money(est.golf)}</span></div>
      <div><span>Ground</span><span>${money(est.ground)}</span></div>
      <div><span>Food</span><span>${money(est.dining)}</span></div>
    </div>
    <p class="fine">Golf, ground and food are estimates. ${esc(t.organizer)} books the tee times.</p>`;
}
const tripNightsOf = (t) => Math.max(1, Math.round((Date.parse(t.end) - Date.parse(t.start)) / 864e5));

async function loadJoinFlights(t, ui) {
  const key = `${ui.home}|${ui.airport}`;
  if (G.joinFlights[key] !== undefined || ui.home === ui.airport) return;
  G.joinFlights[key] = null;
  const r = await api(`/api/fares?${new URLSearchParams({ from: ui.home, to: ui.airport, depart: t.start, ret: t.end })}`);
  G.joinFlights[key] = r.ok && Array.isArray(r.data.flights) ? r.data.flights : 'unavailable';
  if (G.join && G.join.t === t && location.hash === '#join/' + G.join.token) renderJoinKeep();
}
async function loadJoinHotels(t, placeName) {
  const key = G.join.token;
  if (G.joinHotels[key] !== undefined) return;
  G.joinHotels[key] = null;
  const d = destOf(t.destinationId);
  const lat = t.stay.lat ?? (d && d.lat), lon = t.stay.lon ?? (d && d.lon);
  const r = await api(`/api/hotels?${new URLSearchParams({ place: placeName, lat, lon, checkIn: t.start, checkOut: t.end, adults: 2 })}`);
  G.joinHotels[key] = r.ok && Array.isArray(r.data.hotels) ? r.data.hotels.map((h) => ({ ...h, distance: h.miles })) : 'unavailable';
  if (d && resortProps(d).length && G.joinResorts[key] === undefined) G.joinResorts[key] = await fetchResorts(d, t.start, t.end);
  if (G.join && G.join.t === t && location.hash === '#join/' + G.join.token) renderJoinKeep();
}

function bindJoin(t, ui) {
  $('jHome').onchange = (e) => { ui.home = e.target.value; ui.flight = null; renderJoinKeep(); };
  if ($('jName')) $('jName').oninput = (e) => { ui.name = e.target.value; };
  if ($('optIn')) $('optIn').onclick = () => { ui.stay = 'in'; ui.showHotels = false; renderJoinKeep(); };
  if ($('cantStay')) $('cantStay').onclick = () => { ui.showHotels = !ui.showHotels; if (ui.showHotels && ui.stay === 'in') ui.stay = null; renderJoinKeep(); };
  if ($('stayGroupHotel')) $('stayGroupHotel').onclick = () => { ui.stay = 'in'; renderJoinKeep(); };
  document.querySelectorAll('[data-course]').forEach((c) => { c.onchange = () => { ui.courses[c.dataset.course] = c.checked; }; });
  document.querySelectorAll('[data-day]').forEach((c) => {
    c.onchange = () => {
      const day = c.dataset.day, k = c.dataset.slot, a = ui.avail[day] || (ui.avail[day] = {});
      a[k] = c.checked;
      if (c.checked && k === 'no') { a.am = a.pm = false; }
      if (c.checked && k !== 'no') { a.no = false; }
      document.querySelectorAll(`[data-day="${day}"]`).forEach((x) => { x.checked = !!a[x.dataset.slot]; });
    };
  });
  $('sendAnswers').onclick = () => submitAnswers(t, ui);
}

async function submitAnswers(t, ui) {
  const err = $('joinErr'), btn = $('sendAnswers');
  const missing = [];
  if (!ui.who) missing.push('pick your email at the top');
  else if (!String(ui.name || '').trim()) missing.push('add your name under your email');
  if (!ui.stay) missing.push(t.stay.type === 'rental' ? "opt in, or choose where you're staying" : "say where you're staying");
  if (missing.length) { err.hidden = false; err.textContent = 'Before sending: ' + missing.join(', ') + '.'; return; }
  err.hidden = true; btn.disabled = true; btn.textContent = 'Sending…';
  const r = await api(`/api/trips/${G.join.token}/answers`, {
    email: ui.who, name: String(ui.name || '').trim(), home: ui.home || null, travelers: ui.travelers, airport: ui.airport, flight: ui.flight, stay: ui.stay,
    courses: Object.keys(ui.courses).filter((k) => ui.courses[k]), avail: ui.avail,
  });
  if (!r.ok) { btn.disabled = false; btn.textContent = `Send my answers to ${t.organizer}`; err.hidden = false; err.textContent = r.data.detail || "Couldn't send that. Try again."; return; }
  ui.loaded = true;
  await openJoin(G.join.token, true);
  toast(`Sent to ${t.organizer}`);
}

/* ---------------- Can't make it ---------------- */

function cantForm(t, email) {
  return `<section class="sec"><h2><i>✓</i>Let ${esc(t.organizer)} know</h2>
    <p class="lede">You're answering as <b>${esc(email)}</b>. Only ${esc(t.organizer)} sees this.</p>
    <label class="f">Note to ${esc(t.organizer)} (optional)<textarea id="cantNote" maxlength="1000" placeholder="Sorry, that's my sister's wedding weekend."></textarea></label>
    <div class="err" id="cantErr" hidden></div>
    <button type="button" class="btn go big" id="cantYes" style="margin-top:16px">Confirm: I can't make it</button>
    <div style="margin-top:10px"><button type="button" class="btn link" id="cantNo">Never mind, take me to the trip</button></div>
  </section>`;
}
function bindCantForm(onYes, onNo) {
  $('cantNo').onclick = onNo;
  $('cantYes').onclick = async () => {
    $('cantYes').disabled = true;
    const r = await onYes($('cantNote').value.trim());
    if (r && !r.ok) { $('cantYes').disabled = false; $('cantErr').hidden = false; $('cantErr').textContent = r.data.detail || "Couldn't send that. Try again."; }
  };
}

async function openCant(arg) {
  const [ft, tok] = arg.split('-');
  loadingHero();
  const r = await api(`/api/trips/${ft}/person/${tok}`);
  if (location.hash !== '#cant/' + arg) return;
  if (!r.ok) return linkInvalid('', r);
  const p = r.data;
  const org = esc(p.organizer), when = `${esc(p.destinationName)} · ${longRange(p.start, p.end)}`;
  document.title = `${p.destinationName} golf trip · FourBall`;
  if (p.filled) {
    $('tripHero').innerHTML = `<div class="eyebrow">${when}</div><h1>This spot has been filled</h1><p class="tmeta">Contact ${org} if your plans change.</p>`;
    $('tripMain').innerHTML = '';
    return;
  }
  if (p.declined) {
    $('tripHero').innerHTML = `<div class="eyebrow">${when}</div><h1>Got it. ${org} has been told.</h1><p class="tmeta">Changed your mind? You can still join until ${org} fills your spot.</p>`;
    $('tripMain').innerHTML = `<div class="in grid one"><section class="sec"><h2><i>✓</i>Plans changed?</h2>
      <p class="lede">You're answering as <b>${esc(p.email)}</b>.</p>
      <button type="button" class="btn go big" id="backIn">I can make it after all</button></section></div>`;
    $('backIn').onclick = async () => {
      const x = await api(`/api/trips/${ft}/rejoin`, { token: tok });
      if (!x.ok) { toast(x.data.detail || "Couldn't update that. Try again."); return openCant(arg); }
      openJoinAs(ft, p.email); toast(`${p.organizer} will see you're back in`);
    };
    return;
  }
  $('tripHero').innerHTML = `<div class="eyebrow">${org} invited you</div><h1>Can't make it this time?</h1><p class="tmeta">${when}</p>`;
  $('tripMain').innerHTML = `<div class="in grid one">${cantForm({ organizer: p.organizer }, p.email)}</div>`;
  bindCantForm(async (note) => {
    const x = await api(`/api/trips/${ft}/decline`, { token: tok, note });
    if (x.ok) { window.scrollTo(0, 0); openCant(arg); toast(`Sent to ${p.organizer}`); }
    return x;
  }, () => openJoinAs(ft, p.email));
}
/** Open the Join page with this person already picked. */
function openJoinAs(ft, email) {
  G.joinUI[ft] = { who: email, name: '', loaded: false, home: '', travelers: 1, airport: null, flight: null, stay: null, showHotels: false, courses: {}, avail: {} };
  location.hash = '#join/' + ft;
}

/* ---------------- Organizer's private page ---------------- */

async function openManage(token, keep) {
  if (!keep) loadingHero();
  const r = await api(`/api/manage/${token}`);
  if (location.hash !== '#manage/' + token) return;
  if (!r.ok) return linkInvalid('organizer', r);
  G.manage = { token, t: r.data };
  const y = window.scrollY; renderManage(); if (keep) window.scrollTo(0, y);
}

function renderManage() {
  const { token, t } = G.manage, M = G.mUI, d = destOf(t.destinationId);
  const L = t.friends, Gn = L.filter((f) => !f.declined), rental = t.stay.type === 'rental';
  const answered = L.filter((f) => f.answers || f.declined).length;
  const days = tripDays(t.start, t.end);
  const joinLink = `${location.origin}${location.pathname}#join/${t.friendToken}`;
  document.title = `Your trip: ${t.destinationName} · FourBall`;
  $('tripHero').innerHTML = `<div class="eyebrow">Your organizer page · private</div><h1>${esc(t.destinationName)} · ${shortRange(t.start, t.end)}</h1>
    <div class="facts"><div class="fact">Responses<b>${answered} of ${L.length}</b></div><div class="fact">Group lands<b>${esc(t.airport)} · ${fmtShort(t.start)} ${hm12(t.arrive)}</b></div><div class="fact">Group leaves<b>${fmtShort(t.end)} ${hm12(t.depart)}</b></div><div class="fact">Staying at<b>${esc(t.stay.name)}</b></div></div>`;
  const cell = (a) => (a.no ? '<span class="cell-x">Can\'t</span>' : a.am && a.pm ? '<span class="cell-ok">AM · PM</span>' : a.am ? '<span class="cell-ok">AM</span>' : a.pm ? '<span class="cell-ok">PM</span>' : '<span class="cell-q">No answer</span>');
  const tagOf = (f) => (f.replaces ? `<span class="cell-q"> · took ${esc(nm(f.replaces))}'s spot</span>` : f.extra ? '<span class="cell-q"> · added later</span>' : '');
  const N = t.split, open = L.filter((f) => f.declined).length;
  const ins = 1 + Gn.filter((f) => f.answers && f.answers.stay === 'in').length;
  const courseNames = d ? d.courses.map((c) => ({ rank: c.rank, name: c.name })) : [];
  const counts = courseNames.map((c) => ({ c, who: Gn.filter((f) => f.answers && (f.answers.courses || []).includes(c.name)) })).map((x) => ({ ...x, k: x.who.length })).sort((a, b) => b.k - a.k);

  const declRow = (f) => {
    const n = esc(whoName(f));
    const body = M.rep === f.id
      ? `<div class="rep"><p>Who's taking ${n}'s spot? They get the same invite email.</p><input type="email" id="repEmail" placeholder="new@example.com" aria-label="Email of the person taking ${n}'s spot"><button type="button" class="btn go small" id="repSend">Send invite</button><button type="button" class="btn link" data-mcancel>Cancel</button><div class="err" id="repErr" hidden></div></div>`
      : M.rem === f.id
        ? `<div class="rep"><p>Remove ${n}'s spot?${rental ? ` The rental is split ${Math.max(1, N - (f.extra ? 0 : 1))} ways instead of ${N}, and everyone staying there gets an email with the new cost.` : ''}</p><button type="button" class="btn go small" id="remYes">Remove spot</button><button type="button" class="btn link" data-mcancel>Cancel</button></div>`
        : `<div class="acts2"><button type="button" class="btn small" data-replace="${f.id}">Replace</button><button type="button" class="btn small" data-remove="${f.id}">Remove spot</button></div>`;
    return `<tr class="decl"><td><b>${n}</b>${tagOf(f)}</td><td colspan="4"><span class="cell-x">Can't make it</span>${f.note ? ` <span class="cell-q">“${esc(f.note)}”</span>` : ''}${body}</td></tr>`;
  };
  const row = (name, a, f, org) => {
    if (f && f.declined) return declRow(f);
    if (!a) return `<tr><td>${esc(name)}${f ? tagOf(f) : ''}</td><td class="cell-q" colspan="4">Hasn't responded yet</td></tr>`;
    const fl = a.flight;
    return `<tr><td><b>${esc(name)}</b>${f ? tagOf(f) : ''}</td><td>${fl ? esc(airlineName(fl.out) + ' ' + (fl.out.flights || []).join(' / ')) : '<span class="cell-q">Not booked yet</span>'}</td>
      <td>${fl ? `${esc(fl.out.to)} ${fmtTime(fl.out.arrive)} ${org ? '' : diffTag(legMin(fl.out.arrive), toMin(t.arrive), 'land')}` : '—'}</td>
      <td>${fl && fl.back ? `${fmtTime(fl.back.depart)} ${org ? '' : diffTag(legMin(fl.back.depart), toMin(t.depart), 'leave')}` : '—'}</td>
      <td>${a.stay === 'in' ? '<span class="cell-ok">With the group</span>' : `<span class="cell-x">Elsewhere</span> <span class="cell-q">${esc(String(a.stay).slice(2))}</span>`}</td></tr>`;
  };

  $('tripMain').innerHTML = `<div class="in grid one">
  <section class="sec"><h2><i>✓</i>Your friends' link</h2>
    <p class="lede">Everyone you invited got this link by email. Share it yourself if someone can't find their invite.</p>
    <div class="linkbox"><code id="joinLinkText">${esc(joinLink)}</code><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn small" data-copy="${esc(joinLink)}">Copy link</button><a class="btn small" href="#join/${t.friendToken}">Open as a friend →</a></div></div>
    <p class="fine">Keep this page's own link to yourself: it's how you get back here.</p>
  </section>
  <section class="sec"><h2><i>1</i>Who's booked what</h2>
    <div class="tbl"><table><thead><tr><th>Golfer</th><th>Flight</th><th>Lands</th><th>Leaves</th><th>Stay</th></tr></thead><tbody>
      ${row(t.organizer + ' (you)', { flight: t.flight, stay: 'in' }, null, true)}
      ${L.map((f) => row(whoName(f), f.answers, f, false)).join('')}
    </tbody></table></div>
    ${rental && t.stay.totalCost ? `<p class="fine">Rental: ${ins} of ${N} in · ${money(t.stay.totalCost / N)} per person right now.${open ? ` ${open === 1 ? '1 open spot is' : open + ' open spots are'} held in the split until you replace or remove ${open === 1 ? 'it' : 'them'}.` : ''}</p>` : ''}
    <div class="more"><h3>Invite more</h3>
      <p class="fine" style="margin-top:0">They get the same invite email.${rental ? ' They join the rental split once they opt in.' : ''}</p>
      <div class="rep"><input type="email" id="moreEmail" placeholder="friend@example.com, another@example.com" aria-label="Emails to invite"><button type="button" class="btn small" id="moreSend">Send invite</button></div>
      <div class="err" id="moreErr" hidden></div></div>
  </section>
  <section class="sec"><h2><i>2</i>When people can golf</h2>
    <div class="tbl"><table><thead><tr><th>Golfer</th>${days.map((x) => `<th>${dayLabel(x)}</th>`).join('')}</tr></thead><tbody>
      ${Gn.map((f) => `<tr><td><b>${esc(whoName(f))}</b></td>${days.map((x) => `<td>${!f.answers ? '<span class="cell-q">—</span>' : cell((f.answers.avail || {})[x] || {})}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${days.length + 1}" class="cell-q">No one yet.</td></tr>`}
    </tbody></table></div>
    <p class="fine">You're assumed available the whole trip.</p>
    <h3 style="margin:18px 0 6px;font-size:16px">Course interest</h3>
    ${counts.map((x) => `<details class="cx"><summary><span class="rk">#${x.c.rank}</span><span class="nm">${esc(x.c.name)}</span><span class="pill ${x.k ? '' : 'grey'}">${x.k} of ${Gn.length}</span><span class="chev" aria-hidden="true">›</span></summary>
      ${x.k ? `<div class="tbl cxin"><table><thead><tr><th>Interested</th>${days.map((dd) => `<th>${dayLabel(dd)}</th>`).join('')}</tr></thead><tbody>${x.who.map((f) => `<tr><td><b>${esc(whoName(f))}</b></td>${days.map((dd) => `<td>${cell((f.answers.avail || {})[dd] || {})}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="fine cxin">No one has picked this course yet.</p>'}
    </details>`).join('')}
  </section>
  <section class="sec"><h2><i>3</i>Itinerary</h2>
    <p class="lede">Emails to the whole group automatically once everyone has responded, and 7 days before the trip to everyone who has. Or send it now.</p>
    ${autoLineHtml(t.autoItinerary)}
    <button type="button" class="btn go" id="sendNow">Send itinerary now</button>
    <p class="fine">${t.itinerarySentAt ? `Last sent ${new Date(t.itinerarySentAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Sending again sends the latest version.` : 'Not sent yet.'}</p>
    ${t.deleteAfter ? `<p class="fine">FourBall deletes this trip and everyone's answers on ${fmtDay(t.deleteAfter)}, 30 days after it ends.</p>` : ''}
    ${t.testJobs ? `<div class="linkbox" style="margin-top:16px"><b>Preview only: test the daily jobs</b> These buttons don't exist on the live site.<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button type="button" class="btn small" id="testWeek">Send the 7-day email now</button><button type="button" class="btn small" id="testDel">Delete this trip now</button></div></div>` : ''}
  </section></div>`;
  bindManage(token, t);
}

/** "Itinerary auto-sends Thu, Mar 5 at 9 AM" with an on/off switch. */
function autoLineHtml(a) {
  if (!a) return '';
  const when = `${fmtDay(a.date)} at 9 AM Central`;
  if (a.state === 'sent') return `<p class="fine" style="margin-bottom:12px">7-day itinerary sent ${new Date(a.sentAt).toLocaleString('en-US', { month: 'short', day: 'numeric' })}.</p>`;
  if (a.state === 'passed') return `<p class="fine" style="margin-bottom:12px">Auto-send passed. Use Send itinerary now.</p>`;
  return `<label class="autoline" style="display:flex;gap:10px;align-items:center;margin:0 0 14px;font-size:14px;cursor:pointer">
    <input type="checkbox" id="autoOn" ${a.enabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--btn)">
    <span>${a.enabled ? `Itinerary auto-sends ${when}` : `Auto-send is off (would have sent ${when})`}</span></label>`;
}

function bindManage(token, t) {
  if ($('autoOn')) $('autoOn').onchange = async (e) => {
    e.target.disabled = true;
    const r = await api(`/api/manage/${token}/auto`, { on: e.target.checked });
    await openManage(token, true);
    toast(!r.ok ? "Couldn't change that. Try again." : e.target.checked ? 'The 7-day itinerary is on' : 'The 7-day itinerary is off');
  };
  if ($('testWeek')) $('testWeek').onclick = async () => {
    $('testWeek').disabled = true;
    const r = await api(`/api/manage/${token}/test`, { job: 'week-out' });
    await openManage(token, true);
    toast(!r.ok ? (r.data.detail || 'Test failed.') : r.data.emailed && r.data.emailed.failed ? "The 7-day email didn't send." : '7-day email sent to you and everyone who has responded');
  };
  if ($('testDel')) $('testDel').onclick = async () => {
    if (!confirm('Delete this test trip and all its answers now?')) return;
    $('testDel').disabled = true;
    const r = await api(`/api/manage/${token}/test`, { job: 'delete' });
    if (!r.ok) { $('testDel').disabled = false; toast(r.data.detail || 'Test failed.'); return; }
    openManage(token);
  };
  const M = G.mUI, re = () => openManage(token, true);
  document.querySelectorAll('[data-replace]').forEach((b) => { b.onclick = () => { M.rep = b.dataset.replace; M.rem = null; const y = window.scrollY; renderManage(); window.scrollTo(0, y); $('repEmail').focus(); }; });
  document.querySelectorAll('[data-remove]').forEach((b) => { b.onclick = () => { M.rem = b.dataset.remove; M.rep = null; const y = window.scrollY; renderManage(); window.scrollTo(0, y); }; });
  document.querySelectorAll('[data-mcancel]').forEach((b) => { b.onclick = () => { M.rep = M.rem = null; const y = window.scrollY; renderManage(); window.scrollTo(0, y); }; });
  if ($('repSend')) $('repSend').onclick = async () => {
    const e = $('repEmail').value.trim();
    if (!emailOk(e)) { $('repErr').hidden = false; $('repErr').textContent = 'Enter a valid email.'; return; }
    $('repSend').disabled = true;
    const r = await api(`/api/manage/${token}/invite`, { emails: [e], replaces: M.rep });
    if (!r.ok) { $('repSend').disabled = false; $('repErr').hidden = false; $('repErr').textContent = r.data.detail || "Couldn't add them. Try again."; return; }
    M.rep = null; await re(); toast(r.data.emailed && r.data.emailed.failed ? `${nm(e)} added, but the email didn't send. Share your friends' link with them.` : `Invite sent to ${nm(e)}`);
  };
  if ($('remYes')) $('remYes').onclick = async () => {
    $('remYes').disabled = true;
    const r = await api(`/api/manage/${token}/remove`, { id: M.rem });
    M.rem = null;
    if (!r.ok) { toast(r.data.detail || "Couldn't remove that spot. Try again."); }
    await re();
  };
  $('sendNow').onclick = async () => {
    $('sendNow').disabled = true; $('sendNow').textContent = 'Sending…';
    const r = await api(`/api/manage/${token}/itinerary`, {});
    await re();
    toast(!r.ok || (r.data.emailed && r.data.emailed.failed) ? "The itinerary didn't send. Try again in a minute." : 'Itinerary sent to the group');
  };
  $('moreSend').onclick = async () => {
    const list = $('moreEmail').value.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean), err = $('moreErr');
    const badOnes = list.filter((x) => !emailOk(x));
    if (!list.length || badOnes.length) { err.hidden = false; err.textContent = list.length ? `Check this email: ${badOnes.join(', ')}` : 'Enter at least one email.'; return; }
    $('moreSend').disabled = true;
    const r = await api(`/api/manage/${token}/invite`, { emails: list });
    if (!r.ok) { $('moreSend').disabled = false; err.hidden = false; err.textContent = r.data.detail || "Couldn't add them. Try again."; return; }
    await re(); toast(r.data.emailed && r.data.emailed.failed ? "Added, but the emails didn't send. Share your friends' link with them." : `Invite sent to ${list.length === 1 ? nm(list[0]) : list.length + ' people'}`);
  };
}

/* ---------------- shared ---------------- */

function toast(msg) {
  let el = $('fbToast');
  if (!el) { el = document.createElement('div'); el.id = 'fbToast'; el.className = 'fb-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.hidden = false;
  clearTimeout(el._h); el._h = setTimeout(() => { el.hidden = true; }, 3200);
}

document.addEventListener('click', async (ev) => {
  const c = ev.target.closest('[data-copy]');
  if (c) {
    const text = c.dataset.copy;
    try { await navigator.clipboard.writeText(text); toast('Link copied'); }
    catch { const sel = window.getSelection(), code = c.closest('.linkbox').querySelector('code'); const range = document.createRange(); range.selectNodeContents(code); sel.removeAllRanges(); sel.addRange(range); toast('Press Copy to copy the selected link'); }
    return;
  }
  if (!G.join || !/^#join\//.test(location.hash)) return;
  const t = G.join.t, ui = joinUI(t);
  let b;
  if ((b = ev.target.closest('[data-who]'))) { G.joinUI[G.join.token] = freshJoinUI(t, b.dataset.who); renderJoinKeep(); return; }
  if ((b = ev.target.closest('[data-jtv]'))) { ui.travelers = Math.max(1, Math.min(9, ui.travelers + Number(b.dataset.jtv))); renderJoinKeep(); return; }
  if ((b = ev.target.closest('[data-jap]'))) { if (b.dataset.jap !== ui.airport) { ui.airport = b.dataset.jap; ui.flight = null; renderJoinKeep(); } return; }
  if ((b = ev.target.closest('[data-jfl]'))) { const list = G.joinFlights[`${ui.home}|${ui.airport}`]; const f = Array.isArray(list) && list[Number(b.dataset.jfl)]; if (f) { ui.flight = f; renderJoinKeep(); } return; }
  if ((b = ev.target.closest('[data-jho]'))) { ui.stay = 'h:' + b.dataset.jho; renderJoinKeep(); }
});

/* ================= Site pages: cover (/), How It Works, Contact Us =================
   One page serves every path; Netlify rewrites /book, /how-it-works and /contact to it.
   Invite, organizer and can't-make-it links (#join, #manage, #cant) work on any path. */

function sitePage() {
  const p = location.pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
  if (p === '') return 'cover';
  if (p === '/how-it-works') return 'how';
  if (p === '/contact') return 'contact';
  return 'book';
}

let logoN = 0;
/** The logo, with its clip path renamed so each copy draws on its own. */
function logoHtml() {
  const src = document.querySelector('#searchView .logo');
  const n = ++logoN;
  return src ? src.innerHTML.replace(/logoclip/g, 'sitelogo' + n) : 'FourBall';
}
function navHtml(current) {
  const cur = (k) => (k === current ? ' aria-current="page"' : '');
  return `<div class="sitenav"><button type="button" class="menubtn" aria-label="Menu" aria-expanded="false">☰</button>
    <div class="navlinks"><a href="/how-it-works"${cur('how')}>How It Works</a><a href="/contact"${cur('contact')}>Contact Us</a><a class="navbook" href="/book/"${cur('book')}>Book Now</a></div></div>`;
}
function barHtml(current) {
  return `<header class="sitebar sitewrap"><a class="logo" href="/">${logoHtml()}</a>${navHtml(current)}</header>`;
}
function closeMenus() { document.querySelectorAll('.sitenav.open').forEach((n) => { n.classList.remove('open'); n.querySelector('.menubtn').setAttribute('aria-expanded', 'false'); }); }
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('.menubtn');
  if (b) { const nav = b.closest('.sitenav'); const open = !nav.classList.contains('open'); closeMenus(); nav.classList.toggle('open', open); b.setAttribute('aria-expanded', String(open)); return; }
  if (!ev.target.closest('.navlinks')) closeMenus();
});
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeMenus(); });

/** Put the nav on the search and trip pages, next to their logos. */
function addSiteNav() {
  const top = document.querySelector('#searchView .topnav');
  if (top && !top.querySelector('.sitenav')) top.insertAdjacentHTML('beforeend', navHtml('book'));
  const tn = document.querySelector('#tripView nav');
  if (tn && !tn.querySelector('.sitenav')) tn.insertAdjacentHTML('beforeend', navHtml('book'));
}

function hideSite() {
  $('siteView').hidden = true;
  document.body.classList.remove('is-cover', 'no-nav');
}
function showSite(page) {
  $('searchView').hidden = true;
  $('tripView').hidden = true;
  const v = $('siteView');
  v.hidden = false;
  document.body.classList.remove('no-nav');
  document.body.classList.toggle('is-cover', page === 'cover');
  window.scrollTo(0, 0);
  if (page === 'cover') renderCover(v);
  else if (page === 'how') renderHow(v);
  else renderContact(v);
}

const PIN_SVG = '<svg class="cover-pin" viewBox="0 0 56 56" aria-hidden="true"><line x1="22" y1="48" x2="22" y2="10" style="stroke:var(--pole)" stroke-width="2.6" stroke-linecap="round"/><path d="M23 10 l20 7.5 l-20 7.5z" style="fill:var(--accent)"/><circle cx="22" cy="48" r="4" style="fill:var(--accent)"/></svg>';

function renderCover(v) {
  document.title = 'FourBall — Plan the trip. Skip the group chat.';
  v.innerHTML = `<section class="cover">
    <svg class="map" id="coverMap" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true"></svg>
    ${barHtml('cover')}
    <div class="cover-body">
      ${PIN_SVG}
      <h1>Plan the Trip. <span class="hl">Skip The Group Chat</span></h1>
      <p>Four guys. Four cities. FourBall plans it all.</p>
      <a class="sbtn" href="/book/">Book Now</a>
    </div></section>`;
  renderMap('coverMap', { cx: 600, cy: 400, rings: 16, step: 40, pin: false });
}

function renderHow(v) {
  document.title = 'How It Works · FourBall';
  const contours = [70, 150, 230, 310, 390, 470, 550, 630].map((rx) => `<ellipse cx="960" cy="200" rx="${rx}" ry="${Math.round(rx * 0.572)}"/>`).join('');
  v.innerHTML = `<div class="fb">
<section class="hero">
<svg class="contours" aria-hidden="true" viewBox="0 0 1200 520" preserveAspectRatio="xMidYMid slice"><g fill="none" stroke-width="1.4">${contours}</g></svg>
${barHtml('how')}
<div class="wrap hero-in">
<p class="eyebrow">How it works</p>
<h1>Plan the trip. <span class="hl">Skip the group chat.</span></h1>
<p class="lede">FourBall finds golf trips your group can actually get to, lines up flights, hotels and tee times, and turns everyone’s plans into one itinerary. You book direct. FourBall never takes a payment.</p>
<div class="cta-row"><a class="btn go big" href="/book/">Book Now</a><button type="button" class="btn big" id="toSteps">See the five steps</button></div>
</div>
</section>

<main class="wrap" id="steps">

<section class="step">
<div class="copy"><p class="num">01 · Find</p><h2>Start with the golf.</h2><p>Browse ranked courses near a real airport, so every trip on the list is one your group can reach. Filter out the courses that only book by phone, and choose between staying at the resort or nearby.</p></div>
<div class="card"><div class="chips"><span class="chip on">Book online</span><span class="chip">Call the pro shop</span><span class="chip on">Stay on-resort</span><span class="chip">Nearby hotels</span></div>
<div class="li"><span class="rank">01</span><div><b>Whistling Straits</b><div class="tags"><span class="tag ok">Book online</span><span class="tag">On-resort lodging</span></div></div></div>
<div class="li"><span class="rank">02</span><div><b>Erin Hills</b><div class="tags"><span class="tag ok">Book online</span><span class="tag">On-resort lodging</span></div></div></div>
<div class="li"><span class="rank">03</span><div><b>Pinehurst No. 2</b><div class="tags"><span class="tag ok">Book online</span><span class="tag">On-resort lodging</span></div></div></div></div>
</section>

<section class="step flip">
<div class="copy"><p class="num">02 · Plan</p><h2>One trip page for the whole thing.</h2><p>Pick a destination and FourBall breaks the trip down: live flights with nonstops first, hotels by distance from the first tee with starting rates, and the courses. Every result opens the airline, hotel or course’s own site with your search already filled in.</p></div>
<div class="card"><p class="sect">Flights · nonstops first</p>
<div class="row"><div><b>DFW → MKE</b> <span class="tag ok">Nonstop</span><small>Live fares, sorted by price</small></div><span class="ext">Book on airline ↗</span></div>
<div class="row"><div><b>DFW → MKE</b> <span class="tag">1 stop</span></div><span class="ext">Book on airline ↗</span></div>
<p class="sect">Hotels · by distance</p>
<div class="row"><div><b>Closest to the first tee</b><small>Starting rate shown up front</small></div><span class="ext">Book direct ↗</span></div>
<p class="sect">Courses</p>
<div class="row"><div><b>Tee times you picked</b></div><span class="ext">Book with course ↗</span></div></div>
</section>

<section class="step">
<div class="copy"><p class="num">03 · Invite</p><h2>Send one link, not forty texts.</h2><p>Save the trip and FourBall emails the crew a Join Trip link. Each person picks the courses they want to play and when they’re free each day: morning, afternoon or both.</p></div>
<div class="card"><p class="sect mint">Join trip</p><p class="big">You’re invited. Pick your rounds.</p>
<div class="check on">Whistling Straits</div><div class="check">Erin Hills</div>
<div class="day"><b>Friday</b><span class="pills"><span class="chip">AM</span><span class="chip on">PM</span><span class="chip">Both</span></span></div>
<div class="day"><b>Saturday</b><span class="pills"><span class="chip">AM</span><span class="chip">PM</span><span class="chip on">Both</span></span></div></div>
</section>

<section class="step flip">
<div class="copy"><p class="num">04 · The house</p><h2>Keep the group under one roof.</h2><p>The organizer pins a rental for the group and FourBall splits the cost evenly. Everyone sees who’s in. Opting out is allowed, but the whole group gets an email with the new split. Enjoy the roast.</p></div>
<div class="card"><div class="photo">${HOW_PHOTO ? `<img src="${HOW_PHOTO}" alt="Desert rental home on a hilltop above private putting greens in Scottsdale, Arizona">` : '<div class="lphoto ph" style="width:100%;height:100%;border-radius:0;margin:0"></div>'}<span class="loc">Scottsdale, AZ</span></div>
<div class="who"><span class="avs"><span class="av">Y</span><span class="av">R</span><span class="av">J</span><span class="av off">?</span></span><b><span class="hl">3 of 4</span> in</b></div>
<span class="btn go big">Opt in</span><span class="quiet">I can’t stay with the group</span></div>
</section>

<section class="step">
<div class="copy"><p class="num">05 · One itinerary</p><h2>Everyone gets the same plan.</h2><p>As friends lock in their choices, FourBall combines everyone’s flights, arrival times and lodging into one itinerary and emails it to the group. Nobody has to scroll back through the chat to find out who lands when.</p></div>
<div class="card"><p class="sect">trips@levyanalytics.com</p><p class="big">Your trip itinerary</p>
<div class="person"><span class="pav">Y</span><div><b>You</b><small>Lands Thu 4:10 PM · The house</small></div></div>
<div class="person"><span class="pav">R</span><div><b>Ryan</b><small>Lands Thu 5:35 PM · The house</small></div></div>
<div class="person"><span class="pav">J</span><div><b>Jake</b><small>Lands Fri 9:20 AM · The house</small></div></div>
<div class="person"><span class="pav">C</span><div><b>Chris</b><small>Lands Fri 11:05 AM · Hotel nearby (roasted)</small></div></div></div>
</section>

<section class="invitee">
<p class="eyebrow">For the guys you invite</p>
<h2>Got a Join Trip link? Here’s the deal.</h2>
<div class="grid3">
<div class="mini"><b>No account needed</b><p>FourBall emails you the link. Open it on your phone and you’re in.</p></div>
<div class="mini"><b>Pick your rounds</b><p>Check the courses you want to play and set when you’re free each day.</p></div>
<div class="mini"><b>Opt in to the house</b><p>One tap to stay with the group. Your share is shown before you commit.</p></div>
</div>
</section>

<section class="faq">
<h2>Questions</h2>
<div class="qa"><b>Does FourBall take payments?</b><p>No. You book flights, hotels and tee times on the airline, hotel or course’s own site. No money changes hands in FourBall.</p></div>
<div class="qa"><b>Do my friends need an account?</b><p>No. Your Join Trip link is all they need to pick courses, set their days and opt in.</p></div>
<div class="qa"><b>What happens to our trip info?</b><p>FourBall keeps only what the trip needs, like names and email addresses, and deletes it about 30 days after the trip ends.</p></div>
</section>

<section class="end"><h2>Plan the trip. <span class="hl">Skip the group chat.</span></h2><a class="btn go big" href="/book/">Book Now</a></section>
</main>
</div>`;
  $('toSteps').onclick = () => $('steps').scrollIntoView({ behavior: 'smooth' });
}
/** The house photo for How It Works, once it's added to the site (public/img). */
const HOW_PHOTO = '';

function renderContact(v) {
  document.title = 'Contact Us · FourBall';
  v.innerHTML = `${barHtml('contact')}<main class="sitewrap contact">
    <h1>Contact Us</h1>
    <p class="sub">Questions, ideas, or a course we should add? Send a note and we’ll get back to you.</p>
    <form class="cform" id="cform" novalidate>
      <label>Your name<input type="text" id="cName" autocomplete="name" maxlength="80" required></label>
      <label>Your email<input type="email" id="cEmail" autocomplete="email" maxlength="254" required></label>
      <label>Message<textarea id="cMsg" maxlength="5000" required></textarea></label>
      <div class="hp" aria-hidden="true"><label>Company<input type="text" id="cCo" tabindex="-1" autocomplete="off"></label></div>
      <p class="err" id="cErr" role="alert" hidden></p>
      <button type="submit" class="sbtn" id="cSend">Send message</button>
    </form></main>`;
  $('cform').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('cName').value.trim(), email = $('cEmail').value.trim(), message = $('cMsg').value.trim(), err = $('cErr');
    const missing = [];
    if (!name) missing.push('your name');
    if (!emailOk(email)) missing.push('a valid email');
    if (!message) missing.push('a message');
    if (missing.length) { err.hidden = false; err.textContent = 'Please add ' + missing.join(', ') + '.'; return; }
    err.hidden = true; $('cSend').disabled = true; $('cSend').textContent = 'Sending…';
    const r = await api('/api/contact', { name, email, message, company: $('cCo').value });
    if (!r.ok) { $('cSend').disabled = false; $('cSend').textContent = 'Send message'; err.hidden = false; err.textContent = r.data.detail || "Couldn't send that. Try again in a minute."; return; }
    $('cform').outerHTML = `<div class="csent" role="status"><b>Thanks, ${esc(name.split(' ')[0])}.</b><p>Your message is on its way. We’ll reply to ${esc(email)}.</p></div>`;
  };
}

init();
addSiteNav();
renderMap('tripMap');
route();
