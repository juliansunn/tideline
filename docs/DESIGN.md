# Tideline: design for a US-wide tide, wave and weather simulator

Status: draft for review, 2026-11-25
Supersedes the phase plan in [ROADMAP.md](ROADMAP.md) once approved.

## 1. Goal

Anyone can search for a place on the US coast and get:

1. **Accurate tide information.** The curve for the next 7 days, highs and lows, what the water is doing now, and how far observed water sits above or below the prediction (surge).
2. **The sea state.** Swell trains (height, period, direction), wind waves, wind, weather and NWS coastal alerts, now and over the forecast window.
3. **A 3D simulation of that stretch of coast.** Real terrain and seafloor, the tide filling and draining it, and swell bending around points, breaking on reefs and washing up beaches. Stylized and exaggerated so the motion is easy to read, but driven by real data.

The long-term goal is worldwide coverage. Nothing in this design locks us to the US except the data sources (section 4.6).

### Decisions taken (2026-11-25)

| Topic | Decision |
| --- | --- |
| Data | Free public sources only: NOAA, NWS, Open-Meteo. No API keys. |
| Stack | Next.js + TypeScript on Vercel, Three.js for the 3D scene, MapLibre for the national map. Python stays for terrain baking. |
| Coverage | Hybrid: tide and weather data for every US station from day one. The 3D scene is generated on demand for any spot someone searches, then cached. |
| Done also means | Portfolio-grade visuals, works well on phones, $0 hosting, automated accuracy checks. |

### Non-goals (v1)

- Navigation or safety use. A disclaimer stays on every screen that shows a forecast.
- Surf ratings, crowd reports, accounts or social features.
- Full phase-resolving physics (Boussinesq/SWAN). We use cheap approximations that a GPU can run in real time (section 5).

## 2. What the user sees

### 2.1 National view (`/`)

- A dark MapLibre map of the US coast, including Alaska, Hawaii, Puerto Rico, the USVI, Guam and the Great Lakes.
- Every NOAA tide station is a dot whose fill shows the current tide (low to high) and whose ring shows whether it is rising or falling.
- Every NDBC/CDIP buoy shows an arrow for swell direction, sized by height.
- A search box sits on top (section 2.4). Clicking anywhere on the coast opens that spot.

### 2.2 Spot view (`/s/<slug>` or `/@<lat>,<lon>`)

The 3D scene fills the screen. Overlaid on it:

- **Conditions card**: tide height and trend, next high and low, swell trains, wind, air and water temperature, sunrise and sunset, active NWS alerts.
- **Timeline** along the bottom: the tide curve with swell height, wind and day/night bands under it. Drag to move through the 7-day window, or press **Now** to return.
- **Playback controls**: play/pause, a tide speed control and a wave speed control (section 2.3), and **Now**.
- **Enhance controls**: tide exaggeration and wave exaggeration sliders, with an "Enhanced ×N" badge whenever either is above 1.
- **Layers**: foam and runup, intertidal zone, wind particles, swell rays, labels, real colour vs. stylized.
- **Click a spot** to see its elevation and when water or waves will reach it (this exists today).

On phones, the cards collapse into a bottom sheet and the timeline docks above it.

### 2.3 Two clocks: why speed control needs both

Tides change over hours and waves over seconds. A single speed control can't show both: at the speed where you see the tide move (about an hour per second), waves become noise, and at the speed where waves look right, the tide doesn't visibly move.

So the scene runs two clocks:

| Clock | Drives | Range | Default |
| --- | --- | --- | --- |
| **Tide clock** | Water level, swell and wind forecast, sun position, timeline cursor | Paused, or 1 min/s up to 1 day/s | Paused at now |
| **Wave clock** | Wave phase, breaking, foam, swash | 0.1× up to 4× real time | 1× |

Wave *conditions* (height, period, direction) follow the tide clock, so when you scrub to Saturday afternoon you see Saturday afternoon's swell breaking at Saturday afternoon's tide, playing at real speed. One "Speed" control is shown by default (the tide clock). The wave speed sits beside it as a smaller control.

### 2.4 Search

