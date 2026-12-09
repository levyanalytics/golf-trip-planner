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
  budgets: [3400, 3400, 1900, 3400],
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
  window.addEventListener('hashchange', route);
  route();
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
  const last = state.budgets[state.budgets.length - 1] ?? 3000;
  while (state.budgets.length < state.groupSize) state.budgets.push(last);
  state.budgets.length = state.groupSize;
}

function renderBudgets() {
  const host = $('budgets');
  host.innerHTML = state.budgets.map((v, i) => `
    <div class="budget-row">
      <span>${i + 1}</span>
      <input type="number" id="budget-${i}" min="0" step="50" value="${v}" aria-label="Golfer ${i + 1} budget">
    </div>`).join('');
  host.querySelectorAll('input').forEach((input, i) => {
    input.addEventListener('input', () => {
      state.budgets[i] = Number(input.value) || 0;
      renderBinding();
      run();
    });
  });
  renderBinding();
}

function renderBinding() {
  const min = Math.min(...state.budgets);
  const spread = Math.max(...state.budgets) - min;
  $('binding').innerHTML = spread === 0
    ? `Everyone is in at <b>${money(min)}</b>. That is the ceiling.`
    : `The trip is capped at <b>${money(min)}</b> — the lowest contribution, not the ${money(state.budgets.reduce((a, b) => a + b, 0) / state.budgets.length)} average.`;
}

/* Contour lines of a green, drawn behind the hero. Colors come from CSS variables
   so the map follows light and dark mode. */
