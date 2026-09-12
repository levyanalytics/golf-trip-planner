// Geographic helpers. No dependencies.

const EARTH_RADIUS_MI = 3958.7613;
const toRad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in statute miles. */
export function haversineMiles(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Drive-time estimate from straight-line distance.
 *
 * This is a MODEL, not a routed time. It applies a circuity factor (road miles
 * per great-circle mile) and a distance-dependent average speed: short hops sit
 * in slower arterial traffic, longer hauls average out to highway speed.
 *
 * A real routing provider (Google/Mapbox Distance Matrix) implements the same
 * signature and replaces this — see providers/driveTime.js.
 */
export const DRIVE_MODEL = {
  circuity: 1.22,
  // [maxMiles, avgSpeedMph]
  speedBands: [
    [10, 28],
    [25, 38],
    [60, 50],
    [Infinity, 58],
  ],
};

export function estimateDriveMinutes(from, to, model = DRIVE_MODEL) {
  const straight = haversineMiles(from, to);
  const roadMiles = straight * model.circuity;
  const band = model.speedBands.find(([max]) => roadMiles <= max);
  const speed = band ? band[1] : 55;
  return (roadMiles / speed) * 60;
}

/**
 * Two points are road-connected only if they are on the same landmass.
 * Islands carry an `island` tag; an untagged point is mainland.
 * Bridged islands (Hilton Head, Kiawah, Galveston) are deliberately untagged.
 */
export function roadConnected(a, b) {
  const ia = a.island || null;
  const ib = b.island || null;
  return ia === ib;
}