- **Instant, offline-capable search** over a static index (around 2 MB gzipped) built at deploy time from:
  - NOAA CO-OPS stations (names and ids),
  - USGS GNIS coastal features (beaches, bays, points, capes, harbors, inlets, reefs),
  - Census places within 5 km of the coast,
  - curated aliases ("Mavs" → Mavericks, "Pipe" → Banzai Pipeline).
- Fuzzy matching runs in the browser (e.g. MiniSearch), so it costs nothing to host.
- **Fallback** for addresses and anything else: Nominatim geocoding, cached, with a debounce so we stay within its 1 request/second usage policy. The result is snapped to the nearest coastline point.
- Lat/lon pasted into the box goes straight to that spot.

### 2.5 Visual direction

Aim for "nature documentary at golden hour", not a GIS tool.

- **Lighting** from the real sun and moon position at the tide clock's time: warm low sun, blue hour, night with moonlight on the water.
- **Sky and weather** from forecast cloud cover, visibility and precipitation: clear sky gradient, overcast flat light, fog banks pulled from low visibility, rain streaks.
- **Water**: depth-based colour (turquoise shallows to deep navy), Fresnel sky reflection, sun glint, shoreline caustics, subsurface scattering on wave faces.
- **Waves**: crest lines that bend with the seafloor, steepen, pitch and break into foam that drifts and fades, and swash that runs up the sand and drains back down.
- **Wind**: particle streaks over the water and spray off breaking crests in offshore wind.
- **Arrival**: on load, the camera glides in from offshore along the dominant swell direction.

## 3. Architecture

```
                        ┌──────────────────── Vercel (Hobby, $0) ───────────────────┐
 Browser                │                                                            │
 ┌───────────────────┐  │  Next.js app (static + ISR pages)                          │
 │ MapLibre national │◄─┼─ /  /s/[slug]  /accuracy                                   │
 │ map + search index│  │                                                            │
 │                   │  │  Node functions (CDN cached)                               │
 │ Three.js scene    │◄─┼─ /api/conditions?lat&lon ──► NOAA CO-OPS, NDBC, CDIP,       │
 │  + Web Worker     │  │                              Open-Meteo Marine + Weather,  │
 │  (refraction,     │  │                              NWS alerts, STOFS             │
 │   flood fill)     │◄─┼─ /api/scene?lat&lon ──► Blob hit? return manifest          │
 └───────────────────┘  │                          miss? ─► Python bake function     │
                        │                                   CUDEM + imagery ─► Blob  │
                        └────────────────────────────────────────────────────────────┘
 GitHub Actions (nightly): search index rebuild, accuracy report ─► static JSON
```

### 3.1 Repository layout

```
app/                  Next.js App Router
  page.tsx            national map
  s/[slug]/page.tsx   spot view
  accuracy/page.tsx   accuracy report
  api/conditions/     unified data bundle (TypeScript)
  api/scene/          scene manifest; triggers a bake on a miss
api/bake.py           Python function: terrain + imagery for one tile
tideline/             existing Python package, kept as the baking library
src/sim/              Three.js scene, shaders, wave model, flood fill (ported from web/)
src/data/             source adapters, unit conversion, time alignment
scripts/              search-index builder, accuracy checker
```

The current `web/` viewer is ported into `src/sim/` file by file. `physics.js` and `flood.js` move almost unchanged. `scene.js` is rebuilt on Three.js.

### 3.2 `/api/conditions`: one bundle per spot

The client makes one request and gets everything aligned on a single hourly UTC time axis (tide stays at 6-minute resolution):

```ts
type Conditions = {
  spot: { lat: number; lon: number; tz: string };
  tide: {
    station: { id: string; name: string; distanceKm: number; type: "harmonic" | "subordinate" | "water-level-only" };
    datum: "MLLW"; // the Great Lakes use LWD
    predicted: Series;      // 6-min, -1 day to +7 days
    observed?: Series;      // last 48 h, where the station reports
    surge?: Series;         // STOFS forecast of the non-tidal part, +4 days
    extremes: { t: string; h: number; kind: "H" | "L" }[];
  };
  waves: {
    source: { model: string; gridLat: number; gridLon: number };
    buoy?: { id: string; observed: SwellPartition[]; at: string };
    hourly: { t: string; partitions: SwellPartition[]; windWave: SwellPartition }[];
  };
  weather: { hourly: { t: string; windMs: number; windDir: number; gustMs: number;
                       airC: number; cloud: number; visKm: number; precipMm: number }[] };
  alerts: { event: string; headline: string; ends: string }[];
  astro: { sun: Event[]; moon: Event[]; moonPhase: number };
  generatedAt: string;
};
type SwellPartition = { hM: number; periodS: number; dirDeg: number };
```

