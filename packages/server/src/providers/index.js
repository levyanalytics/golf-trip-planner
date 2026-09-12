// Provider registry. Selection is env-driven so the same build script runs
// offline, partially live, or fully live with no code change.
import { assertProviders } from './interfaces.js';
import { staticRankings, staticAirports, staticDestinations, seedLodging, seedAmenities } from './static.js';
import { createOverpassLodging, createOverpassAmenities } from './overpass.js';
import { createAmadeusFlights } from './amadeus.js';
import { modelDriveTime, createGoogleDriveTime } from './driveTime.js';

const memo = () => new Map();

export function buildRegistry(env = process.env) {
  const cache = memo();
  const live = (flag) => String(env[flag] || '').toLowerCase() === 'true';

  const registry = {
    rankings: staticRankings,
    airports: staticAirports,
    destinations: staticDestinations,
    lodging: live('USE_LIVE_LODGING') ? createOverpassLodging({ cache }) : seedLodging,
    amenities: live('USE_LIVE_AMENITIES') ? createOverpassAmenities({ cache }) : seedAmenities,
    driveTime: env.GOOGLE_MAPS_API_KEY ? createGoogleDriveTime({ cache }) : modelDriveTime,
    flights: env.AMADEUS_CLIENT_ID ? createAmadeusFlights({ cache }) : null,
  };
  return assertProviders(registry);
}

export function describeRegistry(r) {
  return Object.fromEntries(
    Object.entries(r).map(([k, v]) => [k, v?.name ?? 'none (modeled estimate)'])
  );
}
