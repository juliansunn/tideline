# Tideline

[![CI](https://github.com/juliansunn/tideline/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/juliansunn/tideline/actions/workflows/ci.yml)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

A simulated United States you can explore in 3D, change, and fly through. Real
terrain and aerial imagery stream in around you, and the sun, moon, weather,
tides and waves follow the real forecast for wherever you are. Change the world
(tide, storm surge, sea level, waves, weather, time of day) and watch it
respond, take off in a small plane or on a unicorn, or build your own game in it.

**[Try it live](https://tideline-liard.vercel.app)**

| | |
| --- | --- |
| ![Flying a small plane along the cliffs at Santa Cruz](docs/bench/foundation/return.jpg) | ![Flying low over the buildings and trees of downtown Santa Cruz](docs/bench/foundation/downtown.jpg) |

## Quick start

Needs Node 22.18 or later. No API keys needed.

```
git clone https://github.com/juliansunn/tideline.git
cd tideline
npm install
npm run dev                       # http://localhost:3000
```

`/` opens the world where you last were (Santa Cruz the first time).
`/explore/<lat>,<lon>` opens it anywhere in the US, coast or inland. Other
countries open too, with coarser imagery.

## Build on it

The world doesn't depend on the games, so you can use it as a setting for your own.

- **A new game:** copy the example in `src/games/example/` and add one line to
  `src/games/index.ts`. [docs/build-a-game.md](docs/build-a-game.md) walks through it.
  [docs/games.md](docs/games.md) has what we learned making ours, and ideas nobody
  has built yet.
- **A new ride:** `src/sim/craft.ts` lists them and how each one flies. Their models
  are built from code in `scripts/build-player-craft.py` (Blender).
- **A new data source:** `src/data/` has one adapter per source. Check its licence
  first, then list it in [DATA_LICENSES.md](DATA_LICENSES.md).

Rides, layers and data sources don't have a plugin interface yet: adding one means
editing the app's own files.

## Contributing

Bug reports, ideas and pull requests are welcome from anyone. Fork the repo, make your
change on a branch and open a pull request to `main`. The checks have to pass, and
[@juliansunn](https://github.com/juliansunn) reviews and approves each one before it's
merged. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, checks and what to keep in mind.

Found a security problem? Please report it privately: see [SECURITY.md](SECURITY.md).

## Using it

- **Move:** drag to travel; right-drag, Shift-drag or Ctrl-drag to turn and tilt;
  scroll or pinch to zoom, from street level up to the whole continent. **W A S D**
  move (**Shift** faster), **Q E** turn, **R F** tilt, **+ −** zoom.
- **Search** for a town, beach, harbor or `lat,lon` and the camera flies there.
- **Tap the ground** for its elevation and, near the sea, when the tide or
  waves will reach it in the next 24 hours.
- **Time:** drag along the time bar, or press **Space** to play and pause.
  **Back to now** returns to live. The sun and moon move for that place and date.
- **World settings** has the rest:
  - **Sea and weather:** set the tide, a storm surge, sea level rise, the waves, or
    the cloud, rain, wind and visibility yourself, or pick a preset.
  - **Layers:** place names, clouds, buildings and trees, road traffic (with ferries
    and boats; typical for the hour, not live) and live planes.
- **Away pauses:** with the tab in the background, or no input for 10 minutes
  (3 while flying), the world pauses and stops loading or polling anything.
  A 30 s warning comes first; any key or click carries on. Leaving the tab
  mid-flight holds the plane until you say go.

### Fly

**✈ Fly** takes off from where you are. Pick from ten rides, from a floatplane to a
dragon.

| Key | Does |
| --- | --- |
| **S / W** | Nose up / down |
| **A / D** | Turn; let go to fly straight and level |
| **Q / E** | Rudder |
| **R / F** | Faster / slower (on the unicorn, **F** toots a rainbow) |
| **1–0** | Set the speed |
| **Space** | Boost |
| **T** | Hold course |
| **H** | Stop and hover, on rides that can |
| **C** | Rider's view |
| **Esc** | Stop flying |

### Play

**★ Play** opens the games. In Sky Rush and Kraken! you pick an animal to be, how
hard (Little steers itself and can't crash; Flyer; Ace) and a ride.

- **Sky Rush:** fly through rings before the clock runs out. Skim roofs, trees
  and waves to fill your boost, and race the ghost of the best run.
- **Kraken!:** a giant monster comes up out of the sea. Shoot what's gold (the
  balls on its arms, then the jewel on its head), dodge what's red.
- **Star Trail:** for the littlest (about 4 and up). Touch where you want to go
  and catch ten stars. No reading, no crashing, no way to lose. To stop, tap
  the ride's picture, then "Grown-ups: stop playing".

**Space** boosts or fires, **Enter** goes again, **Esc** leaves.

### Reading the coast

| On the map | Meaning |
| --- | --- |
| Blue water | Sea at the selected tide, connected to the ocean |
| White foam | Wave runup: where swash reaches above the still-water line |
| Slate | Ground below the water level that the sea can't reach (ponds, lots behind berms) |

## How it works

```
NOAA CO-OPS ─ tide predictions (MLLW) ─┐
NDBC/CDIP buoys ─ wave height, period ─┴─► Next.js API routes ─┐
                                                                ├─► browser (Three.js)
NOAA NCEI DEM ─ land + seafloor ──────┬─► /api/scene/terrain  ─┘   flood fill + render
USGS NAIP ─ aerial imagery ───────────┘   /api/scene/imagery
```

Many sources are fetched straight from the browser; the routes cover the ones that
don't allow that, and serve scripts and self-hosters.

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
  credits/               where the data comes from
  api/                   proxies and caches for the data sources (scene, conditions,
                         tides, waves, ndbc, weather, traffic, geocode, ...)
src/
  components/Viewer.tsx  the UI around the world
  components/PlayMenu.tsx, GamePlay.tsx, StarTrailPlay.tsx   the games' screens
  games/                 the interface for games (api.ts), the list, and an example
  sim/engine.ts          state, clocks, frame loop
  sim/scene.ts           drawing (Three.js), with shaders.ts
  sim/                   also waves, flooding, sky, terrain, buildings, traffic,
                         boats/, games/ and the aircraft
  data/                  one adapter per data source; catalogs
  lib/                   tide prediction, search, formatting, diagnostics
public/                  models and baked data
scripts/                 data and model builds, checks and benchmarks
docs/                    guides, design notes and benchmarks; history/ has old plans
```

`npm test`, `npm run typecheck` and `npm run build` are what CI runs.
`npm run check` loads the world at a few places in real Chrome on the GPU and
fails on page errors, blank screens or under 30 fps.

## Limits

- Not for navigation or safety decisions.
- Storm surge is a what-if you set, not a forecast. River flow and sand movement
  aren't modelled.
- Tides are blended from the nearest stations as you travel, but the
  NAVD88-to-MLLW offset is set once, when a place first loads. Travelling far
  along a coast (or in from inland) keeps the starting offset.
- Refraction is solved only inside the detailed window; the shelter factor stands in for
  the bay outside it. First-arrival fast marching approximates diffraction.

## Hosting your own

It's a standard Next.js app; on Vercel, `vercel deploy`. First:

- Read [DATA_LICENSES.md](DATA_LICENSES.md): some sources are **non-commercial only**.
- Change `USER_AGENT` in `src/data/net.ts` to name your site.
- Keep the credit line on screen.

### Live planes and their limit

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

## Data

Tideline exists because of open data: OpenStreetMap, NOAA, USGS, USDA, NASA, the
National Weather Service, Open-Meteo, EOX, Overture Maps, adsb.lol and others.
[DATA_LICENSES.md](DATA_LICENSES.md) lists every source with its terms, and the app
shows them at `/credits`.

## Licence

The code is [MIT](LICENSE). The data is not covered by it: each source has its own
terms.