**Caching.** We round lat/lon to 0.05° (about 5 km) for the cache key and send `Cache-Control: s-maxage`: 15 minutes for buoys and observations, 1 hour for model forecasts, 1 day for tide predictions. Each source is cached separately, so one slow source doesn't hold back the rest, and a failing source returns `null` with a note while the others still render.

### 3.3 `/api/scene`: on-demand coastline tiles

A scene is a fixed tile, about 4 × 4 km, snapped to a global grid so that neighbouring searches share tiles.

1. The client asks for `/api/scene?lat&lon`. The function computes the tile id and checks Blob.
2. **Hit**: it returns a manifest (terrain URL, imagery URL, datum offset, beach slope, camera).
3. **Miss**: it calls `api/bake.py`, which reuses `tideline/terrain.py`: it downloads CUDEM elevation for the tile, shifts NAVD88 to MLLW using the nearest station's datums, fetches imagery, encodes a 1024² float16 heightmap (about 2 MB) plus a JPEG, writes them to Blob and returns the manifest. The client shows the national map zoomed in with a "building this coastline" progress state while this runs (target under 20 s).
4. Neighbouring tiles load lazily as the camera moves toward the edge.

**Per-tile values** that are hand-tuned today (beach slope, shelter factor) are computed from the data instead: foreshore slope from the heightmap along the waterline, and sheltering from the refraction model in section 5.

## 4. Data sources

| Need | Source | Notes |
| --- | --- | --- |
| Tide predictions | NOAA CO-OPS Data API (`product=predictions`) | About 3,000 US stations. Harmonic stations get a 6-minute curve. Subordinate stations get highs and lows only, so we use half-cosine interpolation (exists today). |
| Observed water level | CO-OPS `water_level` | Observed minus predicted gives the live surge, shown on the timeline. |
| Datums | CO-OPS metadata API (`/datums.json`) | Replaces the hand-copied values in `regions.py`. Subordinate stations borrow from their reference station. |
| Surge forecast | NOAA STOFS-2D-Global (NOMADS / AWS Open Data) | v1.1. The forecast of the non-tidal water level is added to the tide curve. |
| Live waves | NDBC realtime2 spectral files, CDIP | Swell partitions where the buoy publishes spectra; height/period/direction otherwise. |
| Wave forecast | Open-Meteo Marine API | Wave, wind-wave, swell and secondary-swell height, period and direction, hourly for about 7 days, from global and regional wave models. Use the sea-cell selection so that coastal points don't land on a land cell. |
| Weather forecast | Open-Meteo Forecast API (NOAA GFS/HRRR) | Wind, gusts, temperature, cloud cover, visibility, precipitation. |
| Alerts | NWS `api.weather.gov/alerts` | High surf, coastal flood, rip current, small craft. Requires a User-Agent header naming the app (a generic project contact, not a personal email). |
| Water temperature | CO-OPS `water_temperature`, NDBC | Where the station reports it. |
| Terrain + bathymetry | NOAA NCEI CUDEM (1/9 arc-second, about 3 m) | Covers the coasts of CONUS, Hawaii, PR/USVI and parts of Alaska. Falls back to coarser CUDEM or CRM (Coastal Relief Model) where 1/9″ is missing. |
| Imagery | USGS NAIP (CONUS) | Outside CONUS, use stylized terrain shading coloured from the elevation and land cover. |
| Base map | OpenFreeMap, or self-hosted Protomaps PMTiles | No key needed. |

### 4.1 Licensing and terms to respect

