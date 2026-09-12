// Offline providers backed by the committed dataset. These are the default
// build path and require no API keys.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, '..', '..', '..', '..', 'data');

const load = async (f) => JSON.parse(await readFile(join(DATA, f), 'utf8'));

export const staticRankings = {
  name: 'static:curated-composite',
  async getCourses() {
    const doc = await load('courses.json');
    return { courses: doc.courses, universeSize: doc.universeSize };
  },
};

export const staticAirports = {
  name: 'static:us-commercial',
  async getAirports() {
    return (await load('airports.json')).airports;
  },
};

export const staticDestinations = {
  name: 'static:curated-clusters',
  async getDestinations() {
    return (await load('destinations.json')).destinations;
  },
};

/** Returns null so the pipeline uses the destination's curated seed. */
export const seedLodging = {
  name: 'static:seed',
  async getCounts() { return null; },
};

export const seedAmenities = {
  name: 'static:seed',
  async getAmenities() { return null; },
};