function renderMap() {
  const svg = $('map');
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

  let rows = out.results;
  if (state.hideOffSeason) rows = rows.filter((r) => r.inSeason);

  const sorters = {
    quality: (a, b) => b.topScore - a.topScore,
    price: (a, b) => a.cost.perPerson.total - b.cost.perPerson.total,
    depth: (a, b) => b.courseCount - a.courseCount,
    drive: (a, b) => a.airports[0].driveMinutes - b.airports[0].driveMinutes,
  };
  rows = [...rows].sort((a, b) => {
    if (a.withinBudget !== b.withinBudget) return a.withinBudget ? -1 : 1;
    if (a.inSeason !== b.inSeason) return a.inSeason ? -1 : 1;
    return sorters[state.sort](a, b);
  });

  LAST.rows = out.results;
  LAST.query = out.query;

  const fit = rows.filter((r) => r.withinBudget).length;
  $('resultCount').textContent = rows.length === 0
    ? 'No destinations match'
    : `${fit} of ${rows.length} destinations fit ${money(out.query.bindingBudget)} a head`;

  $('results').innerHTML = rows.length
    ? rows.map((r) => destRow(r, out.query)).join('')
    : `<div class="empty"><b>Nothing clears every filter.</b>
        ${state.bookingChannels.length === 1 && state.bookingChannels[0] === 'online'
          ? 'Online-only booking is the likely culprit — most of the top destination courses are sold through their resort. Try allowing those back in.'
          : 'Loosen the amenity requirements, widen the dates, or raise the lowest budget — that last one is what usually binds.'}</div>`;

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
      ? `<div class="headroom ok">${money(r.budgetHeadroom)} under cap</div>`
      : `<div class="headroom over">${money(-r.budgetHeadroom)} over cap</div>`;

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
        <div class="amt" id="tot-${r.id}">${money(c.total)}</div>
        <div class="per">per golfer · ${q.tripNights} nights</div>
        <div class="grp">${money(r.cost.groupTotal)} for ${q.groupSize}</div>
      </div>
      <div class="ledger">
        <div><span>Golf · ${q.tripRounds} rounds</span><span>${money(c.golf)}</span></div>
        <div><span>Lodging</span><span>${money(c.lodging)}</span></div>
        <div><span>Airfare<em class="src" id="src-${r.id}">est.</em></span><span id="air-${r.id}">${money(c.airfare)}</span></div>
        <div><span>Ground</span><span>${money(c.ground)}</span></div>
        <div><span>Food</span><span>${money(c.dining)}</span></div>
      </div>
      ${headroom}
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
  if (totEl) totEl.textContent = money(c.total - c.airfare + data.perPerson);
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

/* =====================================================================
   Trip page: #trip/<destination-id>
   Flights, then hotels, then courses, then the invite email. Live prices
   come from /api/fares and /api/hotels; with no provider key configured
   those answer 503 and each section falls back to pre-filled search links
   on the airline and hotel sites. Fourball never books or takes payment.
   ===================================================================== */
const LAST = { rows: [], query: null };
const trip = { id: null, airport: null, rooms: null, flights: null, hotels: null, picked: { flight: null, hotel: null }, scrollY: 0 };
const AIRLINE_NAMES = { AA: 'American', DL: 'Delta', UA: 'United', WN: 'Southwest', AS: 'Alaska', B6: 'JetBlue', F9: 'Frontier', NK: 'Spirit', G4: 'Allegiant', HA: 'Hawaiian', SY: 'Sun Country' };
const HOTEL_BRAND_WORDS = {
  marriott: ['marriott', 'courtyard', 'residence inn', 'springhill', 'fairfield', 'westin', 'sheraton', 'ritz-carlton', 'renaissance', 'autograph', 'aloft', 'towneplace', 'ac hotel', 'four points', 'le meridien', 'w hotel', 'st. regis', 'jw '],
  hilton: ['hilton', 'hampton', 'embassy suites', 'doubletree', 'homewood', 'home2', 'tru by', 'conrad', 'waldorf', 'canopy', 'curio', 'tapestry'],
  hyatt: ['hyatt', 'andaz', 'thompson', 'alila'],
  ihg: ['holiday inn', 'intercontinental', 'crowne plaza', 'kimpton', 'staybridge', 'candlewood', 'avid', 'even hotel', 'hotel indigo'],
};
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDay = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const fmtShort = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
function fmtTime(local) {
  const m = /T(\d{2}):(\d{2})/.exec(local || '');
  if (!m) return '';
  const h = +m[1], ap = h < 12 ? 'a' : 'p';
  return `${((h + 11) % 12) + 1}:${m[2]}${ap}`;
}
const fmtDur = (min) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
const stopsText = (l) => l.stops === 0 ? 'Nonstop' : `${l.stops} stop${l.stops > 1 ? 's' : ''}${l.via.length ? ' (' + l.via.join(', ') + ')' : ''}`;
function brandOf(name) {
  const n = String(name || '').toLowerCase();
  return Object.keys(HOTEL_BRAND_WORDS).find((k) => HOTEL_BRAND_WORDS[k].some((w) => n.includes(w))) || null;
}
const tripNights = () => Math.max(1, Math.round((Date.parse(state.end) - Date.parse(state.start)) / 864e5));

function route() {
  const m = /^#trip\/([a-z0-9-]+)$/.exec(location.hash);
  const r = m && LAST.rows.find((x) => x.id === m[1]);
  const onTrip = !!r;
  if (onTrip && trip.id !== r.id) {
    trip.scrollY = trip.id ? trip.scrollY : window.scrollY;
    Object.assign(trip, { id: r.id, airport: r.airports[0].iata, rooms: defaultRooms(state.groupSize), flights: null, hotels: null, picked: { flight: null, hotel: null } });
  }
  $('home').hidden = onTrip;
  $('homeHero').hidden = onTrip;
  $('trip').hidden = !onTrip;
  $('tripHero').hidden = !onTrip;
  if (onTrip) {
    renderTrip(r);
    window.scrollTo(0, 0);
    loadFlights(r);
    loadHotels(r);
  } else {
    if (trip.id) window.scrollTo(0, trip.scrollY || 0);
    trip.id = null;
    if (m) history.replaceState(null, '', location.pathname);
  }
}

function renderTrip(r) {
  const n = state.groupSize, nights = tripNights();
  const place = hotelPlace(r);
  $('tripHero').innerHTML = `
    <a class="back" href="#">← All destinations</a>
    <h1>${esc(r.name)}</h1>
    <p class="tmeta"><b>${n} golfers</b> from <b>${esc(state.origin)}</b> · <b>${fmtShort(state.start)}–${fmtShort(state.end)}</b> · ${nights} nights<a href="#">Change</a></p>
    <div class="badges">
      ${r.budgetHeadroom == null ? '' : r.budgetHeadroom >= 0
        ? `<span class="badge ok">${money(r.budgetHeadroom)} under budget (est.)</span>`
        : `<span class="badge warn">${money(-r.budgetHeadroom)} over budget (est.)</span>`}
      ${r.stayAndPlay && r.stayAndPlay.onSite ? '<span class="badge onsite">Stay on site</span>' : ''}
      <span class="badge">${r.courseCount} courses</span>
    </div>`;

  const roomOpts = [...new Set([1, defaultRooms(n), n])].sort((a, b) => a - b);
  $('tripMain').innerHTML = `
    <section class="sec" aria-labelledby="h-flights">
      <h2 id="h-flights"><i>1</i>Flights</h2>
      <p class="lede">Round trip from ${esc(state.origin)}, ${fmtDay(state.start)} to ${fmtDay(state.end)}. Prices are per person; each flight opens on the airline's own site to book.</p>
      <div class="picker" role="group" aria-label="Fly into">
        ${r.airports.slice(0, 3).map((a) => `
          <button type="button" class="pick" data-airport="${a.iata}" aria-pressed="${a.iata === trip.airport}">${a.iata} · ${esc(a.name || (AIRPORTS.find((x) => x.iata === a.iata) || {}).name || a.city || '')}<small>${a.driveMinutes} min to the courses</small></button>`).join('')}
      </div>
      <div id="flightList"><div class="loading">Finding flights…</div></div>
    </section>

    <section class="sec" aria-labelledby="h-hotels">
      <h2 id="h-hotels"><i>2</i>Hotels</h2>
      ${r.stayAndPlay && r.stayAndPlay.onSite ? `<div class="callout"><b>Stay on site: ${esc(r.stayAndPlay.resort)}.</b> Resort rooms usually come bundled with tee times, so book the stay-and-play package directly with the resort.</div>` : ''}
      <p class="lede">${r.stayAndPlay && r.stayAndPlay.onSite ? 'Or stay nearby. ' : ''}Places to stay near ${esc(place)} for ${fmtShort(state.start)}–${fmtShort(state.end)}. Each one opens on the hotel's own site to book.</p>
      <div class="picker" role="group" aria-label="Rooms">
        ${roomOpts.map((k) => `<button type="button" class="pick" data-rooms="${k}" aria-pressed="${k === trip.rooms}">${k} ${k === 1 ? 'room' : 'rooms'}<small>${Math.ceil(n / k)} per room</small></button>`).join('')}
      </div>
      <div id="hotelList"><div class="loading">Finding hotels…</div></div>
    </section>

    <section class="sec" aria-labelledby="h-courses">
      <h2 id="h-courses"><i>3</i>Courses</h2>
      <p class="lede">The rounds your group can book here, and how each one is booked.</p>
      ${r.courses.map((c) => `
        <div class="crow"><span class="rk">#${c.rank}</span><span class="nm">${esc(c.name)}</span>
          <span class="how ${c.booking}">${{ online: 'Book online', resort: 'Through resort', phone: 'Call the club' }[c.booking] || esc(c.access)}</span>
          ${c.bookingNote ? `<span class="cnote">${esc(c.bookingNote)}</span>` : ''}</div>`).join('')}
    </section>

    <section class="sec" aria-labelledby="h-invite">
      <h2 id="h-invite"><i>4</i>Invite your friends</h2>
      <p class="lede">Booked? Add what you booked and send the itinerary to the group so everyone's on the same page.</p>
      <form id="invite" class="invite-grid" autocomplete="off">
        <div class="field"><label for="inv-flight">Your flight</label><input type="text" id="inv-flight" placeholder="American 1234, DFW 7:05a → MRY 9:40a"></div>
        <div class="field"><label for="inv-return">Return flight</label><input type="text" id="inv-return" placeholder="American 1235, MRY 5:10p → DFW 10:45p"></div>
        <div class="field"><label for="inv-hotel">Hotel</label><input type="text" id="inv-hotel" placeholder="Hotel name"></div>
        <div class="row2">
          <div class="field"><label for="inv-in">Check in</label><input type="date" id="inv-in" value="${state.start}"></div>
          <div class="field"><label for="inv-out">Check out</label><input type="date" id="inv-out" value="${state.end}"></div>
        </div>
        <div class="field wide"><label for="inv-to">Friends' emails</label><input type="email" id="inv-to" multiple placeholder="sam@example.com, jordan@example.com"></div>
        <div class="field wide"><label for="inv-note">Note (optional)</label><textarea id="inv-note" placeholder="Tee times to follow. Book the same flight if you can!"></textarea></div>
      </form>
      <div class="preview" id="invPreview" aria-live="polite"></div>
      <div class="send">
        <a class="btn-go" id="sendMail" href="#">Open in Mail</a>
        <a class="btn-ghost" id="sendGmail" href="#" target="_blank" rel="noopener">Gmail ↗</a>
        <a class="btn-ghost" id="sendOutlook" href="#" target="_blank" rel="noopener">Outlook ↗</a>
        <button type="button" class="btn-ghost" id="sendCopy">Copy text</button>
      </div>
      <p class="fine" id="copyNote">Fourball doesn't send email; it opens a ready-to-send draft in your email app.</p>
    </section>`;

  renderCost(r);
  updateInvite(r);
}

function flightFallback(r) {
  const q = { from: state.origin, to: trip.airport, depart: state.start, ret: state.end, adults: state.groupSize };
  return `
    <div class="soon"><b>Live flight prices are coming soon.</b> For now, each airline opens with your route, dates and ${state.groupSize} travelers filled in.</div>
    <a class="btn-go" href="${googleFlightsUrl(q)}" target="_blank" rel="noopener">Compare every airline on Google Flights ↗</a>
    <div class="bk">${flightLinks(q, state.loyalty.airline).map((l) => `
      <a class="${l.preferred ? 'pref' : ''}" href="${l.url}" target="_blank" rel="noopener"><b>${l.name} ↗</b><span>${l.preferred ? 'Your airline' : `${q.from} → ${q.to}`}</span></a>`).join('')}</div>
    <p class="fine">Not every airline flies every route. If one doesn't serve ${q.to}, its site will say so.</p>`;
}

async function loadFlights(r) {
  const id = r.id, ap = trip.airport, el = () => $('flightList');
  const q = { from: state.origin, to: ap, depart: state.start, ret: state.end, adults: state.groupSize };
  let data = null;
  try {
    const res = await fetch(`/api/fares?${new URLSearchParams({ from: q.from, to: q.to, depart: q.depart, ret: q.ret })}`);
    if (res.ok) data = await res.json();
  } catch { /* offline or no backend: fall back below */ }
  if (trip.id !== id || trip.airport !== ap || !el()) return;
  if (!data || !Array.isArray(data.flights)) { trip.flights = null; el().innerHTML = flightFallback(r); renderCost(r); return; }
  trip.flights = data.flights;
  if (!data.flights.length) {
    el().innerHTML = `<div class="soon"><b>No round trips found ${esc(q.from)} → ${esc(q.to)} for these dates.</b> Try the other airport, or compare on Google Flights.</div>
      <a class="btn-ghost" href="${googleFlightsUrl(q)}" target="_blank" rel="noopener">Google Flights ↗</a>`;
    renderCost(r);
    return;
  }
  const gf = googleFlightsUrl(q);
  el().innerHTML = `<div class="offers">${data.flights.map((f, i) => {
    const code = f.out.carrierCode, name = AIRLINE_NAMES[code] || f.out.carrier || code;
    const mine = state.loyalty.airline && code === state.loyalty.airline;
    const link = `/api/fare-link?${new URLSearchParams({ id: f.id, fallback: gf })}`;
    return `<div class="offer">
      <div class="who">${esc(name)}${f.mixed ? ' + partner' : ''}${mine ? '<span class="mine">Your airline</span>' : ''}</div>
      <div class="legs">
        <div>${fmtTime(f.out.depart)} → ${fmtTime(f.out.arrive)} <span>· ${esc(f.out.from)}–${esc(f.out.to)} · ${stopsText(f.out)} · ${fmtDur(f.out.minutes)}</span></div>
        ${f.back ? `<div>${fmtTime(f.back.depart)} → ${fmtTime(f.back.arrive)} <span>· ${esc(f.back.from)}–${esc(f.back.to)} · ${stopsText(f.back)} · ${fmtDur(f.back.minutes)}</span></div>` : ''}
      </div>
      <div class="price"><b>${money(f.price)}</b><small>per person</small></div>
      <a class="go btn-go" href="${link}" target="_blank" rel="noopener" data-flight="${i}">Book on ${esc(name)} ↗</a>
    </div>`;
  }).join('')}</div>
  <p class="fine">Prices are per person, round trip, as of the last search; the airline's site shows the final fare. <a href="${gf}" target="_blank" rel="noopener">Compare on Google Flights ↗</a></p>`;
  renderCost(r);
}

function hotelFallback(r) {
  const q = { place: hotelPlace(r), checkIn: state.start, checkOut: state.end, rooms: trip.rooms, adults: state.groupSize };
  return `
    <div class="soon"><b>Live hotel rates are coming soon.</b> For now, each brand opens a search near ${esc(q.place)} with your dates and ${q.rooms} ${q.rooms === 1 ? 'room' : 'rooms'} filled in.</div>
    <div class="bk">${hotelLinks(q, state.loyalty.hotel).map((h) => `
      <a class="${h.preferred ? 'pref' : ''}" href="${h.url}" target="_blank" rel="noopener"><b>${h.name} ↗</b><span>${h.preferred ? 'Your program' : h.program}</span></a>`).join('')}</div>`;
}

async function loadHotels(r) {
  const id = r.id, el = () => $('hotelList');
  const anchor = r.courses[0] && r.courses[0].lat != null ? r.courses[0] : r;
  const params = new URLSearchParams({
    place: hotelPlace(r), lat: anchor.lat, lon: anchor.lon ?? anchor.lng,
    checkIn: state.start, checkOut: state.end, adults: Math.ceil(state.groupSize / trip.rooms),
  });
  let data = null;
  try {
    const res = await fetch(`/api/hotels?${params}`);
    if (res.ok) data = await res.json();
  } catch { /* fall back below */ }
  if (trip.id !== id || !el()) return;
  if (!data || !Array.isArray(data.hotels)) { trip.hotels = null; el().innerHTML = hotelFallback(r); renderCost(r); return; }
  trip.hotels = data.hotels;
  if (!data.hotels.length) { el().innerHTML = hotelFallback(r); renderCost(r); return; }
  el().innerHTML = `<div class="offers">${data.hotels.map((h, i) => {
    const mine = state.loyalty.hotel && brandOf(h.name) === state.loyalty.hotel;
    const url = h.url || `https://www.google.com/travel/search?q=${encodeURIComponent(h.name + ' ' + hotelPlace(r))}`;
    return `<div class="offer">
      <div class="who">${esc(h.name)}${mine ? '<span class="mine">Your program</span>' : ''}</div>
      <div class="legs"><div>${h.miles} mi away <span>${h.stars ? `· ${h.stars}-star ` : ''}${h.rating ? `· ${h.rating} rating` : ''}</span></div></div>
      <div class="price"><b>${money(h.rate)}</b><small>from, per night</small></div>
      <a class="go btn-go" href="${esc(url)}" target="_blank" rel="noopener" data-hotel="${i}">Book direct ↗</a>
    </div>`;
  }).join('')}</div>
  <p class="fine">Lowest nightly rate for your dates, before the hotel's own taxes and fees. Distances are from ${esc(anchor.name || r.name)}.</p>`;
  renderCost(r);
}

