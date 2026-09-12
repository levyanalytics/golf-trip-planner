# Golf Trip Planner

Turns a ranked course universe into a short list of destinations a specific
group can actually book, then prices each one against what each golfer can pay.

```
900 ranked courses
  └─ §1 quality floor (top 40%)        → 360 courses
      └─ bookable access filter         → 216 courses
          └─ §2 airport + lodging       → 80 destinations
              └─ §3 amenity tags        → soft filters
                  └─ §4 search          → per-group results
```

## Quick start

```bash
node scripts/build-index.mjs   # writes dist/index.json
node scripts/bundle-web.mjs    # writes dist/artifact.html + packages/web/src/index.html
npm test                       # 24 tests, no dependencies
npm run serve                  # http://localhost:8787
```

No `npm install` is required. The pipeline, server and tests are dependency-free
and run on Node 20+.

## Section 1 — the course dataset

`data/courses.json` holds 622 enumerated US courses, each with a composite
quality score (0–100) and a rank. `universeSize` is 900: the quality floor is a
percentile cut against that full declared population, so `qualityFloorPercentile:
0.40` keeps ranks 1–360. Courses below the enumerated set are excluded by rank
and carry no records — they can never be surfaced.

**On the ranking itself.** This is a curated composite, not a copy of any
publisher's ranked list. That is deliberate: reproducing Golf Digest's or
Golfweek's ranking wholesale would be republishing their editorial product, and
the one machine-extractable copy tested during the build came back with
duplicate and foreign entries. The scores are grounded in architectural and
playability consensus, and `RankingProvider` exists so a licensed feed can
replace them without touching the pipeline.

Access type is carried per course. `excludeAccessTypes: ['private']` is on by
default — a trip planner that surfaces Augusta National is not useful.

## Section 2 — viability filters

Both are hard cuts. A destination failing either is removed regardless of rank.

**Airport access.** Nearest commercial airport within `maxDriveMinutes` (90).
`acceptableAirportTiers` defaults to `['L','M','S','N']`. Including nonhub
primary airports is load-bearing: restrict to hubs only and Bandon, Sand Valley,
Traverse City and Jackson Hole all drop out, because destination golf is by
nature a long way from a hub. Set `['L','M','S']` for a major-airport search.

Drive time is modeled, not routed: great-circle distance × 1.22 circuity, with a
distance-banded average speed. Island destinations carry an `island` tag and are
never matched to a mainland airport across water.

**Lodging.** Passes on *either* `minLodgingQuality4Plus` distinct quality
properties (6) *or* `minAnchorResortRooms` rooms at the anchoring resort (120).
The second test exists because property count is the wrong metric for
single-resort destinations — Streamsong has one resort and 228 rooms, and a
pure count filter cut it, Sand Valley, French Lick and the Greenbrier.

## Booking channel and lodging style

Two filters that decide whether a trip is actually reservable.

**Booking channel** is carried per course: `online` (public tee times on a
website), `resort` (sold through the resort, normally tied to a stay), `phone`
(call the club), `private` (not bookable). Filtering narrows the course list
*inside* each destination and drops destinations left with nothing — and the
surviving list drives the cost, so green fees reflect rounds the group can
actually book.

The split is worth knowing before you filter: of the courses above the floor,
roughly twice as many are resort-booked as online-bookable. Restricting to
online-only takes the board from 80 destinations to 34. That is not a data gap;
it is what destination golf is. Channels are curated from how each property
sells golf, asserted only where the route is known, and replaceable per course
by a live tee-time provider.

**Lodging style** is carried per destination. `onsite` keeps only destinations
with rooms at the golf resort itself (`stayAndPlay`, with the property named and
its room count). `nearby` accepts either enough quality hotels or a real
short-term rental market (`rentalMarket`, 0–3 — the live amenity provider
measures `tourism=apartment`/`guest_house` instead of the curated seed).

## Section 3 — amenity layer

Sightseeing, nightlife, live sports and dining, each scored 0–3 per destination.
These are tags and soft filters; they re-rank and narrow, and never delete a
destination from the index.

## Section 4 — the interface

`packages/web/src/` — group size; a separate budget input per golfer; airline
and hotel program plus status; amenity checkboxes; date range.

Two decisions worth knowing:

- **Budget binds on the minimum, not the average.** The trip only happens if
  everyone can pay for it, so the ceiling is the lowest contribution. The UI
  states this, because an average-based number quietly excludes someone.
- **Loyalty does not discount fares.** Elite status does not lower a published
  fare, so modeling it as a percentage off would be fiction. It is applied where
  it actually pays: waived bag fees, and a per-night resort-fee and breakfast
  credit. With a live flight provider, `rankOffersByLoyalty()` re-ranks real
  offers toward the group's carriers and shows the premium for staying in
  programme.