- **Open-Meteo's** free API is for non-commercial use, with a daily request cap and CC BY 4.0 attribution. The cache key design keeps us far under the cap, since requests scale with distinct 5 km cells, not with users. Going commercial means a paid Open-Meteo plan, or switching to NOMADS GRIB processing (the "NOAA raw" option we passed on).
- **Vercel Hobby** is also for non-commercial use. The same trigger, going commercial, means moving to Pro.
- **NOAA and USGS data** are public domain. We credit them anyway.
- **Nominatim's usage policy**: 1 request/second, a real User-Agent, cache results. Our static index means it is rarely hit.

### 4.2 Station selection

For a spot, we use the nearest CO-OPS station of each kind *on the same water body* (no Pacific station for a point in Puget Sound, no ocean station for a point up a river), with distance and type shown in the UI. A v1.1 improvement: blend the two nearest stations by phase and amplitude along the shore.

### 4.3 Great Lakes

They have no meaningful astronomical tide. For these spots the tide panel becomes **Water level** (CO-OPS observed level against Low Water Datum, plus seiche from observations), and the simulation uses a flat level with waves. The UI says so plainly instead of faking a tide.

### 4.4 The rest of the world (later)

Open-Meteo marine and weather data are already global. What is missing is tides (candidates: the FES2014/TPXO harmonic models, or national agencies) and terrain (GEBCO or Copernicus DEM, at lower resolution). The `Conditions` contract and the scene manifest are source-agnostic, so new regions mean new adapters, not a redesign.

## 5. The simulation model

The rule: **every visual is driven by a real quantity, and every exaggeration is a labelled multiplier.**

### 5.1 Pipeline per scene

```
offshore swell partitions (H, T, dir) ── per partition ──┐
                                                          ▼
heightmap ─► depth d(x,y) = tide(t) − z(x,y)  ─►  local wavenumber k from the
                                                  dispersion relation ω² = g·k·tanh(k·d)
                                                          │
                                                          ▼
                                     wave phase field φ(x,y): eikonal solve |∇φ| = k,
                                     seeded on the offshore edge along the swell direction
                                     (crests bend around points and wrap into coves)
                                                          │
                                                          ▼
                                     height H(x,y): shoaling (energy flux) × refraction
                                     (ray spreading) × exaggeration
                                                          │
                                                          ▼
                                     breaking where H > 0.78·d ─► foam, whitewater
                                     swash zone up to tide + Stockdon R2% (exists today)
```

- **Eikonal solve.** A fast-marching pass on a 256² grid runs in a Web Worker in about 50–150 ms. It reruns when the tide level or swell direction changes meaningfully (more than 10 cm, or more than 5°), not every frame.
- **Rendering.** For each partition, the vertex shader adds a Gerstner-style wave that uses φ for phase and H for amplitude, with crest sharpness rising as H/d approaches breaking. Wind waves use a cheap FFT or summed-sine detail layer on top.
- **Breaking.** Breaking cells spawn foam into a ping-pong texture that advects shoreward and decays. Swash draws a thin sheet that runs up to the runup line and back down at the wave period.
- **Sets.** Combining two or three partitions with close periods produces natural groups of bigger waves. We get sets for free, without scripting them.

### 5.2 Exaggeration

