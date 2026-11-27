# Tideline

Watch the tide move across a real coastline. Tideline puts NOAA tide predictions
and live wave-buoy readings on seamless land and seafloor elevation, then shows
where the water is, where waves wash up, and which reefs and tidepools are
exposed, for any moment over the next four days.

The home page is a coast impact map: the whole US coast coloured by forecast
surf height for the next week, the best daylight low tides for tidepooling, and
active NWS coastal flood and surf alerts. Any US coast point gets tides, swell,
wind, weather and NWS alerts for the next 7 days (`/` map and search, `/at/<lat>,<lon>` spot pages), and a 3D coastline
built on demand (`/3d/<lat>,<lon>`) from NOAA elevation and USGS imagery.
Santa Cruz has a pre-baked, higher-resolution scene (`/s/santa-cruz`).

```
npm install
npm run dev                       # http://localhost:3000
```

The baked Santa Cruz terrain and imagery are checked in under `public/regions/`,
so the app runs without Python. To re-bake a region (or bake a new one):

```
pip install -r requirements.txt   # numpy and Pillow
python -m tideline.build          # downloads ~7 MB once into data/, writes public/regions/santa-cruz/
python -m tideline.build --demo   # synthetic coast, offline
```

## Using it

- **Map views** (home page): **Surf** colours each ~4 km of coast by forecast
  surf height (drag the time bar through the week), **Tide pools** shows the
  lowest water in daylight per day at ~560 stations, **Storm** paints active NWS
  coastal alerts onto the shore. Click the coast for details, a spot page or 3D.

- **Drag** to orbit, **right-drag** or **Shift-drag** to pan, **scroll** or **pinch** to zoom.
- **Drag along the tide curve** (or use the arrow keys) to move through time.
  **Play** runs the tide forward, and **Now** goes back to live.
- **Click a spot** to get its elevation and when the tide or waves will reach it
  in the next 24 hours.
- **What if…** lets you set the tide, add a storm surge, set the wave height,
  period and direction, or the cloud, rain, wind and visibility yourself (or pick
  a preset) and watch the coast respond.
- **Time of day is real.** Scrub or play the timeline and the sun and moon move
  for that place and date: sunrise, golden hour, night with stars and city lights.
  The moon shows its real phase and face (NASA LRO imagery, lit from the sun's
  actual direction, with earthshine), drawn ~3.5× true size.
  The weather follows the forecast hour by hour.
- **Surf peaks** (on by default in 3D): dots along the waterline coloured by
  breaking height, break lines over offshore reefs, and labels on the spots
  where refraction focuses the swell (`src/sim/focus.ts`).
- **Explore along the coast** (`/explore/<lat>,<lon>`, or the button in any 3D
  view): travel with **W A S D** or right-drag; the world streams in fixed 6×4 km
  tiles around you (`src/sim/world.ts`), a coarse sketch first, detail after,
  with the next ring of tiles prefetched.
- **View & layers** turns layers on and off and sets the vertical and wave
  exaggeration and wave motion speed (real time or slow motion).

Map key:

| Colour | Meaning |
| --- | --- |
| Blue water | Sea at the selected tide, connected to the ocean |
| White foam | Wave runup: where swash reaches above the still-water line |
| Amber hatching | Intertidal zone that is dry now but covered at an average high tide |
| Slate | Ground below the water level that the sea can't reach (ponds, lots behind berms) |

## How it works

```
NOAA CO-OPS ─ tide predictions (MLLW) ─┐
NDBC/CDIP buoys ─ wave height, period ─┴─► Next.js API routes ─┐
                                                                ├─► browser (Three.js)
NOAA NCEI CUDEM ─ land + seafloor ─────┬─► python -m          ─┘   flood fill + render
USGS NAIP ─ aerial imagery ────────────┘   tideline.build
                                           (public/regions/)
```

