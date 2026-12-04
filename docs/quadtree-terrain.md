# Quadtree terrain (preview)

Step 5 of `docs/architecture-review.md`: one tree of terrain tiles for the
whole view, chosen by screen-space error, in place of the six-layer ground
stack (coarse sketch, 3×3 window, clipmap, horizon rings, close-up imagery,
ground maps).

**Try it:** open any place with `?terrain=quad`, or tick *World settings →
View → New terrain engine (preview)*. The choice is remembered.
`?terrain=window` goes back.

## How it works

Code: `src/sim/terrain/tiles.ts` (maths and selection, no GPU, unit-tested in
`tests/quadtree.test.ts`) and `src/sim/terrain/quadTerrain.ts` (meshes,
shaders, loading).

- **Tiles.** These are Web Mercator z/x/y tiles from z2 down to z17:
  - Heights: AWS Terrain Tiles (Terrarium) to z15. On the coast, z16 adds
    NOAA's coastal DEMs (CUDEM 1/9″, about 3 m, land and seafloor) through
    `/api/dem`, with cells NOAA lacks filled from z15.
    - Checked against Terrarium on four Santa Cruz tiles: zero offset fits
      best, the mean difference is under 0.5 m (both are NAVD88), and the RMS
      difference of 0.3–2 m is the added detail.
    - A datum uniform puts every height on the scene's tide datum.
  - Land and water: the OpenMapTiles `water` layer (OpenFreeMap, the label
    tiles), rasterised per tile at z8/10/12/14 into ocean and lake masks
    (`terrain/waterMask.ts`).
    - Ocean: low ground draws as sea.
    - Land: stays land even below sea level (Death Valley), and floods only
      near sea level under the what-if.
    - Lakes draw as water at their own height (the Salton Sea at −69 m,
      Lake Tahoe at 1,898 m).
  - Imagery: the USGS imagery basemap to z16, then NAIP to z17 through
    `/api/closeup`.
  - A deeper tile reuses its nearest ancestor's height texture (a
    sub-rectangle). So does a tile whose own fetch failed, for heights and
    imagery alike.
- **One metric.** A tile's imagery texel should project to about `px` pixels
  (1.3). A level's range is the distance at which its texels reach that size,
  and closer than that its four children draw. Distances are measured in the
  scene's local frame, which maps degrees linearly. So each level has the same
  range everywhere, ranges double per level, and neighbouring tiles stay within
  one level of each other.
- **No pops: geomorph.** Every vertex carries where it would sit in its
  parent's mesh: odd vertices slide to the midpoint of the two parent vertices
  on the edge or b–c diagonal through them. Between 0.70 and 0.95 of the
  parent's range, a tile slides into exactly its parent's shape. By the time
  the parent takes over, nothing changes on screen.
- **No pops: arrival.** A tile that has just arrived starts in its parent's
  shape and relaxes into its own over 0.6 s, its imagery cross-fading from the
  parent's.
- **No holes, no stepping back.**
  - Children that are in draw themselves. Their parent draws only the
    quadrants that are still missing (a mask in the shader).
  - So detail arrives a quarter tile at a time, and the view never drops back
    to a coarser level while loading.
  - Skirts hide hairline cracks where neighbouring tiles' edge heights come
    from different textures.
- **Loading.**
  - What the view wants is queued in one go, all the way down to the sharpest
    level it needs, with coarse tiles first. So the view sharpens a level at a
    time without waiting a round trip per level.
  - Requests nobody wants any more are dropped (shared `loadQueue`).
  - Moving fast, it also queues tiles for where the eye will be 4 s ahead.
  - Two to four workers (`terrain/tileWorker.ts`) fetch and decode
    Terrarium heights and imagery, and rasterise water masks. The main thread
    only receives the arrays and bitmaps, and falls back to doing the same
    itself where there are no workers.
  - **Shapes don't wait for imagery.** A tile draws once its heights (and
    water mask) are in. Its imagery fades in over the coarser imagery when it
    lands, about 0.5 s later. Tiles with no heights of their own (z17, and
    z16 without NOAA) only add imagery, so they still wait for it.
- **Per-tile GPU resources.** Each tile has a 256² float height texture, an
  imagery texture, and positions computed in double precision relative to its
  own centre. An arrival is one small upload, and nothing else is rebuilt.
  Least-recently-used tiles are evicted over a cap. Drawn tiles and their
  ancestors (the morph and data sources) are never evicted.
- **Everything else stands on it.**
  - `Scene.groundAt` and `groundWithSource` answer from the tile drawn there:
    its own triangles, morph included. Ground following, the aircraft, labels
    and the bench's pop probe all use it.
  - Buildings and trees read the ground map, which the tiles draw into with a
    height pass.

When it's on, the window terrain, clipmap, horizon rings and close-up imagery
aren't drawn or fetched.

## The coast simulation on the tiles (step 6)

The flood fill, wave refraction, runup and light bake still run on the
3×3 window grid around the camera (about 18 × 12 km), and its **water** draws
over the tiles' plain sea, which carries on to the horizon. With the quadtree
on, that grid is only the simulation's:

- **Heights from the tiles.** It samples them (`QuadTerrain.sampleHeights`,
  through `World.setSource`), at z14: about 7.6 m texels at 37° N, a little
  finer than the grid.
  - Coastal z14 tiles (lowest Terrarium height under 100 m) also get NOAA's
    DEM through `/api/dem`, so the refraction runs on the same bathymetry as
    before.
  - On a Santa Cruz transect the grid's heights match the server's window
    tiles to within 0.1 m, land and seafloor.
- **It fetches nothing of its own** but the one coarse sketch that frames the
  first view: no `/api/scene/terrain` or imagery tiles. The tiles it needs are
  queued after what the view needs and kept while the window covers them.
