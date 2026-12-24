# Tideline

A simulated United States you can explore in 3D, change, and fly through. Real
terrain and aerial imagery stream in around you, and the sun, moon, weather,
tides and waves follow the real forecast for wherever you are. Change the world
(tide, storm surge, sea level, waves, weather, time of day) and watch it
respond, or take off in a small plane.

```
npm install
npm run dev                       # http://localhost:3000
```

Needs Node 22.18 or later. No API keys needed.

`/` opens the world where you last were (Santa Cruz the first time).
`/explore/<lat>,<lon>` opens it anywhere in the US: coast or inland.

## Using it

- **Move:** drag to travel, right-drag or Ctrl-drag to turn, scroll or pinch to
  zoom (from street level up to the whole continent). **W A S D** glide.
- **Search** for a town, beach, harbor or `lat,lon` and the camera flies there.
- **Fly:** **✈ Fly** takes off from where you are. **W/S** pitch, **A/D** roll,
  **Q/E** rudder, **Shift/Ctrl** or **1–0** throttle, **[ ]** engine power,
  **C** cockpit view, **Esc** to land back in explore.
- **Play:** **★ Play** opens the games (see `docs/games.md`). Pick an animal to
  be, how hard (Little steers itself and can't crash; Flyer; Ace) and a ride.
  - **Sky Rush:** fly through rings before the clock runs out. Skim roofs, trees
    and waves to fill your boost, and race the ghost of the best run.
  - **Kraken!:** a giant monster comes up out of the sea. Shoot what's
    gold (the balls on its arms, then the jewel on its head), dodge what's red.
  - **Star Trail:** for the littlest (about 4 and up). Touch where you want to go
    and catch ten stars. No reading, no crashing, no way to lose. To stop, tap
    the ride's picture, then "Grown-ups: stop playing".

  **Space** boosts or fires, **Enter** goes again, **Esc** leaves.
- **On the unicorn, F** toots a rainbow, in Fly and in the games (there's a 🌈
  button on touch screens). The number keys set its speed in Fly.
- **Layers:** place names, live satellite clouds,
  and 3D buildings and trees.
- **What if…** sets the tide, a storm surge, sea level rise, the waves, or the
  cloud, rain, wind and visibility yourself (or pick a preset).
- **Time:** drag along the time bar or use the arrow keys; **Play** runs it
  forward and **Now** goes back to live. The sun and moon move for that place
  and date.
- **New terrain engine (preview):** add `?terrain=quad` to the URL, or tick it
  under World settings → View. One quadtree of tiles from the continent to
  street level, sharpening smoothly as you approach
  (see `docs/quadtree-terrain.md`).
- **Away pauses:** with the tab in the background, or no input for 10 minutes
  (3 while flying), the world pauses and stops loading or polling anything.
  A 30 s warning comes first; any key or click carries on. Leaving the tab
  mid-flight holds the plane until you say go.
- **Tap the ground** for its elevation and, near the sea, when the tide or
  waves will reach it in the next 24 hours.
- Near a coast the panel shows the tide, waves and runup, and the map key:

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
NOAA NCEI DEM ─ land + seafloor ──────┬─► /api/scene/terrain  ─┘   flood fill + render
USGS NAIP ─ aerial imagery ───────────┘   /api/scene/imagery
```

**One datum.** Every height is metres above MLLW at the nearest tide station.
NOAA's elevation is published in NAVD88. The first frame assumes NAVD88 sits at
mean sea level; the station's datum sheet (via `/api/scene`) then corrects the
offset in place. Inland, with no station, the sea simply sits at mean level.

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

**Tides anywhere.** Tides are predicted in the browser from NOAA harmonic
constants (`public/catalog/tides.json`) and blended across the nearest stations
by distance, so the water level drifts smoothly as you travel. No API call.

## Layout

```
app/
  page.tsx               redirects to the world at your last spot
  explore/[coords]/      the world (old /3d, /s, /at and /map links redirect here)
  api/scene/*            elevation and imagery tiles; tide station datums for a point
  api/conditions         wave and weather forecast, buoy, NWS alerts
  api/tides, waves       NOAA predictions (?station=) and latest buoy reading (?buoys=)
  api/closeup, canopy    close-up NAIP imagery, NLCD tree canopy
  api/coast/*            coast-wide surf forecast and alerts (data for a future surf layer)
  api/geocode            Nominatim fallback for search
src/
  components/Viewer.tsx  the UI around the world
  sim/                   engine.ts (state, clocks, frame loop), scene.ts (Three.js),
                         world.ts (tile window), farField.ts (horizon rings),
                         waves.ts + waveWorker.ts + gpu/ (refraction), flood.ts,
                         aircraft.ts, detail.ts (buildings, trees), labels.ts, sky.ts
  data/                  NOAA CO-OPS, NDBC, Open-Meteo, NWS adapters; catalogs
  lib/                   tide prediction from harmonics, search, formatting
scripts/
  build-catalog.ts       refreshes public/catalog (npm run catalog)
  build-coast.ts         coast samples and tide harmonics (npm run coast)
  check.mjs              real-GPU smoke, fps and screenshot checks (npm run check)
  lod-bench.mjs          streaming and pop benchmark (docs/bench)
docs/                    design notes and the architecture review
```

Tests: `npm test` and `npm run typecheck`. `npm run check` loads the world at a
few places (coast and inland) in real Chrome on the GPU and fails on page
errors, blank screens or under 30 fps.

## Limits

- Tides are blended from the nearest stations as you travel, but the
  NAVD88-to-MLLW offset is set once, when a place first loads. Travelling far
  along a coast (or in from inland) keeps the starting offset.
- Refraction is solved only inside the detailed window; the shelter factor stands in for
  the bay outside it. First-arrival fast marching approximates diffraction.
- No storm surge, river flow or sand movement. Not for navigation or safety
  decisions.

## Live planes and their limit

[adsb.lol](https://www.adsb.lol/docs/open-data/api/) allows 500 requests a day per
IP address. Tideline asks about every 30 seconds, sooner when you travel, so one
person gets around four hours. At the limit the planes rest until it resets.
Running it locally counts against your own address, not anyone else's.

A public site's visitors share its server's addresses, so get a
[free key](https://www.adsb.lol/mmb) (1,000 a day through the request form; more if
you feed them data) and set it on the server, or in `.env.local`:

```
ADSB_LOL_KEY=your-key
```

It is optional, and never sent to the browser.

## Deploy

A standard Next.js app on Vercel: `vercel deploy`. `/api/tides`
and `/api/waves` are functions whose responses the CDN caches (3 h for tides, 15 min for waves).

## Data

- Tide predictions: NOAA CO-OPS, public domain.
- Elevation: NOAA NCEI Continuously Updated DEM (CUDEM) 1/9 arc-second, public domain; AWS Terrain Tiles (Terrarium) for the far field and inland.
- Imagery: USDA NAIP and the USGS imagery basemap via The National Map, public domain.
- Road traffic uses simulated demand and signal timing. With cars enabled, the browser requests nearby traffic lights and signs from OpenStreetMap (ODbL) via Overpass, one tile at a time. Results are cached for 30 days where available. While offline or waiting, cars use estimated junction rules. Give-way signs are treated as stops.
- Buildings and trees: OpenStreetMap via OpenFreeMap (ODbL), Overture Maps, NLCD tree canopy (USFS, public domain).
- Waves: NOAA NDBC and Scripps CDIP buoys; forecasts from Open-Meteo (CC BY 4.0).
- Weather: Open-Meteo forecast API (CC BY 4.0).
- Coastline: Natural Earth 10m (public domain).
- Moon surface: NASA Lunar Reconnaissance Orbiter, LROC WAC global mosaic (credit: NASA/GSFC/Arizona State University).
- Tide harmonic constants: NOAA CO-OPS (public domain), packaged by @neaps/tide-database (MIT).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

The code is [MIT](LICENSE). The map, weather and schedule data is not: each source
has its own terms, and some are **non-commercial only**. Read
[DATA_LICENSES.md](DATA_LICENSES.md) before you host your own copy.