**One datum.** Every height is metres above MLLW at the region's tide station.
CUDEM is published in NAVD88. The region config stores how far NAVD88 sits from
MLLW (from the station's NOAA datum sheet), and the server shifts the grid once.

**Connected flooding.** A flat water plane floods every low spot. Tideline
instead spreads water outward from the open sea, cell by cell, through ground
below the tide level. A pond behind a berm stays dry until the berm is overtopped.

**Wave runup.** The Stockdon et al. (2006) formula gives R2%, the height reached
by the top 2% of waves. It uses the offshore wave height (times a bay shelter
factor), the wave period and the foreshore slope. The swash zone spreads from
the waterline up to tide + R2%, at most 90 m inland, and animates at the wave
period.

**Living waves.** Each swell partition from the Open-Meteo forecast (swell,
secondary swell, wind sea; scaled to match the live buoy) is baked into a
refraction field in a Web Worker: fast marching solves |∇φ| = k(depth) from the
edges the swell enters, so crests bend over the seafloor and wrap around points;
ray-tube spreading along the solved directions gives the refraction coefficient.
The shader applies shoaling and depth-limited breaking (H > 0.78·d, real heights)
live against the tide, draws two Gerstner components per partition so waves come
in sets, and puts whitewater where waves break. Only the drawn amplitude is
exaggerated. See `src/sim/waves.ts`.

**Coast impact map.** `npm run coast` samples the Natural Earth coastline
every 4 km and measures open-water fetch in 16 directions from each sample
(`public/catalog/coast.json`). `/api/coast/surf` looks up the Open-Meteo wave
model at ~360 offshore points, weights each swell partition by how exposed the
shore is to its direction (fetch, with a little wrap into sheltered spots), and
turns it into a breaking height with Komar & Gaughan (1972). The tidepool view
predicts tides in the browser from NOAA harmonic constants
(`public/catalog/tides.json`, via `@neaps/tide-database`), so it makes no API
calls; it matches NOAA's own high/low predictions to a median of 2 minutes and
0.03 ft.

**Tides between turns.** Santa Cruz is a NOAA subordinate station that only
publishes highs and lows, so the curve between them uses the standard
half-cosine interpolation. Harmonic stations use NOAA's 6-minute curve directly.

## Layout

```
app/                 Next.js App Router
  page.tsx           national map + search
  at/[coords]/       conditions for any point
  s/[slug]/          3D coastline view
  api/conditions     tide, water level, waves, buoy, weather, alerts (CDN-cached per 5 km)
  api/geocode        Nominatim fallback for search
  api/tides, waves   NOAA predictions (?station=) and latest buoy reading (?buoys=)
  api/scene          on-demand scene manifest, terrain (float32) and imagery tiles
  api/coast/surf     coast-wide surf forecast, packed binary (CDN-cached 3 h)
  api/coast/alerts   NWS coastal alerts mapped onto coast samples
  3d/[coords]/       3D view for any tidal US coast point
src/
  sim/               scene.ts (Three.js), shaders.ts, orbit.ts, flood.ts,
                     physics.ts, chart.ts, engine.ts (state + frame loop),
                     waves.ts + waveWorker.ts (dispersion, refraction bake)
  data/              NOAA CO-OPS, NDBC, Open-Meteo, NWS adapters; catalogs; region registry
scripts/build-catalog.ts   refreshes public/catalog (npm run catalog)
scripts/build-coast.ts     coast samples + fetch, tide harmonics (npm run coast)
scripts/check.mjs          real-GPU smoke, fps and screenshot checks (npm run check)
  components/        Viewer.tsx
tideline/            Python baking pipeline
  regions.py         bounding box, station, datums, buoys per region
  terrain.py         CUDEM elevation and NAIP imagery download and cache
  build.py           writes public/regions/<id>/
public/regions/      baked region files
docs/DESIGN.md       the US-wide design
```

Tests: `npm test`, `npm run typecheck` and `python -m unittest discover -s tests`.
`npm run check` loads the map, a spot page and two 3D scenes in real Chrome on the
GPU and fails on page errors, blank screens, under 30 fps, or 3D views that drift
from the baselines in `tests/visual/` (`npm run check -- --update` to refresh).

## Adding a region

Add a `Region` to `tideline/regions.py`: a bounding box (keep it within about
10 km of the tide station), the station id, its datums from
`https://tidesandcurrents.noaa.gov/datums.html?id=<station>`, nearby buoys, a
typical beach slope, and a camera position. Then run
`python -m tideline.build --region <id>` and register its `region.json` in `src/data/regions.ts`.

## Limits

- One tide station drives the whole region. Tides change phase and range along
  a coast. Over larger areas, interpolate between gauges or use NOAA's
  STOFS water-level forecasts.
- Refraction is solved only inside the region; the shelter factor stands in for
  the bay outside it. First-arrival fast marching approximates diffraction.
- No storm surge, river flow or sand movement. Not for navigation or safety
  decisions.

## Deploy

A standard Next.js app on Vercel: `vercel deploy`. Region files are static; `/api/tides`
and `/api/waves` are functions whose responses the CDN caches (3 h for tides, 15 min for waves).

## Data

- Tide predictions: NOAA CO-OPS, public domain.
- Elevation: NOAA NCEI Continuously Updated DEM (CUDEM) 1/9 arc-second, public domain.
- Imagery: USDA NAIP via USGS The National Map, public domain.
- Waves: NOAA NDBC and Scripps CDIP buoys; forecasts from Open-Meteo (CC BY 4.0).
- Weather: Open-Meteo forecast API (CC BY 4.0).
- Coastline: Natural Earth 10m (public domain).
- Moon surface: NASA Lunar Reconnaissance Orbiter, LROC WAC global mosaic (credit: NASA/GSFC/Arizona State University).
- Tide harmonic constants: NOAA CO-OPS (public domain), packaged by @neaps/tide-database (MIT).