- **Once per window tile.** Each sample re-floods the simulation and starts
  a new wave bake, so a window tile is sampled once its z14 tiles are all in
  (20–50 ms on the test machine), not as they trickle in. Until then the
  coarse sketch stands. A tile still short after 20 s takes what's there and
  samples again when it completes. On the Santa Cruz load this cut terrain
  hand-offs to the simulation from 44 to 13 (the server window: 2, one per
  batch of tiles).
- **Not while high up.** Above the streaming height the window stays put and
  its tiles aren't held.

## Measured so far

Headless Chromium with SwiftShader (software GL, about 3 fps, 640×400),
Santa Cruz, using `scripts/lod-bench.mjs`-style scripted paths and its pop
probe. A pop is a fixed point's drawn height jumping more than 1 px in one
frame.

| path (40 s each) | window + rings | quadtree |
|---|---|---|
| zoom 60 km → 400 m | 0 pops, max 0.21 px, 155 frames | 0 pops, max 0.27 px, 262 frames |
| low pass, 450 m | 0 pops, max 0 px, 77 frames | 0 pops, max 0.17 px, 124 frames |
| cruise, 3 km | 0 pops, max 0.67 px, 74 frames | 13 steps ≤ 4 px*, 122 frames |

Read this with care:
- **Unequal start.** The window runs started about 4 s after the page
  opened, before its rings and tiles had finished loading. The quadtree runs
  started once nothing was pending (about 2 minutes at SwiftShader speeds).
- **Frame rate.** The quadtree drew about 65% more frames on the same paths.
  It draws one set of tiles instead of the window, clipmap, rings and close-up
  layers.

\* At 3 fps the camera moves about 50 m per frame. These steps are the
geomorph's continuous motion over one long frame, mostly within one tile,
plus a two-level hand-over inside one frame (`q16>q14`). At 60 fps they'd be
about 20× smaller per frame. That still has to be confirmed on a real GPU.

### On a real GPU (a MacBook Air, dev server)

`node scripts/lod-bench.mjs --terrain quad` and `--terrain window`:

| run | | fps | p95 ms | max ms | pops (max px) | requests / MB |
|---|---|---|---|---|---|---|
| cold-beach | window | 59 | 20.1 | 126 | 0 | 589 / 21 |
| | quadtree | 60 | 18.9 | 242 | 4 (15.5) | 1047 / 42 |
| zoom-in | window | 60 | 18.2 | 58 | 0 | 711 / 28 |
| | quadtree | 60 | 20.4 | 55 | 7 (750) | 1600 / 55 |
| low-pass | window | 60 | 18.3 | 69 | 1 (3.4) | 940 / 29 |
| | quadtree | 59 | 19.6 | 80 | 10 (110) | 2649 / 93 |
| cruise | window | 60 | 21.4 | 109 | 0 | 1064 / 35 |
| | quadtree | 60 | 18.8 | 111 | 1 (30) | 2912 / 101 |

- **Frame times are the same.**
- **Every quadtree pop happened while it was loading,** in the first seconds
  of a run or when several levels arrived at once. Each was a tile replacing an
  ancestor several levels up (`q2>q6`, `q13>q15`). It started in its parent's
  shape, not in the ancestor's, which is what was on screen.
  - Fixed since: a tile that replaces an ancestor other than its parent now
    starts in that ancestor's mesh, and its imagery fades from the
    ancestor's.
  - The loading screen now also waits for the levels down to z9 (at most
    4 s), as the window waited for its coarse sketch. The bench starts
    measuring when it lifts.
  - Under SwiftShader, the zoom-in's largest step went from 750 px to 63 px.
    What remains is the 0.6 s fade-in at 3 fps. Run the GPU bench again to
    confirm.
- **"Never settled"** was the hidden window grid. It counted as busy until all
  its z14 tiles were in, and with the quadtree on it no longer does.
- **Second GPU run, after those fixes:** at most one or two pops a run,
  under 9 px. Frame times are unchanged. The first view took 2.9–4.7 s
  (window: 0.8 s) and nothing settled.
  - Both were the imagery. Every tile waited for its imagery before it could
    draw, the imagery was the one thing still decoded on the main thread, and
    the first view waited for it down to z9.
  - Fixed since: imagery decodes in the workers, and shapes no longer wait
    for it. The first view waits for heights to z9, but imagery only to z7 (a
    handful of tiles), for at most 3 s.
  - Under SwiftShader, imagery requests completed in the 40 s low pass went
    from 63 to 311. A full Santa Cruz load (the view plus the simulation's
    tiles) went from about 2 minutes to 46 s.
  - `lod-bench.mjs` now prints what's still busy at the end (`busyAtEnd`,
    `pendingZ`) and requests by kind (`kinds`). `--soft` runs it without a
    GPU.
- **Two to three times the requests and bytes.** Each tile has its own
  height, imagery and water fetch, and the quadtree also loads the sharper
  imagery the window never had. This is the next thing to trim.

## Not done yet

- **A smaller simulation: probably not.** Measured, its cost on the tiles
  was the re-sampling churn above, not its size. Floods follow the tide
  (one per 4 mm of level) at the same rate in both modes, and wave bakes
  already wait until the camera is low and the window complete. Shrinking it
  would cut the refraction's offshore reach (a 15 s swell feels the bottom
  many km out), and the camera would cross tiles, each a re-flood and
  re-bake, more often.
- **Retire the old stack** (`world.ts` window terrain, `clipmap.ts`,
  `farField.ts` rings, `closeup.ts`, the ring map). Do this once the real-GPU
  bench agrees and step 6 has moved the coast simulation off the window.
