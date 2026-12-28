# Terrain continuity and visual stability

24 December 2026 · follows [foundational-quality-review.md](history/foundational-quality-review.md) · default terrain, Santa Cruz route

## Method

[`scripts/terrain-continuity.mjs`](../scripts/terrain-continuity.mjs) reuses the `foundation-bench.mjs` route, browser and rung 4. It samples drawn ground at fixed lon/lat points every frame, so a step is a data or LOD swap, not camera motion. Metres include the vertical exaggeration (up to 2×). Pixels are at the sampled points only.

- **hold**: NOAA surveys held back until the global heights are drawn, then released with the camera still.
- **cross**: camera glides 8 km inland, so the 3×3 window shifts twice.
- **back**: the same glide starting at the campus, looking back at the tiles that leave the window.
- **route**: the seven approaches, live arrival order.

```sh
npm run build && npm start -- -H 127.0.0.1 -p 3287
node scripts/terrain-continuity.mjs check-out/terrain                      # small window
SIZE=1440x900 node scripts/terrain-continuity.mjs check-out/terrain-big http://127.0.0.1:3287 hold,cross
```

## Causes and fixes, by what you see

1. **Hills ahead jump when the window shifts.** Prefetched tiles entered fully faded in: 350–430 of 625 points moved in one frame. They now grow out of the ring like any other arrival. A jump elsewhere still shows loaded tiles at once. The ring map is redrawn in the same frame. `Scene.setTileReady`, `GroundMap.invalidate`.
2. **Ground near you steps when a survey lands.** New heights overwrote drawn ones with no blend. The simulation still takes them at once. The mesh, and the ground map under buildings and trees, ease over 1.5 s and end on the survey exactly. Ground queries also read heights up to 350 ms before the GPU had them, and now read what is drawn. `heightEase.ts`, `Scene.elevChanged`.
3. **Everything placed by lon/lat slid about 4 m at each shift** (2 m at full resolution). The mesh spans W−1 cells but lon/lat was stretched over W. Mapping now runs centre to centre. This also removes an offset of up to half a cell between heights and buildings, roads, photo and rings. `Scene.setGeo`, photo lookup in `shaders.ts`.
4. **Distant ground jumps when a ring re-centres.** The blend started from the old ring without its edge easing. It now starts from what was drawn. `farField.ts`, GLSL and CPU.
5. **Hills sank or grew under a plane.** Automatic vertical exaggeration follows the land around the view (2× on a gentle coast, 1× in mountains), in flight too. Flying now keeps the scale it took off to. If that scale was still easing at takeoff, the ease finishes. Back in Explore it follows the land again. A scale set by hand is unaffected. `Engine.autoRelief`.
6. **The sea changed colour when a survey landed.** The mesh eased, but the smoothed seabed (water colour, waves) and the slopes (shading) took the new heights at once. Both now read the eased heights, with fewer filter taps until they settle. The baked shadow map still swaps at once: 3% of pixels at most, so it was left. `Scene.updateSoftElev`, `Scene.updateElevGrad`.
7. **A fifth survey landing within 1.5 s stepped** (10 m in one pair of runs). All nine tiles can now ease together. `EASE_LAYERS`.
8. **Ground behind you dropped to the ring when the window shifted.** Tiles leaving the window went in one frame. The shift now waits until they have faded into the ring (1.5 s). Turning round before that brings them back. If the camera is already a whole tile out, or has jumped, the window moves at once. `Scene.readyToShift`.

## Before and after

Worst single-frame values, except the last row (scale over a 60 s flight). The brightness rows compare with the first five fixes already in, the looking-back rows with the first seven (worst of two or three runs each).

| Case | Measure | Before | After |
|---|---|---:|---:|
| Survey lands, 680×480 | land step | 6.67 m / 2.1 px | 0.18 m / 0.1 px |
| | objects' base vs ground, max | 5.34 m | 1.57 m |
| Survey lands, 1440×900 | land step | 10.73 m / 3.7 px | 0.34 m / 0.1 px |
| | objects' base vs ground, max | 7.25 m | 1.76 m |
| Crossing, 680×480 | step in view | 55.96 m / 4.4 px | 0.98 m / 0.4 px |
| Crossing, 1440×900 | step in view | 21.19 m / 5.4 px | 0.93 m / 0.4 px |
| Looking back, 680×480 | step in view | 45.85 m / 3 px | 1.10 m / 0.1 px |
| Looking back, 1440×900 | step in view | 31.68 m / 4.5 px | 1.66 m / 0.6 px |
| Explore start | land step | 6.32 m | 0.65–0.88 m |
| Forest approach | land step | 37.8–40.5 m | 0.77–1.23 m |
| Survey lands, 680×480 | still pixels changing brightness | 31% | 2% |
| Survey lands, 1440×900 | still pixels changing brightness | 32% | 3% |
| Flight, West Cliff to Loma Prieta | vertical scale | 2 → 1.47 → 1.63 | 2 throughout |

Brightness is from the `light` phase: clear sky, noon and low sun, pixels that changed by more than 4 of 255 in one frame. [Light data](bench/terrain-continuity/light.json). At 1440×900, easing the seabed and slopes adds about 1–3 ms a frame for one to three tiles and 6 ms for all nine, for 1.5 s.

[Looking-back data](bench/terrain-continuity/outgoing.json). What remains in the 1440×900 row is the mesh changing detail level with the eye, not the tiles leaving. A camera at 500 m/s crossed three tiles and stayed inside the window.

[Flight scale data](bench/terrain-continuity/flight-scale.json). [Summary data](bench/terrain-continuity/summary.json). Two clean alternating route pairs showed the same frame medians (15–17 ms) and overlapping p95. The `-small` route frame times overlapped another benchmark: ignore them. The original benchmark finished in default, quad and stream modes with no page or shader errors.

487 tests, typecheck and production build pass. For the first five fixes, four of the nine tests then in `terrainContinuity.test.ts` failed on the previous code; the others covered the new easing class. The in-flight test in `autoExag.test.ts` also fails on it. `games.test.ts` "Kraken … hearts run out" is flaky: it failed 4 of 40 runs on the untouched baseline too.

## Still open

- **Window edge.** Heights differ from the ring by p95 13–27 m on inland hills, about 3 km or more from the view centre. No crack showed in four close views. Sea and land disagreed at no more than 1 of 443 edge points. Easing the edge would trade away detail, so it was left.
- **Objects on cliffs.** Up to 1.6–3.4 m at rest: the ground map has 10 m texels on small screens (about 5 m on large). p95 was 0.1–0.7 m.
- **Long flights into high mountains** keep the coast's 2×, so peaks look steeper than in Explore until you stop flying. The scale then eases over several seconds. Exploring still rescales hills as you pan inland, by design.
- **The frame where the window shifts** still takes about 200–600 ms at 1440×900, before and after these fixes. Not terrain popping, but it is felt as a hitch.
- **A survey landing within 350 ms before a shift** can still step.
- **Collision solids** keep the ground they were built on. Not measured.
- Far tiles now dissolve in for up to 5 s after a shift instead of popping, with the existing speckle.
- Quad and stream terrain were only smoke-tested.
