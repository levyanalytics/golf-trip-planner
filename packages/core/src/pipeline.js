// Orchestration: universe -> quality floor -> hard viability -> amenity tags
// -> user-facing search. Providers are injected; nothing here is wired to a
// specific vendor.
import { DEFAULT_CONFIG, applyQualityFloor, airportAccess, lodgingAccess,
         amenityTags, matchesAmenities, matchesBooking, matchesLodgingStyle,
         inSeason } from './filters.js';
import { haversineMiles } from './geo.js';
import { estimateTripCost } from './cost.js';

/**
 * Build the static destination index. Runs offline at build time; the result
 * is what the UI searches against.
 */
export async function buildIndex({ providers, config = {} }) {
  const cfg = { ...DEFAULT_CONFIG, ...config };

  const { courses, universeSize } = await providers.rankings.getCourses();
  const airports = await providers.airports.getAirports();
  const destinations = await providers.destinations.getDestinations();

  // --- Section 1: quality floor -------------------------------------------
  const floor = applyQualityFloor(courses, universeSize, cfg.qualityFloorPercentile);
  const playable = floor.surviving.filter(
    (c) => !cfg.excludeAccessTypes.includes(c.access)
  );

  const byDest = new Map();
  for (const c of playable) {
    if (!byDest.has(c.destinationId)) byDest.set(c.destinationId, []);
    byDest.get(c.destinationId).push(c);
  }

  // --- Sections 2 & 3: viability, then amenities --------------------------
  const kept = [];
  const rejected = [];

  for (const dest of destinations) {
    const destCourses = (byDest.get(dest.id) || []).sort((a, b) => a.rank - b.rank);
    if (destCourses.length === 0) {
      rejected.push({ id: dest.id, name: dest.name, reason: 'no_courses_above_floor' });
      continue;
    }

    const air = airportAccess(dest, airports, cfg);
    if (!air.pass) {
      rejected.push({ id: dest.id, name: dest.name, reason: 'no_airport_within_drive_time' });
      continue;
    }

    const lodgingCounts = await providers.lodging.getCounts(dest, cfg);
    const lodge = lodgingAccess(dest, cfg, lodgingCounts);
    if (!lodge.pass) {
      rejected.push({
        id: dest.id, name: dest.name, reason: 'insufficient_quality_lodging',
        found: lodge.quality4Plus, required: cfg.minLodgingQuality4Plus,
      });
      continue;
    }

    const amenityData = await providers.amenities.getAmenities(dest, cfg);
    kept.push({
      ...dest,
      courses: destCourses,
      courseCount: destCourses.length,
      topScore: destCourses[0].score,
      airports: air.airports.slice(0, 4),
      lodging: {
        quality4Plus: lodge.quality4Plus,
        anchorResortRooms: lodge.anchorResortRooms,
        total: lodge.total,
        basis: lodge.basis,
      },
      amenities: amenityTags(dest, amenityData),
    });
  }

  kept.sort((a, b) => b.topScore - a.topScore);
  return {
    generatedAt: new Date().toISOString(),
    config: cfg,
    floor: {
      universeSize,
      cutoffRank: floor.cutoffRank,
      keptCourses: floor.surviving.length,
      excludedByRank: floor.excluded,
      playableAfterAccessFilter: playable.length,
    },
    destinations: kept,
    rejected,
  };
}

/** Runtime search over the built index. */
export function search(index, query = {}) {
  const {
    groupSize = 4,
    budgets = [],              // per-person contribution ceilings
    amenities = [],            // requested amenity keys
    amenityMinLevel = 2,
    bookingChannels = [],      // [] means no restriction
    lodgingStyle = 'any',      // any | onsite | nearby
    startDate, endDate,
    originIata,
    loyalty = {},
    nights, rounds,
    airportsByIata = {},
  } = query;

  const tripNights = nights ?? estimateNights(startDate, endDate);
  const tripRounds = rounds ?? Math.max(1, tripNights);
  const monthIndex = startDate ? Number(startDate.slice(5, 7)) : new Date().getMonth() + 1;
  const origin = originIata ? airportsByIata[originIata] : null;

  // The binding budget for a group is the LOWEST contribution, not the average:
  // the trip only happens if everyone can pay for it.
  const bindingBudget = budgets.length ? Math.min(...budgets.map(Number).filter((n) => !Number.isNaN(n))) : null;

  const results = [];
  for (const dest of index.destinations) {
    if (!matchesAmenities(dest.amenities, amenities, amenityMinLevel)) continue;
    if (!matchesLodgingStyle(dest, lodgingStyle, index.config)) continue;

    // Narrow to courses the group can actually reserve. If none survive, the
    // destination is not an option for them — drop it rather than showing
    // rounds they cannot book.
    const bookable = dest.courses.filter((c) => matchesBooking(c, bookingChannels));
    if (bookable.length === 0) continue;

    const seasonOk = inSeason(dest, startDate, endDate);

    const destAirport = dest.airports[0];
    const airMiles = origin && destAirport ? haversineMiles(origin, destAirport) : 0;

    const cost = estimateTripCost({
      courses: bookable,
      destination: dest,
      nights: tripNights,
      rounds: tripRounds,
      groupSize,
      monthIndex,
      originAirport: origin,
      destAirport,
      airMiles,
      loyalty,
    });

    results.push({
      ...dest,
      courses: bookable,
      courseCount: bookable.length,
      topScore: bookable[0].score,
      allCourseCount: dest.courseCount,
      inSeason: seasonOk,
      cost,
      withinBudget: bindingBudget === null ? null : cost.perPerson.total <= bindingBudget,
      budgetHeadroom: bindingBudget === null ? null : bindingBudget - cost.perPerson.total,
    });
  }

  results.sort((a, b) => {
    if (a.inSeason !== b.inSeason) return a.inSeason ? -1 : 1;
    if (a.withinBudget !== b.withinBudget) return a.withinBudget ? -1 : 1;
    return b.topScore - a.topScore;
  });
  return { query: { ...query, bindingBudget, tripNights, tripRounds }, results };
}

export function estimateNights(startDate, endDate) {
  if (!startDate || !endDate) return 3;
  const a = new Date(startDate + 'T00:00:00Z');
  const b = new Date(endDate + 'T00:00:00Z');
  const n = Math.round((b - a) / 86400000);
  return n > 0 ? n : 3;
}
