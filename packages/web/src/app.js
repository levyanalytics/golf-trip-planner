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
        <h3>${r.name}</h3>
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

init();
