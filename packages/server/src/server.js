// Zero-dependency HTTP API. Serves the built index, runs searches, and proxies
// live flight pricing when an Amadeus key is present.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';
import { search } from '../../core/src/pipeline.js';
import { buildRegistry, describeRegistry } from './providers/index.js';
import { rankOffersByLoyalty } from './providers/amadeus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const PORT = Number(process.env.PORT || 8787);

const index = JSON.parse(await readFile(join(ROOT, 'dist', 'index.json'), 'utf8'));
const airports = JSON.parse(await readFile(join(ROOT, 'data', 'airports.json'), 'utf8')).airports;
const airportsByIata = Object.fromEntries(airports.map((a) => [a.iata, a]));
const providers = buildRegistry();

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((resolve, reject) => {
  let b = '';
  req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
  req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
});

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/health') {
      return json(res, 200, {
        ok: true,
        providers: describeRegistry(providers),
        destinations: index.destinations.length,
        builtAt: index.generatedAt,
      });
    }

    if (url.pathname === '/api/index') return json(res, 200, index);

    if (url.pathname === '/api/airports') {
      return json(res, 200, airports.map(({ iata, name, city, state, tier }) => ({ iata, name, city, state, tier })));
    }

    if (url.pathname === '/api/search' && req.method === 'POST') {
      const q = await readBody(req);
      return json(res, 200, search(index, { ...q, airportsByIata }));
    }

    if (url.pathname === '/api/flights' && req.method === 'POST') {
      if (!providers.flights) {
        return json(res, 503, {
          error: 'no_flight_provider',
          detail: 'Set AMADEUS_CLIENT_ID and AMADEUS_CLIENT_SECRET to enable live pricing. Estimates in /api/search are modeled.',
        });
      }
      const q = await readBody(req);
      const offers = await providers.flights.price(q);
      return json(res, 200, { offers: rankOffersByLoyalty(offers, q.preferredCarriers || []) });
    }

    // static web app
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    p = normalize(p).replace(/^(\.\.[/\\])+/, '');
    const file = join(ROOT, 'packages', 'web', 'src', p);
    if (!file.startsWith(join(ROOT, 'packages', 'web', 'src'))) return json(res, 403, { error: 'forbidden' });
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    return res.end(body);
  } catch (err) {
    if (err.code === 'ENOENT') return json(res, 404, { error: 'not_found' });
    return json(res, 500, { error: 'server_error', detail: String(err.message || err) });
  }
}).listen(PORT, () => {
  console.log(`golf-trip-planner on http://localhost:${PORT}`);
  console.log('providers:', describeRegistry(providers));
});
