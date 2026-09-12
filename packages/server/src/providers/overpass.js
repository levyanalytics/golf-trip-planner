// Live lodging + amenity counts from OpenStreetMap via Overpass.
// Free, no API key. Rate-limited: keep concurrency at 1 and cache results.
import { ProviderError } from './interfaces.js';

const ENDPOINT = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';

function radiusMeters(driveMinutes) {
  // Mirror the drive model: minutes -> road miles -> straight-line miles.
  const roadMiles = (driveMinutes / 60) * 52;
  return Math.round((roadMiles / 1.22) * 1609.34);
}

async function overpass(query) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(query),
  });
  if (!res.ok) throw new ProviderError('overpass', `HTTP ${res.status}`);
  return res.json();
}

export function createOverpassLodging({ cache } = {}) {
  return {
    name: 'overpass:lodging',
    async getCounts(dest, config) {
      const key = `lodging:${dest.id}:${config.maxDriveMinutes}`;
      if (cache?.has(key)) return cache.get(key);
      const r = radiusMeters(config.maxDriveMinutes);
      const q = `[out:json][timeout:60];
(
  node(around:${r},${dest.lat},${dest.lon})[tourism~"^(hotel|resort)$"];
  way(around:${r},${dest.lat},${dest.lon})[tourism~"^(hotel|resort)$"];
);
out tags;`;
      const json = await overpass(q);
      const els = json.elements || [];
      // "Quality" proxy: OSM stars >= 4, or tagged as a resort.
      const quality4Plus = els.filter((e) => {
        const t = e.tags || {};
        const stars = parseFloat(t.stars);
        return (Number.isFinite(stars) && stars >= 4) || t.tourism === 'resort';
      }).length;
      const out = { quality4Plus, total: els.length, source: 'overpass' };
      cache?.set(key, out);
      return out;
    },
  };
}

export function createOverpassAmenities({ cache } = {}) {
  const GROUPS = {
    sightseeing: '[tourism~"^(attraction|museum|viewpoint|theme_park|zoo|gallery)$"]',
    nightlife: '[amenity~"^(bar|pub|nightclub|casino)$"]',
    sports: '[leisure=stadium]',
    dining: '[amenity=restaurant]',
  };
  // Counts that earn each 0-3 level, per group.
  const BANDS = {
    sightseeing: [3, 12, 35],
    nightlife: [5, 25, 90],
    sports: [1, 2, 4],
    dining: [20, 90, 300],
  };
  const level = (n, bands) => (n >= bands[2] ? 3 : n >= bands[1] ? 2 : n >= bands[0] ? 1 : 0);

  return {
    name: 'overpass:amenities',
    async getAmenities(dest, config) {
      const key = `amen:${dest.id}:${config.maxDriveMinutes}`;
      if (cache?.has(key)) return cache.get(key);
      const r = radiusMeters(config.maxDriveMinutes);
      const out = {};
      for (const [group, selector] of Object.entries(GROUPS)) {
        const q = `[out:json][timeout:60];
(
  node(around:${r},${dest.lat},${dest.lon})${selector};
  way(around:${r},${dest.lat},${dest.lon})${selector};
);
out count;`;
        const json = await overpass(q);
        const n = Number(json.elements?.[0]?.tags?.total ?? 0);
        out[group] = level(n, BANDS[group]);
        await new Promise((r2) => setTimeout(r2, 1200)); // be polite
      }
      out.source = 'overpass';
      cache?.set(key, out);
      return out;
    },
  };
}