Dates drive both pricing and the in-season check, which tests every day in the
range, so a trip straddling the season opening still counts as in season.

## Section 5 — pluggable back end

The pipeline depends only on the contracts in
`packages/server/src/providers/interfaces.js`. Selection is env-driven; no code
change is needed to go from offline to live.

| Provider | Default | Live implementation | Enable with |
|---|---|---|---|
| rankings | curated composite | your licensed feed | implement `getCourses()` |
| airports | bundled dataset (206 US) | any airport feed | implement `getAirports()` |
| lodging | curated seed | OpenStreetMap / Overpass | `USE_LIVE_LODGING=true` |
| amenities | curated seed | OpenStreetMap / Overpass | `USE_LIVE_AMENITIES=true` |
| drive time | banded distance model | Google Distance Matrix | `GOOGLE_MAPS_API_KEY` |
| flights | modeled estimate | Amadeus Flight Offers | `AMADEUS_CLIENT_ID` / `SECRET` |

```bash
USE_LIVE_LODGING=true USE_LIVE_AMENITIES=true node scripts/build-index.mjs
```

Lodging and amenity providers return `null` when they have no live data, and the
pipeline falls back to the curated seed on the destination record. That is the
only fallback path — nothing else silently substitutes data.

## What is modeled vs. measured

Measured: course scores and ranks, destination and airport coordinates, airport
service tier, season months, the filter arithmetic.

Modeled: drive times, lodging and amenity counts (until a live provider runs),
green fees, nightly rates, airfare, ground and food. Every figure the UI shows
as a cost is an estimate and is labeled as one. Wire the providers above to
replace them with quotes.

## API

```
GET  /api/health    provider registry, destination count, build time
GET  /api/index     the full built index
GET  /api/airports  origin airport list
POST /api/search    { groupSize, budgets[], amenities[], startDate, endDate,
                      originIata, loyalty }
POST /api/flights   live pricing; 503 with an explanation when unconfigured
```

## Deploying

The site is static; one serverless function handles flight pricing. That split
exists for a security reason: **the Amadeus key must never be in the page.**
Anything in the HTML is readable by anyone who opens it, and Amadeus bills per
call. `packages/server/src/flightHandler.js` runs server-side and reads the key
from the host's environment.

Configured for **Netlify** (`netlify.toml`) — its free plan permits commercial
projects, which matters on a business domain. Vercel wrappers are in `api/` with
`vercel.json` if you prefer it, but note Vercel's Hobby plan is non-commercial
use only.

Build command: `node scripts/build-index.mjs && node scripts/bundle-web.mjs`
Publish directory: `public`

Environment variables, set in the host dashboard and never in this repo:

| Variable | Purpose |
|---|---|
| `AMADEUS_CLIENT_ID` | Amadeus Self-Service key |
| `AMADEUS_CLIENT_SECRET` | Amadeus Self-Service secret |
| `AMADEUS_HOST` | omit for test; `https://api.amadeus.com` for live fares |
| `FLIGHT_CALLS_PER_MINUTE` | per-visitor fare lookups (default 12) |
| `FLIGHT_CALLS_PER_DAY` | ceiling on billable lookups (default 500) |

**Controlling spend.** Live fares are metered, so they are rationed on both
sides. The page debounces (typing in a budget field fetches nothing until you
stop), caches by route and dates, and prices only the top few results.
`packages/server/src/rateLimit.js` then enforces a per-visitor rate and a daily
ceiling server-side, where a visitor cannot bypass it — past the cap the page
silently falls back to modeled estimates. Note these counters are per serverless
instance and reset; the only hard backstop is a spend cap set in the provider's
own dashboard.

**Amadeus test vs production.** The free test environment returns *cached* sample
fares, not bookable prices. The UI labels them `sample` and says so. Real-time
pricing requires moving the app to Amadeus production. `/api/health` reports
which environment is live.

With no keys at all the page still works end to end on modeled estimates —
airfare is simply labeled `est.`

## Layout

```
data/          course, destination and airport datasets
packages/core/ geo math, filters, cost model, pipeline  (no deps)
packages/server/ HTTP API + providers                   (no deps)
packages/web/  single-file client
packages/server/src/flightHandler.js  host-agnostic flight pricing
netlify/functions/  Netlify wrappers  (/api/flights, /api/health)
api/           Vercel wrappers, same handler
scripts/       build-index, bundle-web
docs/          deployment runbook (source of the published guide)
dist/          built index and bundled app  -- regenerated, safe to delete
public/        what the host serves        -- regenerated, safe to delete
```
