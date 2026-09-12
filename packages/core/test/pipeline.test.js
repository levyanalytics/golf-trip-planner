import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { haversineMiles, estimateDriveMinutes, roadConnected } from '../src/geo.js';
import { applyQualityFloor, airportAccess, lodgingAccess, matchesAmenities,
         matchesBooking, matchesLodgingStyle, inSeason, DEFAULT_CONFIG } from '../src/filters.js';
import { search } from '../src/pipeline.js';
import { estimateGreenFee, estimateTripCost } from '../src/cost.js';

const index = JSON.parse(await readFile(new URL('../../../dist/index.json', import.meta.url)));
const courses = JSON.parse(await readFile(new URL('../../../data/courses.json', import.meta.url)));
const airports = JSON.parse(await readFile(new URL('../../../data/airports.json', import.meta.url))).airports;
const byIata = Object.fromEntries(airports.map((a) => [a.iata, a]));

// ---------- geo ----------
test('haversine matches known city pairs within 1%', () => {
  const pairs = [
    [{ lat: 33.9416, lon: -118.4085 }, { lat: 40.6413, lon: -73.7781 }, 2475], // LAX-JFK
    [{ lat: 41.9742, lon: -87.9073 }, { lat: 32.8998, lon: -97.0403 }, 802],   // ORD-DFW
    [{ lat: 47.4502, lon: -122.3088 }, { lat: 37.6213, lon: -122.3790 }, 679], // SEA-SFO
  ];
  for (const [a, b, expected] of pairs) {
    const got = haversineMiles(a, b);
    assert.ok(Math.abs(got - expected) / expected < 0.01, `${got} vs ${expected}`);
  }
});

test('drive time is monotonic in distance', () => {
  const origin = { lat: 35, lon: -80 };
  let prev = 0;
  for (const d of [0.1, 0.5, 1, 2, 3]) {
    const m = estimateDriveMinutes(origin, { lat: 35 + d, lon: -80 });
    assert.ok(m > prev, 'drive time must increase with distance');
    prev = m;
  }
});

test('islands are not road-connected to the mainland or each other', () => {
  assert.equal(roadConnected({ island: 'maui' }, { island: 'maui' }), true);
  assert.equal(roadConnected({ island: 'maui' }, { island: 'oahu' }), false);
  assert.equal(roadConnected({ island: 'maui' }, {}), false);
  assert.equal(roadConnected({}, {}), true);
});

// ---------- section 1: quality floor ----------
test('quality floor cuts against the declared universe, not the enumerated set', () => {
  const r = applyQualityFloor(courses.courses, 900, 0.4);
  assert.equal(r.cutoffRank, 360);
  assert.equal(r.surviving.length, 360);
  assert.ok(r.surviving.every((c) => c.rank <= 360));
});

test('no course below the floor reaches the built index', () => {
  const cutoff = index.floor.cutoffRank;
  for (const dest of index.destinations) {
    for (const c of dest.courses) {
      assert.ok(c.rank <= cutoff, `${c.name} rank ${c.rank} leaked past floor ${cutoff}`);
    }
  }
});

test('no private club reaches the index under default config', () => {
  for (const dest of index.destinations) {
    for (const c of dest.courses) {
      assert.notEqual(c.access, 'private', `${c.name} is private and should be excluded`);
    }
  }
});

test('courses are strictly ordered by score', () => {
  const cs = courses.courses;
  for (let i = 1; i < cs.length; i++) {
    assert.ok(cs[i - 1].score >= cs[i].score, 'rank order must follow score');
    assert.equal(cs[i].rank, i + 1);
  }
});

// ---------- section 2: hard filters ----------
test('airport filter respects the drive radius', () => {
  const dest = { lat: 35.1954, lon: -79.4695 }; // Pinehurst
  const tight = airportAccess(dest, airports, { ...DEFAULT_CONFIG, maxDriveMinutes: 20 });
  const loose = airportAccess(dest, airports, { ...DEFAULT_CONFIG, maxDriveMinutes: 120 });
  assert.equal(tight.pass, false);
  assert.equal(loose.pass, true);
  assert.ok(loose.airports.every((a) => a.driveMinutes <= 120));
});

