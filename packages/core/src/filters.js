// Section 1-3: quality floor, hard viability filters, amenity layer.
import { estimateDriveMinutes, roadConnected } from './geo.js';

export const DEFAULT_CONFIG = {
  // Section 1 - quality floor
  qualityFloorPercentile: 0.40, // keep the top 40% of the ranked universe
  // Section 2 - hard viability checks
  maxDriveMinutes: 90,
  minLodgingQuality4Plus: 6,
  // Property count understates single-resort destinations (Streamsong has one
  // resort and 228 rooms). A destination also passes on capacity alone.
  minAnchorResortRooms: 120,
  // "Reasonable service" = scheduled commercial service. Nonhub primary
  // airports (TVC, BKG, COS, RDM...) carry real airline service and are what
  // makes destination golf reachable; excluding them cuts Bandon, Sand Valley,
  // Traverse City and Jackson Hole from the system. Set to ['L','M','S'] for a
  // major-airport-only search.
  acceptableAirportTiers: ['L', 'M', 'S', 'N'],
  // Playability
  excludeAccessTypes: ['private'], // a trip planner cannot book a private club
};

/**
 * Section 1. Applies the quality floor against the FULL declared universe,
 * not just the enumerated rows, so the cut means what it says.
 */
export function applyQualityFloor(courses, universeSize, percentile) {
  const cutoffRank = Math.round(universeSize * percentile);
  return {
    cutoffRank,
    surviving: courses.filter((c) => c.rank <= cutoffRank),
    excluded: courses.filter((c) => c.rank > cutoffRank).length,
  };
}

/** Section 2a. Nearest acceptable commercial airport within the drive radius. */
export function airportAccess(destination, airports, config) {
  const candidates = [];
  for (const ap of airports) {
    if (!config.acceptableAirportTiers.includes(ap.tier)) continue;
    if (!roadConnected(destination, ap)) continue;
    const minutes = estimateDriveMinutes(destination, ap);
    if (minutes <= config.maxDriveMinutes) {
      candidates.push({ ...ap, driveMinutes: Math.round(minutes) });
    }
  }
  candidates.sort((a, b) => a.driveMinutes - b.driveMinutes);
  return { pass: candidates.length > 0, airports: candidates };
}

/** Section 2b. Minimum count of quality accommodations within the same radius. */
export function lodgingAccess(destination, config, lodgingCounts) {
  const counts = lodgingCounts || destination.lodgingSeed;
  const quality = counts?.quality4Plus ?? 0;
  const anchorRooms = counts?.anchorResortRooms ?? 0;
  const byCount = quality >= config.minLodgingQuality4Plus;
  const byCapacity = anchorRooms >= config.minAnchorResortRooms;
  return {
    pass: byCount || byCapacity,
    basis: byCount ? 'property_count' : byCapacity ? 'resort_capacity' : 'none',
    quality4Plus: quality,
    anchorResortRooms: anchorRooms,
    total: counts?.total ?? 0,
  };
}

/** Section 3. Amenities are tags and soft filters, never hard cuts. */
export const AMENITY_KEYS = ['sightseeing', 'nightlife', 'sports', 'dining'];

export function amenityTags(destination, amenityData) {
  const src = amenityData || destination.amenitySeed || {};
  const tags = {};
  for (const k of AMENITY_KEYS) tags[k] = src[k] ?? 0;
  return tags;
}

/** Soft filter: a destination matches if every requested amenity clears minLevel. */
export function matchesAmenities(tags, requested, minLevel = 2) {
  if (!requested || requested.length === 0) return true;
  return requested.every((k) => (tags[k] ?? 0) >= minLevel);
}

/** Booking channel filter. A course the group cannot actually reserve is
 *  noise, so this narrows the course list inside each destination rather than
 *  just hiding destinations. */
export const BOOKING_CHANNELS = ['online', 'resort', 'phone'];

export function matchesBooking(course, allowed) {
  if (!allowed || allowed.length === 0) return true;
  return allowed.includes(course.booking);
}

/** Where the group sleeps.
 *  'onsite'  - the destination has lodging at the golf resort itself
 *  'nearby'  - hotels or a real short-term rental market within the radius
 *  'any'     - no preference
 */
export function matchesLodgingStyle(destination, style, config = DEFAULT_CONFIG) {
  if (!style || style === 'any') return true;
  if (style === 'onsite') return destination.stayAndPlay?.onSite === true;
  if (style === 'nearby') {
    const hotels = destination.lodging?.quality4Plus ?? destination.lodgingSeed?.quality4Plus ?? 0;
    const rentals = destination.rentalMarket ?? 0;
    return hotels >= config.minLodgingQuality4Plus || rentals >= 2;
  }
  return true;
}

/** Section 4 support: is the destination in season for any day of the range? */
export function inSeason(destination, startISO, endISO) {
  if (!startISO || !endISO) return true;
  const months = new Set(destination.seasonMonths);
  const start = new Date(startISO + 'T00:00:00Z');
  const end = new Date(endISO + 'T00:00:00Z');
  if (Number.isNaN(+start) || Number.isNaN(+end) || end < start) return true;
  const cur = new Date(start);
  while (cur <= end) {
    if (months.has(cur.getUTCMonth() + 1)) return true;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return false;
}
