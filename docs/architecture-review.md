# Tideline architecture and UX review (2026-12-04)

> **Progress:** steps 1 (cleanup), 2 (home decoupled from tides), 3 (one
> settings drawer, Explore/Fly mode switch, slim time bar with the tide chart
> on request) and 4 (camera rig + frame-loop scheduler) are done. The world
> opens anywhere in the US without a tide station; one frame loop drives the
> camera, fly-to, keyboard travel, the aircraft and periodic jobs. Step 5
> (quadtree terrain) has a working preview behind `?terrain=quad`; see
> `docs/quadtree-terrain.md` for the design, measurements and what's left.
> Step 6 (coast sim as a local overlay) is in with the quadtree on: the
> simulation's grid samples the tiles around the camera and fetches no
> terrain of its own (details and what's left in the same doc).

The goal, as stated: **explore a 3D simulated United States, change its
settings, and fly through it**, with detail that sharpens smoothly as you get
closer. This review asks whether the current structure serves that goal, and
what to cut, merge or rebuild.

## Short answer

Yes, the jerkiness comes mainly from the architecture, not from tuning. The app
grew from a single-coast tide viewer (one baked region, one heightmap, one
camera orbiting it). The world was then built *around* that viewer instead of
replacing its core. So there are two terrain systems that disagree, and most of
the smoothing work since then (morphs, fades, ground maps, approach terms,
governors) exists to hide the seam between them. Each fix is reasonable on its
own. Together they are the "band-aids" you're sensing.

The cure is one LOD terrain system that everything else hangs off, with the
coast simulation as a local layer on top of it, not the core.

---

## 1. Core architectural defects

### 1.1 Two terrain systems (the main source of jerkiness)

Ground is drawn by **six layers** at once, each with its own grid, projection,
data source and blend timer:

| Layer | Data | Grid / projection | File |
|---|---|---|---|
| Coarse sketch | NOAA DEM at 1/8 resolution | local metres, flat | `world.ts` |
| 3×3 window | NOAA DEM 960×640 per tile + composited imagery canvas | local metres, flat | `world.ts`, `scene.ts` |
| Clipmap over the window | the window's array | local metres | `clipmap.ts` |
| Horizon rings z13/z11/z8/z5 | AWS Terrarium + USGS imagery | Web Mercator, with a curvature drop added in the shader | `farField.ts` |
| Close-up imagery z16/z17 | USGS / NAIP | Mercator atlas laid over the window | `closeup.ts` |
| Ground height maps | the rings and window rendered top-down | GPU float target | `groundMap.ts` |

They don't agree on height or position, so every handoff needs a fix:
`tileProg`/`winFade`/`TILE_APPROACH_M` in `Scene.render`, ring `uMorph` with
`uPrev*`/`uPar*` samplers, `groundWithSource()` re-implementing the GPU mesh on
the CPU (including the morph), and `GroundMap` existing only so buildings and
trees can stand on "the ground as drawn" rather than the real ground. The
bench notes ("startup coarse→z8 blend", "11 px ground step") are this seam.

**Fix:** one quadtree of terrain tiles in one projection (geocentric or
local-tangent-plane per tile, with the camera-relative origin rebased), chosen
by screen-space error. Each tile has its own heights and imagery. A child
geomorphs from its parent's heights, so a tile never pops. NOAA 3 m DEM and
NAIP become the deepest levels of that same tree where they exist, and
Terrarium/USGS fill in elsewhere. Buildings and trees sample the tile they
stand on, so ground maps aren't needed. The `3d-tiles-renderer` prototype at
`/world` was this shape. It was rolled back for data quality (30 m Terrarium),
not structure. Feeding the NOAA/NAIP data into a quadtree (your own, or
3d-tiles-renderer's) keeps both the quality and the structure.

### 1.2 Streaming is a monolithic array, so every arrival hitches

The window is **one** `Float32Array` (2880×1920 on desktop) and **one** 2D
canvas (about 4600×3070) for imagery:

- Every tile arrival sets `elevTex.needsUpdate` and `imageTex.needsUpdate` on
  the *whole* thing (`scene.ts` `elevChanged`/`imageryChanged`). That re-uploads
  about 22 MB of float data, and re-mipmaps the full canvas, on the main thread.
- `Engine.terrainChanged()` then re-floods, re-derives the wave grid, re-bakes
  refraction for every swell, and re-bakes the CPU shadow map over the whole
  window. This repeats for each tile (debounced to 350 ms).
- A window shift (`attachWorld` → `world.shift` → `engine.shiftWorld`) copies the
  arrays, shifts the mask, light and wave offsets, then repeats all of the above.

Per-tile GPU resources would turn an arrival into one small upload and leave
everything else alone.

### 1.3 The simulation is coupled to rendering and streaming

Flood fill, wave refraction, runup and the light bake all run on the window's
array. So:

- you can't load terrain without a tide station: `loadExplore` blocks on
  `/api/scene` for `datums.navd88` before `world.start()`;
- terrain streaming triggers physics work;
- the "world" can only be 18×12 km wide, because that's what the simulation can
  afford.

**Fix:** make the coast simulation a *local overlay*. It's a separate grid that
samples the terrain tiles near the camera when you're low over water. It runs
in its worker and outputs textures that the water shader reads. It has no say
in how terrain is streamed or drawn.

### 1.4 Three camera models share one struct

`OrbitCamera` is driven by:

- orbit drag (`orbit.ts`)
- WASD target-gliding (a separate rAF loop in `Viewer.tsx`)
- `flyTo` animations (`labels.ts`)
- the aircraft (`aircraft.ts`)
- `Engine.followGround`, which rewrites `target[1]` and overrides `pitch` when
  the eye nears the ground

They coordinate through a `scene.flying` boolean checked in five files. The
pitch override is a visible camera jerk near hills. The WASD loop and the plane
both want the same keys.

**Fix:** a camera controller with explicit modes: Explore (orbit/fly-over),
Fly (aircraft) and Transition (flyTo). Each mode owns the camera fully. Ground
avoidance belongs inside each mode, done as a soft constraint on distance, not
a pitch rewrite.

### 1.5 The frame loop is spread across timers

Separate clocks drive the world:

- the engine's rAF loop, plus a second rAF loop for WASD
- `setInterval` loops at 250 ms (window shift check), 500 ms (tide/forecast
  follow), 1 s (fetch re-sort) and 2 s (URL/cookie)
- a 120 ms interval that re-renders React with flight state
- a 350 ms debounce for tile flushes
- a 5 Hz Snapshot, deduped with `JSON.stringify`

Work lands on whichever frame a timer fires, which reads as micro-stutter.
**Fix:** one scheduler in the frame loop with per-frame time budgets (for
example ≤2 ms of uploads and ≤1 ms of decode-to-GPU per frame).

### 1.6 God objects and module singletons

- `scene.ts` (1,127 lines) mixes renderer setup, uniforms, LOD, tile fades,
  water, picking, labels, ground maps and camera sync.
- `engine.ts` (1,010) mixes the tide clock, flooding, wave bakes, light,
  quality governor, HUD text and probe.
- `shaders.ts` (921) is one file of GLSL strings.
- `Viewer.tsx` holds `exploreLayers`, `explorePlane` and `cancelFlight` as
  **module-level mutable globals** that React reads and writes. It also still
  carries `loadRegion`/`loadSpot` for routes that now redirect.

### 1.7 Fixed thresholds instead of screen-space error

LOD choices are hard-coded distances, each on its own curve:

- `STREAM_MAX` 25 km, `NEAR_MAX` 45 km
- `WAVES_NEAR`/`WAVES_FAR` 700 m–1.6 km
- `TILE_NEAR_M`/`TILE_FAR_M`
- ring `maxD`, `thinD`, close-up "where magnified"

So detail switches at different moments for different layers. A single
metric, "projected error in pixels", applied to terrain, imagery, buildings,
trees and waves, is what makes things "come into focus naturally".

### 1.8 Flight outruns the world

The plane tops out at about 850 kt (437 m/s). The detailed window reaches only
±9 km, which is about 20 s of flight, and each tile comes from
`/api/scene/terrain`, which proxies NOAA ("~20 s the first time"). So fast
flight always sits on the coarse rings and triggers a full window shift every
~14 s. Prefetching along the velocity vector, at the LOD the camera *will*
need, falls out of a quadtree naturally.

---

## 2. Features that don't serve "explore, tweak, fly"

| Surface | Size | Status | Recommendation |
|---|---|---|---|
| `/world` globe (`WorldView.tsx`, `src/world/*`) + `3d-tiles-renderer` dep | ~1,190 lines | parked, not in prod | Delete, or mine it for the quadtree (1.1) and then delete |
| `/map` national map (`NationalMap.tsx`, maplibre, `impactMap.ts`) | ~600 lines + maplibre worker copy step | the Tideline logo links here, which takes you *out of* the world | Delete. The zoomed-out 3D view should be the map. Keep the surf-coloured coast as a layer |
| `/at/<coords>` spot page (`SpotView.tsx`) | ~325 lines | reachable only from the globe | Fold its forecast into the tap card, then delete |
| `/s/<slug>`, `/3d/<coords>` | redirects | done | Keep the redirects; delete `loadRegion`/`loadSpot`/`Source` variants in `Viewer.tsx` |
| Python baker `tideline/`, `public/regions/santa-cruz` (4 MB), `requirements.txt`, `tests/test_backend.py` | ~740 lines | only fed the old region mode | Delete |
| `/dev/gpubake` | 168 lines | test harness | Move to `scripts/` or delete |
| `docs/ROADMAP.md`, README "Map views" / "spot pages" | | stale | Rewrite the README around explore + fly |
| Surf peaks, shelter slider, "True scale", wave exaggeration, legend of four water colours | UI | tide-viewer specifics | Move under one "Ocean" settings section, collapsed by default |

That's about 3,000 lines and two heavy dependencies (`maplibre-gl`,
`3d-tiles-renderer`) that don't move the core experience.

## 3. UX issues

1. **Home is tied to tides.** `/` redirects to `/explore/<last spot>`. The first
   paint waits on the tide-station lookup, and the HUD opens on *Tide / Waves /
   Runup* plus a legend and a tide chart. For a "simulated US" the default
   should be: open on the world (last view or a continental view), with no data
   calls before the first frame. Conditions load lazily for wherever you are.
2. **Controls and settings are scattered across four places:**
   - top chips: Names, Clouds, Currents, 3D, ✈ Fly
   - the "What if…" panel: tide, surge, sea level, waves *and* weather
   - the "View & layers" panel: imagery, intertidal, runup, peaks,
     exaggeration, quality
   - the bottom timeline

   Fly sits among the layer toggles, and layers live in two places.
   **Proposal:**
   - **Top:** search
   - **Left:** the mode switch (*Explore* / *Fly*)
   - **Right:** one *World settings* drawer with Time, Sea (tide, surge,
     sea-level rise, waves), Weather, Layers and Display/Quality
   - **Bottom:** the time bar, collapsed to a slim strip until you open it
3. **Explore vs Fly feel like two apps.** Entering Fly hides all the UI, Esc
   drops you wherever you are, and WASD changes meaning. Make them two modes of
   one camera: *Explore* glides and orbits, and *Fly* takes off from the current
   view with a short animated transition. Keep the same settings drawer in both.
4. **No zoom continuity.** The design doc's goal ("the 2D map becomes the top
   of the same zoom") isn't met. Zooming out leaves the window frozen
   (`STREAM_MAX`), and the national view is a separate MapLibre page. A
   quadtree makes the continent-to-beach zoom a single path.
5. **Loading UX.** A full-screen overlay with text, then layers popping in on
   timers. Better: show the coarsest levels immediately (they're tiny) and let
   detail refine in place. The page is never "loading", only "sharpening".

## 4. Suggested target architecture

```
app/page.tsx ──► <WorldApp>          (one route; URL = camera state)
                   ├─ ui/            Search, ModeSwitch, SettingsDrawer, TimeBar, InfoCard, FlightHud
                   └─ core/
                       ├─ Runtime    one rAF, per-frame budgets, job scheduler
                       ├─ Camera     ExploreController | FlightController | Transition
                       ├─ Terrain    quadtree tiles (SSE LOD, geomorph, per-tile GPU buffers,
                       │             sources: NOAA DEM+NAIP → Terrarium+USGS fallback)
                       ├─ Layers     Buildings, Trees, Labels, Clouds, Currents
                       │             (each attaches to terrain tiles, same SSE metric)
                       ├─ Ocean      global sea surface + local CoastSim overlay
                       │             (flood/refraction/runup in worker, only near camera)
                       ├─ Sky        sun/moon/weather (existing astro/sky code is fine)
                       └─ WorldState settings store (time, sea, weather, layers, quality);
                                     UI writes it, systems read it, a tiny subscribe hook for React
```

Code worth keeping as it is or with light changes:

- `astro.ts`, `sky.ts`, `waves.ts`, the GPU baker, `flood.ts`, `physics.ts`
- `aircraft.ts` (flight model)
- `loadQueue.ts`, `governor.ts`
- `detailBuild.ts` (worker)
- all the data adapters in `src/data`

What gets replaced is the glue between them: `world.ts`, `farField.ts`,
`clipmap.ts`, `closeup.ts`, `groundMap.ts`, most of `scene.ts`, and `attachWorld`.

## 5. Suggested order

1. **Cleanup (1–2 days, no behaviour change).** Delete `/world`, `/map`, `/at`,
   the Python baker and the old region/spot paths. Remove `maplibre-gl` and
   `3d-tiles-renderer`. Move the module globals into a `WorldState` store.
   Rewrite the README.
2. **Decouple the home from tides.** Start the world without `/api/scene` and
   fetch conditions after the first frame. The HUD opens to place name +
   weather, and tide/wave readouts appear in the Sea section when near a coast.
3. **UI consolidation.** One settings drawer, a mode switch and a slim time
   bar (section 3).
4. **Camera controllers + single scheduler** (1.4, 1.5). This removes the
   pitch jerk and the timer stutter, even before the terrain rewrite.
5. **Quadtree terrain** (1.1, 1.2, 1.7, 1.8). This is the big one. Prototype it
   behind a flag alongside the current window, using `scripts/lod-bench.mjs` as
   the yardstick (the pop metrics there are exactly the right acceptance
   test). Then move buildings/trees onto tiles and drop `groundMap`.
6. **Coast simulation as a local overlay** (1.3). It reads terrain tiles near
   the camera, and the global sea is drawn everywhere else.
