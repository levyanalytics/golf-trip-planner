/**
 * Provider contracts. The pipeline depends ONLY on these shapes.
 *
 *   RankingProvider    getCourses()   -> { courses: Course[], universeSize: number }
 *   AirportProvider    getAirports()  -> Airport[]
 *   DestinationProvider getDestinations() -> Destination[]
 *   LodgingProvider    getCounts(destination, config) -> { quality4Plus, total } | null
 *   AmenityProvider    getAmenities(destination, config) -> Record<key, 0..3> | null
 *   FlightProvider     price({ origin, destination, depart, return, passengers }) -> Offer[]
 *   DriveTimeProvider  minutes(from, to) -> number
 *
 * Returning null from Lodging/Amenity means "no live data" and the pipeline
 * falls back to the curated seed on the destination record. That is the only
 * fallback path; nothing else silently substitutes data.
 */

export class ProviderError extends Error {
  constructor(provider, message, cause) {
    super(`[${provider}] ${message}`);
    this.provider = provider;
    this.cause = cause;
  }
}

/** Fail fast if a registry is missing a required provider. */
export function assertProviders(p) {
  for (const key of ['rankings', 'airports', 'destinations', 'lodging', 'amenities']) {
    if (!p[key] || typeof p[key] !== 'object') {
      throw new ProviderError('registry', `missing required provider: ${key}`);
    }
  }
  return p;
}
