#!/usr/bin/env node
// Builds the static destination index consumed by the UI.
import { writeFile, mkdir } from 'node:fs/promises';
import { buildIndex } from '../packages/core/src/pipeline.js';
import { buildRegistry, describeRegistry } from '../packages/server/src/providers/index.js';

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  })
);

const config = {};
if (args.driveMinutes) config.maxDriveMinutes = Number(args.driveMinutes);
if (args.minLodging) config.minLodgingQuality4Plus = Number(args.minLodging);
if (args.floor) config.qualityFloorPercentile = Number(args.floor);
if (args.includePrivate) config.excludeAccessTypes = [];

const providers = buildRegistry();
console.error('providers:', describeRegistry(providers));

const index = await buildIndex({ providers, config });

await mkdir('dist', { recursive: true });
await writeFile('dist/index.json', JSON.stringify(index, null, 1));

// Trimmed payloads for the browser bundle. Generated here so a clean checkout
// (or a CI build) produces everything scripts/bundle-web.mjs needs.
const webIndex = {
  generatedAt: index.generatedAt,
  config: index.config,
  floor: index.floor,
  rejected: index.rejected,
  destinations: index.destinations.map((d) => ({
    id: d.id, name: d.name, state: d.state, lat: d.lat, lon: d.lon,
    seasonMonths: d.seasonMonths,
    lodging: d.lodging,
    amenities: d.amenities,
    lodgingSeed: d.lodgingSeed,
    amenitySeed: d.amenitySeed,
    stayAndPlay: d.stayAndPlay,
    rentalMarket: d.rentalMarket,
    airports: d.airports.map((a) => ({
      iata: a.iata, city: a.city, tier: a.tier, driveMinutes: a.driveMinutes, lat: a.lat, lon: a.lon,
    })),
    topScore: d.topScore,
    courseCount: d.courseCount,
    courses: d.courses.map((c) => ({
      name: c.name, rank: c.rank, score: c.score, access: c.access,
      booking: c.booking, bookingNote: c.bookingNote,
    })),
  })),
};
await writeFile('dist/web-index.json', JSON.stringify(webIndex));

const allAirports = await providers.airports.getAirports();
await writeFile('dist/web-airports.json', JSON.stringify(
  allAirports.map(({ iata, city, state, tier, lat, lon, island }) => (
    island ? { iata, city, state, tier, lat, lon, island } : { iata, city, state, tier, lat, lon }
  ))
));

console.error(`
quality floor      universe ${index.floor.universeSize}, cutoff rank ${index.floor.cutoffRank}
                   ${index.floor.keptCourses} courses above floor, ${index.floor.excludedByRank} excluded by rank
                   ${index.floor.playableAfterAccessFilter} bookable after access filter
viability          ${index.destinations.length} destinations pass, ${index.rejected.length} rejected
`);
const byReason = {};
for (const r of index.rejected) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
console.error('rejection reasons:', byReason);