function renderCost(r) {
  const c = r.cost.perPerson, n = state.groupSize, nights = tripNights();
  const cheapestFlight = trip.flights && trip.flights.length ? Math.min(...trip.flights.map((f) => f.price)) : null;
  const near = trip.hotels ? trip.hotels.filter((h) => h.miles <= 15) : [];
  const cheapestHotel = near.length ? Math.min(...near.map((h) => h.rate)) : null;
  const air = cheapestFlight ?? c.airfare;
  const lodging = cheapestHotel != null ? (cheapestHotel * nights * trip.rooms) / n : c.lodging * (trip.rooms / defaultRooms(n));
  const total = c.golf + lodging + air + c.ground + c.dining;
  const cap = LAST.query ? LAST.query.bindingBudget : null;
  const tag = (live) => `<em class="src ${live ? 'live' : ''}">${live ? 'live' : 'est.'}</em>`;
  $('tripCost').innerHTML = `
    <div class="tot">${money(total)}</div>
    <div class="sub">per golfer · ${nights} nights · ${money(total * n)} for ${n}</div>
    <div class="ledger">
      <div><span>Flights${tag(cheapestFlight != null)}</span><span>${money(air)}</span></div>
      <div><span>Lodging · ${trip.rooms} ${trip.rooms === 1 ? 'room' : 'rooms'}${tag(cheapestHotel != null)}</span><span>${money(lodging)}</span></div>
      <div><span>Golf · ${LAST.query ? LAST.query.tripRounds : 3} rounds</span><span>${money(c.golf)}</span></div>
      <div><span>Ground</span><span>${money(c.ground)}</span></div>
      <div><span>Food</span><span>${money(c.dining)}</span></div>
    </div>
    ${cap == null ? '' : total <= cap
      ? `<div class="headroom ok">${money(cap - total)} under your ${money(cap)} cap</div>`
      : `<div class="headroom over">${money(total - cap)} over your ${money(cap)} cap</div>`}
    <p class="fine" style="color:var(--muted);font-size:0.8rem;margin:12px 0 0">${cheapestFlight != null || cheapestHotel != null
      ? 'Live figures use the cheapest flight and the cheapest hotel within 15 miles.' : 'Estimates. Real prices are on the airline and hotel sites you book on.'}</p>`;
}