| Control | Range | What it scales |
| --- | --- | --- |
| Tide exaggeration | 1×–10× | Vertical distance of the water surface from MSL (so the mean line doesn't move). Terrain is not scaled. Flooding is recomputed against the exaggerated level, with the label "Enhanced ×N". |
| Wave exaggeration | 1×–5× | Rendered wave amplitude only. The breaking test and runup numbers in the info cards always use real heights. |
| Vertical terrain | 1×–3× | Optional, for flat coasts such as the Gulf and the Outer Banks. |

The defaults are tide ×3 and waves ×3 for the cinematic first impression (waves were planned at ×2; at the default 3 km camera ×2 read too flat). A "True scale" button sets everything to 1× with one click.

### 5.3 Performance tiers

| Tier | Detection | Grid | Effects |
| --- | --- | --- | --- |
| High | Desktop GPU | 1024² terrain, 512² water | All partitions, foam advection, caustics, shadows |
| Medium | Recent phones and tablets | 512² / 256² | 2 partitions, simpler foam, no caustics |
| Low | Old devices, or under 30 fps | 256² / 128² | 1 partition, baked foam band (today's look) |

The tier is chosen automatically and adjusted by a frame-time governor. The target is 60 fps on laptops and 30 fps on phones.

## 6. Accuracy checks

A nightly GitHub Actions job (free) writes `accuracy.json`, which `/accuracy` renders:

1. **Tides.** For 50 sample stations, our curve against NOAA's: harmonic stations should match exactly. For subordinate stations, report the maximum error of the interpolation at 6-minute resolution. Target: under 3 cm.
2. **Timing.** Our predicted highs and lows against NOAA's high/low product. Target: within 6 minutes.
3. **Wave forecast skill.** The forecast issued 24 and 72 hours earlier against NDBC observations at 30 buoys: bias and RMSE for significant height and peak period. This is a *tracking* metric, not a pass/fail target, since we pass the model through rather than improve it.
4. **Surge.** The STOFS forecast against observed residuals at stations with observations.
5. **Unit tests** run in CI for unit conversion (feet/metres, knots, degrees to/from), datum shifts and time zones. These are the bugs most likely to produce plausible-looking wrong numbers.

## 7. Staying at $0

- Static pages and the search index are served from the CDN.
- Data functions are thin and CDN-cached per 5 km cell, so cost scales with distinct places, not visitors.
- Scene tiles are baked once and stored in Vercel Blob (about 3 MB per tile). Before launch: confirm the Hobby Blob storage and transfer quotas, and set a cap on tile count with least-recently-used eviction so we stay inside them. If the quotas are too tight, move tiles to Cloudflare R2's free tier, which charges no egress.
- Scheduled work runs on GitHub Actions, not Vercel.
- A budget alarm is a Hobby usage notification. Bakes are rate-limited per IP so that a crawler can't bake the whole coast.

## 8. Milestones

Each milestone ends with something deployed and demoable.

| # | Milestone | Done when |
| --- | --- | --- |
| M0 | **Port** | Next.js + Three.js app reaches Santa Cruz parity with the current viewer, deployed. *Ported 2026-11-25; deploy pending.* |
| M1 | **National data** | `/api/conditions` works for any US coastal point. National map, search and conditions cards are live. No 3D outside Santa Cruz yet. *Built 2026-11-25 (search uses NOAA stations, buoys and Nominatim; GNIS index and STOFS surge still to come).* |
| M2 | **On-demand scenes** | Searching any CUDEM-covered spot bakes and opens a 3D scene. Tiles are cached. *Built 2026-11-25 as Node routes instead of Python + Blob: `/api/scene` (station, datums, NAVD88 offset, buoys, time zone), `/api/scene/terrain` (NCEI DEM mosaic as raw float32, CUDEM first, NAVD88 DEMs for gaps) and `/api/scene/imagery` (NAIP, else USGS imagery), each CDN-cached (terrain and imagery 30 days). 6 × 4 km tiles snapped to 0.005°; camera and beach slope computed in the browser. First build ~6–9 s.* |
| M3 | **Living waves** | Refraction, shoaling, breaking, foam and swash, all driven by real swell partitions. *Built 2026-11-25: fast-marching refraction in a Web Worker, Kr from ray-tube spreading (relaxed over 500 m so shadows stay local), two Gerstner components per partition for sets, procedural phase-locked foam (the ping-pong foam advection texture is still to do), Open-Meteo partitions calibrated to the live buoy. Revised the same day: projected-grid water (vertices spread over the screen), integrated wave phase (no jumps when the period changes), cross-faded rebakes, plunging lips, bores and swash timed to each wave.* |
| M3.5 | **What-if and depth** | *Built 2026-11-25: sandbox (set the tide, add storm surge, set wave height/period/direction, presets), baked terrain shadows and ambient occlusion, sky, and the region drawn as a cut-away block with earth and water walls.* |
| M4 | **Time and weather** | 7-day timeline, the two clocks, exaggeration controls, sun, sky, cloud, fog, rain and wind particles. *Built 2026-11-26 on WebGL: sun and moon positions (almanac formulas, ~1°) drive key light, sky, twilight, stars, moon and shadows (re-baked as the sun moves); Open-Meteo cloud, rain, wind and visibility drive clouds, haze, rain streaks and ripples, wind chop and whitecaps; night streetlights; what-if weather sliders and presets; frame-time governor (High/Medium/Low, auto). 60 fps on an M5 at 1280×800. WebGPU pass is next.* |
| M4.5 | **Explore the coast** | Safety checks (`npm run check`), coast impact map (surf, tide pools, storm), wave-focus highlights in 3D, stitched multi-tile world with neighbour prefetch, continuous waves and tide across tiles, real moon phases, phone tuning. Done means: map coloured within 2 s; 3D placeholder <1 s and full detail <5 s cold (<1 s cached); ≥30 km of seamless travel; surf highlights match known breaks (Steamer Lane, Pleasure Point, Mavericks); ≥30 fps on phones. Takes priority over the WebGPU pass. *Checks, impact map and 3D surf peaks built 2026-11-26 (peaks land on Steamer Lane, Mitchell's Cove and the Harbor mouth in Santa Cruz, and within ~250 m of Mavericks on a 5 m / 17 s swell; Pleasure Point is outside the baked Santa Cruz box). Explore mode (`/explore/<lat>,<lon>`): fixed 6×4 km grid tiles, 3×3 window recentres as you travel (WASD / drag), coarse 3×3 sketch first then tiles stream, next ring prefetched, haze at the window edge. First view 4 s cold; 58–60 fps; window shift was a 116–196 ms frame, now ~60 ms (flood fill and terrain copy moved to the wave worker, composite and baked fields slide in place, only the 3 new tiles drawn); remaining cost is the full texture re-upload. Found and fixed ArcGIS widening export boxes (adjustAspectRatio), which had stretched every on-demand scene ~10% N–S. Tide in explore mode blends the nearest 3 NOAA stations (harmonic predictions in the browser, inverse distance²), re-blended every 300 m of travel; forecast refetched every 8 km. Known limits: ~60 ms frame per window shift (full elevation and imagery re-upload); datums (MHHW, NAVD88) stay those of the starting station. Moon: lit sphere using the real sun direction (phase and crescent tilt), NASA LROC WAC near-side texture oriented to celestial north, earthshine, ~3.5× true size; phase name on the sky line. Found the sky and rain screen quads were culled as back faces since M4 (no stars, no sky gradient, rain invisible): fixed. Phones (emulated 390×844, 3× DPR, 4× CPU throttle): map, 3D and explore lay out and load in 1–2 s cached; explore uses half-res tiles and 1024 px imagery on small screens; touch hint for travel; coast lines no longer simplified away at low zoom. Real-phone frame rate not yet measured.* |
| M5 | **Polish** | Mobile layout and performance tiers, the accuracy page, the intro camera flight, share URLs, README hero GIF. |

M1 is useful on its own (US-wide tide and swell information) even before the 3D scenes generalize. That makes it the natural first public launch.

## 9. Risks and open questions

| Risk | Mitigation |
| --- | --- |
| CUDEM surf-zone bathymetry is coarse or patchy in places, so breaking positions look wrong. | Smooth the shallow seafloor, clamp minimum slopes, and show a "seafloor data quality" note per tile. |
| Open-Meteo's grid is coarse right at the shore. | Use the sea-cell selection, and prefer the nearest buoy for "now" when one is within about 30 km. |
| On-demand bakes are slow, or upstream servers are down. | Pre-bake the 200 most-searched beaches. Show the data card immediately while the scene builds. |
| Phone GPUs | Performance tiers and the frame-time governor (5.3). |
| Users read the stylized waves as forecasts of exact break positions. | Keep the "Enhanced" badges, the "True scale" toggle, and the disclaimer. |

**Still open:**

1. **Deadline.** No date set. Tell me one and I'll size the milestones against it.
2. **Name and domain.** Open to a new name; "Tideline" is the working name until one is picked.
3. **Analytics.** Vercel Web Analytics fits in Hobby. Do you want it?