test('airport filter honours the tier allowlist', () => {
  const bandon = { lat: 43.1190, lon: -124.4090 };
  const withNonhub = airportAccess(bandon, airports, DEFAULT_CONFIG);
  const hubsOnly = airportAccess(bandon, airports, {
    ...DEFAULT_CONFIG, acceptableAirportTiers: ['L', 'M', 'S'],
  });
  assert.equal(withNonhub.pass, true, 'OTH should serve Bandon');
  assert.equal(hubsOnly.pass, false, 'no hub within 90 minutes of Bandon');
});

test('every kept destination genuinely has an airport inside the radius', () => {
  for (const d of index.destinations) {
    assert.ok(d.airports.length > 0, `${d.name} has no airport`);
    assert.ok(
      d.airports[0].driveMinutes <= index.config.maxDriveMinutes,
      `${d.name}: ${d.airports[0].driveMinutes}min exceeds radius`
    );
  }
});

test('lodging passes on property count or resort capacity, never neither', () => {
  const cfg = DEFAULT_CONFIG;
  assert.equal(lodgingAccess({ lodgingSeed: { quality4Plus: 20 } }, cfg).pass, true);
  assert.equal(
    lodgingAccess({ lodgingSeed: { quality4Plus: 3, anchorResortRooms: 228 } }, cfg).basis,
    'resort_capacity'
  );
  assert.equal(
    lodgingAccess({ lodgingSeed: { quality4Plus: 2, anchorResortRooms: 30 } }, cfg).pass,
    false
  );
});

test('a rejected destination never appears in results', () => {
  const keptIds = new Set(index.destinations.map((d) => d.id));
  for (const r of index.rejected) {
    assert.ok(!keptIds.has(r.id), `${r.name} is both kept and rejected`);
  }
});

// ---------- section 3: amenities are soft ----------
test('amenity filter is a soft filter and never empties a valid search', () => {
  assert.equal(matchesAmenities({ nightlife: 3 }, []), true);
  assert.equal(matchesAmenities({ nightlife: 3, dining: 1 }, ['nightlife']), true);
  assert.equal(matchesAmenities({ nightlife: 1 }, ['nightlife']), false);
  assert.equal(matchesAmenities({ nightlife: 1 }, ['nightlife'], 1), true);
});

// ---------- booking channel ----------
test('every course carries a booking channel', () => {
  const valid = new Set(['online', 'resort', 'phone', 'private']);
  for (const c of courses.courses) {
    assert.ok(valid.has(c.booking), `${c.name} has booking "${c.booking}"`);
  }
});

test('booking channels match how these courses actually sell golf', () => {
  const by = Object.fromEntries(courses.courses.map((c) => [c.name, c.booking]));
  // Sold through the resort, normally with a stay
  for (const n of ['Pacific Dunes', 'Pinehurst No. 2', 'Streamsong (Red)',
                   'Whistling Straits (Straits)', 'Pebble Beach Golf Links']) {
    assert.equal(by[n], 'resort', `${n} should be resort-booked`);
  }
  // Straightforward public tee times
  for (const n of ['Bethpage State Park (Black)', 'Chambers Bay',
                   'Tobacco Road Golf Club', 'Memorial Park Golf Course']) {
    assert.equal(by[n], 'online', `${n} should be online-bookable`);
  }
});

test('booking filter narrows courses inside a destination, not just destinations', () => {
  const all = search(index, { groupSize: 4, airportsByIata: byIata });
  const online = search(index, { groupSize: 4, bookingChannels: ['online'], airportsByIata: byIata });
  const ph = online.results.find((r) => r.id === 'pinehurst');
  assert.ok(ph, 'Pinehurst has online-bookable courses and should survive');
  assert.ok(ph.courses.every((c) => c.booking === 'online'));
  const phAll = all.results.find((r) => r.id === 'pinehurst');
  assert.ok(ph.courseCount < phAll.courseCount, 'the filter must remove resort-only rounds');
  assert.equal(ph.allCourseCount, phAll.courseCount, 'the full count is retained for the UI');
});

test('a destination with no bookable course under the filter disappears', () => {
  const online = search(index, { groupSize: 4, bookingChannels: ['online'], airportsByIata: byIata });
  for (const r of online.results) {
    assert.ok(r.courses.length > 0, `${r.name} survived with no courses`);
  }
  const all = search(index, { groupSize: 4, airportsByIata: byIata });
  assert.ok(online.results.length < all.results.length, 'online-only must be a real narrowing');
});