function inviteText(r) {
  const v = (id) => ($(id) ? $(id).value.trim() : '');
  const lines = [
    `Golf trip: ${r.name}, ${r.state}`,
    `${fmtDay(state.start)} – ${fmtDay(state.end)} (${tripNights()} nights)`,
    '',
    v('inv-flight') && `Flying in: ${v('inv-flight')}`,
    v('inv-return') && `Flying home: ${v('inv-return')}`,
    v('inv-hotel') && `Staying at: ${v('inv-hotel')} (${fmtShort(v('inv-in') || state.start)} – ${fmtShort(v('inv-out') || state.end)})`,
    '',
    'Courses on the list:',
    ...r.courses.slice(0, 5).map((c) => `• ${c.name}`),
    '',
    v('inv-note'),
    '',
    `Plan your side of it: ${location.origin}${location.pathname}#trip/${r.id}`,
  ];
  return lines.filter((l, i, a) => l !== false && l !== '' || (a[i - 1] && a[i - 1] !== '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function updateInvite(r) {
  if (!$('invPreview')) return;
  const to = $('inv-to').value.split(/[,;\s]+/).filter(Boolean).join(',');
  const subject = `Golf trip: ${r.name}, ${fmtShort(state.start)}–${fmtShort(state.end)}`;
  const body = inviteText(r);
  $('invPreview').textContent = body;
  const e = encodeURIComponent;
  $('sendMail').href = `mailto:${to}?subject=${e(subject)}&body=${e(body)}`;
  $('sendGmail').href = `https://mail.google.com/mail/?view=cm&fs=1&to=${e(to)}&su=${e(subject)}&body=${e(body)}`;
  $('sendOutlook').href = `https://outlook.office.com/mail/deeplink/compose?to=${e(to)}&subject=${e(subject)}&body=${e(body)}`;
}

document.addEventListener('click', (ev) => {
  const r = trip.id && LAST.rows.find((x) => x.id === trip.id);
  if (!r) return;
  const ap = ev.target.closest('[data-airport]');
  if (ap && ap.dataset.airport !== trip.airport) {
    trip.airport = ap.dataset.airport;
    document.querySelectorAll('[data-airport]').forEach((b) => b.setAttribute('aria-pressed', String(b === ap)));
    trip.flights = null;
    $('flightList').innerHTML = '<div class="loading">Finding flights…</div>';
    loadFlights(r);
  }
  const rm = ev.target.closest('[data-rooms]');
  if (rm && +rm.dataset.rooms !== trip.rooms) {
    trip.rooms = +rm.dataset.rooms;
    document.querySelectorAll('[data-rooms]').forEach((b) => b.setAttribute('aria-pressed', String(b === rm)));
    $('hotelList').innerHTML = '<div class="loading">Finding hotels…</div>';
    loadHotels(r);
  }
  // Remember what they clicked to book, so the invite email starts filled in.
  const fl = ev.target.closest('[data-flight]');
  if (fl && trip.flights) {
    const f = trip.flights[+fl.dataset.flight], name = AIRLINE_NAMES[f.out.carrierCode] || f.out.carrier;
    if (!$('inv-flight').value) $('inv-flight').value = `${name} ${f.out.flights.join('/')}, ${f.out.from} ${fmtTime(f.out.depart)} → ${f.out.to} ${fmtTime(f.out.arrive)}`;
    if (f.back && !$('inv-return').value) $('inv-return').value = `${name} ${f.back.flights.join('/')}, ${f.back.from} ${fmtTime(f.back.depart)} → ${f.back.to} ${fmtTime(f.back.arrive)}`;
    updateInvite(r);
  }
  const ho = ev.target.closest('[data-hotel]');
  if (ho && trip.hotels && !$('inv-hotel').value) { $('inv-hotel').value = trip.hotels[+ho.dataset.hotel].name; updateInvite(r); }
  if (ev.target.closest('#sendCopy')) {
    const text = inviteText(r);
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
      .then(() => { $('copyNote').textContent = 'Copied. Paste it into any email.'; })
      .catch(() => { $('copyNote').textContent = 'Copy failed: select the text above and copy it.'; });
  }
});
document.addEventListener('input', (ev) => {
  if (!ev.target.closest('#invite')) return;
  const r = trip.id && LAST.rows.find((x) => x.id === trip.id);
  if (r) updateInvite(r);
});

init();
