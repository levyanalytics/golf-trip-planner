// Routed drive times. Falls back to the model in core/geo.js when unconfigured.
import { estimateDriveMinutes } from '../../../core/src/geo.js';
import { ProviderError } from './interfaces.js';

export const modelDriveTime = {
  name: 'model:haversine-banded',
  async minutes(from, to) { return estimateDriveMinutes(from, to); },
};

/** Google Distance Matrix. Requires GOOGLE_MAPS_API_KEY. */
export function createGoogleDriveTime({ cache } = {}) {
  return {
    name: 'google:distance-matrix',
    async minutes(from, to) {
      const key = process.env.GOOGLE_MAPS_API_KEY;
      if (!key) throw new ProviderError('google', 'missing GOOGLE_MAPS_API_KEY');
      const ck = `dt:${from.lat},${from.lon}->${to.lat},${to.lon}`;
      if (cache?.has(ck)) return cache.get(ck);
      const url = new URL('https://maps.googleapis.com/maps/api/distancematrix/json');
      url.searchParams.set('origins', `${from.lat},${from.lon}`);
      url.searchParams.set('destinations', `${to.lat},${to.lon}`);
      url.searchParams.set('mode', 'driving');
      url.searchParams.set('key', key);
      const res = await fetch(url);
      if (!res.ok) throw new ProviderError('google', `HTTP ${res.status}`);
      const json = await res.json();
      const el = json.rows?.[0]?.elements?.[0];
      if (!el || el.status !== 'OK') return Infinity; // no drivable route
      const mins = el.duration.value / 60;
      cache?.set(ck, mins);
      return mins;
    },
  };
}