test('filtered course list drives the cost, so green fees reflect bookable rounds', () => {
  const all = search(index, { groupSize: 4, originIata: 'DFW', airportsByIata: byIata });
  const online = search(index, { groupSize: 4, originIata: 'DFW', bookingChannels: ['online'], airportsByIata: byIata });
  const a = all.results.find((r) => r.id === 'pinehurst');
  const o = online.results.find((r) => r.id === 'pinehurst');
  assert.ok(o.cost.perPerson.golf !== a.cost.perPerson.golf,
    'dropping the resort rounds must change the golf cost');
});

test('empty channel list means no restriction', () => {
  assert.equal(matchesBooking({ booking: 'resort' }, []), true);
  assert.equal(matchesBooking({ booking: 'resort' }, ['online']), false);
  assert.equal(matchesBooking({ booking: 'online' }, ['online', 'phone']), true);
});

// ---------- lodging style ----------
test('stay-on-property filter only keeps destinations with resort lodging', () => {
  const out = search(index, { groupSize: 4, lodgingStyle: 'onsite', airportsByIata: byIata });
  assert.ok(out.results.length > 0);
  for (const r of out.results) {
    assert.equal(r.stayAndPlay.onSite, true, `${r.name} has no on-site lodging`);
    assert.ok(r.stayAndPlay.resort, `${r.name} is missing the resort name`);
  }
});

test('nearby-lodging filter accepts hotels or a real rental market', () => {
  const cfg = DEFAULT_CONFIG;
  assert.equal(matchesLodgingStyle({ lodgingSeed: { quality4Plus: 40 }, rentalMarket: 0 }, 'nearby', cfg), true);
  assert.equal(matchesLodgingStyle({ lodgingSeed: { quality4Plus: 1 }, rentalMarket: 3 }, 'nearby', cfg), true);
  assert.equal(matchesLodgingStyle({ lodgingSeed: { quality4Plus: 1 }, rentalMarket: 0 }, 'nearby', cfg), false);
  assert.equal(matchesLodgingStyle({ stayAndPlay: { onSite: false } }, 'onsite', cfg), false);
  assert.equal(matchesLodgingStyle({ anything: true }, 'any', cfg), true);
});

test('the two new filters compose without emptying the board', () => {
  const out = search(index, {
    groupSize: 4, bookingChannels: ['online'], lodgingStyle: 'onsite', airportsByIata: byIata,
  });
  assert.ok(out.results.length > 0, 'online + stay-on-site should still return options');
  for (const r of out.results) {
    assert.equal(r.stayAndPlay.onSite, true);
    assert.ok(r.courses.every((c) => c.booking === 'online'));
  }
});

test('every stay-and-play destination reports rooms', () => {
  for (const d of index.destinations) {
    if (d.stayAndPlay?.onSite) {
      assert.ok(d.stayAndPlay.rooms > 0, `${d.name} claims on-site lodging with no rooms`);
    }
  }
});

// ---------- section 4: season + budget ----------
test('season check spans the whole date range', () => {
  const summerOnly = { seasonMonths: [6, 7, 8] };
  assert.equal(inSeason(summerOnly, '2027-01-01', '2027-01-05'), false);
  assert.equal(inSeason(summerOnly, '2027-05-28', '2027-06-02'), true, 'range crossing into season counts');
  assert.equal(inSeason(summerOnly, '2027-07-01', '2027-07-04'), true);
});

test('group budget binds on the lowest contributor, not the average', () => {
  const out = search(index, {
    groupSize: 4,
    budgets: [4000, 4000, 4000, 900],
    originIata: 'DFW',
    airportsByIata: byIata,
    startDate: '2027-05-10', endDate: '2027-05-14',
  });
  assert.equal(out.query.bindingBudget, 900);
  const affordable = out.results.filter((r) => r.withinBudget);
  assert.ok(
    affordable.every((r) => r.cost.perPerson.total <= 900),
    'a result marked affordable must fit the lowest budget'
  );
});

test('search returns in-season results ahead of out-of-season ones', () => {
  const out = search(index, {
    groupSize: 4, originIata: 'DFW', airportsByIata: byIata,
    startDate: '2027-01-10', endDate: '2027-01-14',
  });
  const firstOut = out.results.findIndex((r) => !r.inSeason);
  const lastIn = out.results.map((r) => r.inSeason).lastIndexOf(true);
  if (firstOut !== -1) assert.ok(firstOut > lastIn, 'in-season block must precede out-of-season');
});

// ---------- cost model ----------
test('green fees rise with course quality', () => {
  const dest = { seasonMonths: [5] };
  const cheap = estimateGreenFee({ score: 65, access: 'public' }, 5, dest);
  const mid = estimateGreenFee({ score: 82, access: 'public' }, 5, dest);
  const elite = estimateGreenFee({ score: 96, access: 'public' }, 5, dest);
  assert.ok(cheap < mid && mid < elite, `${cheap} ${mid} ${elite}`);
});

test('off-season play is cheaper than in-season', () => {
  const dest = { seasonMonths: [6, 7, 8] };
  const peak = estimateGreenFee({ score: 90, access: 'resort' }, 7, dest);
  const off = estimateGreenFee({ score: 90, access: 'resort' }, 1, dest);
  assert.ok(off < peak);
});

test('per-person cost falls as the group grows (shared rooms and vans)', () => {
  const base = {
    courses: [{ score: 85, access: 'resort' }],
    destination: { seasonMonths: [5], lodgingSeed: { quality4Plus: 20 }, amenitySeed: { dining: 2 } },
    nights: 3, rounds: 3, monthIndex: 5,
    originAirport: byIata.DFW, destAirport: byIata.RDU, airMiles: 1060,
  };
  const solo = estimateTripCost({ ...base, groupSize: 1 }).perPerson.total;
  const four = estimateTripCost({ ...base, groupSize: 4 }).perPerson.total;
  assert.ok(four < solo, `${four} should be below ${solo}`);
});

test('airfare is zero when origin equals destination', () => {
  const c = estimateTripCost({
    courses: [{ score: 80, access: 'public' }],
    destination: { seasonMonths: [5], lodgingSeed: { quality4Plus: 20 }, amenitySeed: {} },
    nights: 2, rounds: 2, groupSize: 4, monthIndex: 5,
    originAirport: byIata.DFW, destAirport: byIata.DFW, airMiles: 0,
  });
  assert.equal(c.perPerson.airfare, 0);
});

test('hotel elite status reduces lodging but never below zero', () => {
  const base = {
    courses: [{ score: 80, access: 'public' }],
    destination: { seasonMonths: [5], lodgingSeed: { quality4Plus: 20 }, amenitySeed: {} },
    nights: 3, rounds: 3, groupSize: 4, monthIndex: 5,
    originAirport: byIata.DFW, destAirport: byIata.LAS, airMiles: 1055,
  };
  const none = estimateTripCost({ ...base, loyalty: { hotelStatus: 'none' } });
  const top = estimateTripCost({ ...base, loyalty: { hotelStatus: 'top' } });
  assert.ok(top.perPerson.lodging < none.perPerson.lodging);
  assert.ok(top.perPerson.lodging > 0);
});

// ---------- data integrity ----------
test('every course points at a destination that exists', async () => {
  const dests = JSON.parse(await readFile(new URL('../../../data/destinations.json', import.meta.url)));
  const ids = new Set(dests.destinations.map((d) => d.id));
  for (const c of courses.courses) {
    assert.ok(ids.has(c.destinationId), `${c.name} -> unknown destination ${c.destinationId}`);
  }
});

test('airport coordinates are inside the US bounding region', () => {
  for (const a of airports) {
    assert.ok(a.lat > 15 && a.lat < 72, `${a.iata} bad lat`);
    assert.ok(a.lon > -180 && a.lon < -60, `${a.iata} bad lon`);
  }
});

test('destination season months are valid and non-empty', async () => {
  const dests = JSON.parse(await readFile(new URL('../../../data/destinations.json', import.meta.url)));
  for (const d of dests.destinations) {
    assert.ok(d.seasonMonths.length > 0, `${d.id} has no season`);
    assert.ok(d.seasonMonths.every((m) => m >= 1 && m <= 12), `${d.id} bad month`);
  }
});
