# Streaming / LOD bench

`node scripts/lod-bench.mjs [--cpu 4] [--out file.json]` against `next dev`.
Runs (Santa Cruz): cold load at the beach; zoom 60 km → 300 m; low pass at
450 m over town and hills (6 km in 40 s); cruise at 3 km (10 km in 40 s).
"Pops" = visible swaps: `ground` (height under a fixed point jumps between
frames, m incl. exaggeration), `detail-rebuild` (buildings/trees rebuilt in
view; size = how far they moved, m), `ringNN` (horizon ring swapped in view).

## Baseline 2026-12-02 (M-series laptop, headless Chrome/Metal)

| run | first view s | settle s | p95 ms | frames >50 ms | worst pop |
|---|---|---|---|---|---|
| cold-beach | 1.3 | 3.1 | 18 | 2 | trees moved 9 m |
| zoom-in | 2.1 | — | 19 | 2 | ground jump 33 m |
| low-pass | 1.4 | — | 20 | 6 | ground jump 4 m |
| cruise | 1.2 | 0.2 | 28 | 30 | 31 rebuilds, trees moved up to 85 m |

4× CPU throttle (phone stand-in): p95 59–129 ms, 59–269 frames over 50 ms,
stalls up to 0.75 s, cold settle 8.8 s, ground jump on zoom 60 m.

Triangles per frame ≈ 5–8 M: window terrain + water ≈ 2.9 M (full resolution
across all 9 tiles regardless of distance), horizon rings 1.1 M (drawn even
under the holes), buildings 0.6 M, trees 0.5 M. JS heap ≈ 640 MB.

Files: baseline-desktop.json, baseline-cpu4.json.

## After B2/B3 smoothing (2026-12-02): b3-desktop.json, b3-cpu4.json

Rings blend in from what drew before (0.8 s), window tiles grow out of the
rings as drawn (1.5 s), the window fades in/out at the near/far switch, and
buildings/trees read the drawn ground from a GPU height map (no rebuild
jumps; new trees dissolve in over 1 s). Pops now counted in screen pixels.

| run | first view s | settle s | p95 ms | worst ground step | detail moved |
|---|---|---|---|---|---|
| cold-beach | 1.3 | 5.1 | 19 | 0.02 px | 0 |
| zoom-in | 1.4 | — | 23 | 0.3 px | 0 |
| low-pass | 1.6 | — | 23 | 2.6 px (two 1.3 m window-data edits) | 0 |
| cruise | 1.5 | 0.2 | 19 | 0.7 px | 0 (was 31 rebuilds, up to 85 m) |

4× CPU: no jumps except a startup blend (coarsest ring → z8) right after
first view on the low pass (smooth but fast, up to 18 px/frame). Triangles
unchanged (5–8 M): cutting them is the clipmap step (B2 proper).

## B2: detail where you look (2026-12-02): b2-desktop.json

- Window terrain as LOD levels around the eye (clipmap.ts): 2.76 M → ~0.15–0.8 M
  triangles, 6 m vertices near the camera (was 12 m everywhere), smooth morphs.
- Off-screen culling: ring chunks (8×8 per ring), window LOD blocks (also
  outside the window or under a finer level), building/tree tiles.
- Close-up imagery (closeup.ts): USGS z16 (~1.9 m/px, ~4 km) and NAIP z17
  (~0.5 m/px, ~1 km, via /api/closeup) blended in where magnified.

Visible triangles (scene traversal): 450 m low over town ≈ 0.9 M; 3 km up ≈ 1.7 M
(was 3.0 M / 3.3 M). renderer.info in the bench also counts ground-map passes.

| run | first view s | settle s | p95 ms | worst ground step |
|---|---|---|---|---|
| cold-beach | 1.8 | 3.5 | 20 | 0.03 px |
| zoom-in | 1.5 | — | 20 | 0.3 px |
| low-pass | 1.7 | — | 22 | 11 px (startup coarse→z8 blend) |
| cruise | 1.4 | 0.3 | 26 | 5.7 px (same) |

Open: right after first view, before the sharp ring arrives, the coarsest ring
(4 km pixels) shows near the camera and blends to z8 visibly (smooth, fast).

## B4 + B6 (2026-12-02): b4-desktop.json, b6-desktop.json, b6-cpu4.json

B4: one download queue (loadQueue.ts) for rings, buildings/trees data and
close-up imagery: on screen / central / near first, sharper rings first,
stale requests dropped, per-host limits; buildings and close-up imagery load
around where the camera is heading; window tiles fetched the way it looks
and moves. The sharp ring now arrives first, so the lumpy start is gone.
B6: trees thin with distance (random subset per tile, kept ones larger;
draw count per tile follows its nearest point); trees and buildings under
~1.5 px dissolve.

| run | p95 ms | frames >50 ms | worst ground step |
|---|---|---|---|
| cold-beach | 21 | 3 | 0.03 px |
| zoom-in | 21 | 4 | 0.14 px |
| low-pass | 20 | 5 | 1.3 px (window-data edit) |
| cruise | 25 | 28 | 0.1 px |

4× CPU: no jumps; stalls up to ~1.2 s remain (main-thread decode/mesh: B5).
Visible triangles 3 km up ≈ 1.5 M (trees 0.54 → 0.40 M).

## B5: off the main thread, memory (2026-12-03): b5-desktop.json, b5-cpu4.json

`--profile` now CPU-profiles each run and lists what runs during stalls
(busy > 50 ms). At 4× CPU that was: building/tree tiles (parse, triangulate,
place), React re-rendering the whole viewer 5×/s, label placement forcing a
layout per label, the tide chart redrawn every frame, wave-grid downsampling.

- Detail tiles build in a worker (detailBuild.ts / detailWorker.ts); the ground
  goes in as a 65² grid sampled on the main thread.
- The viewer re-renders only when the panel's (rounded) values change.
- Canvas size read once per frame; labels sorted once; chart redraws only when
  something on it moves a pixel; the wave worker downsamples its own grid.
- Memory: CPU copies of GPU-only data freed after upload (gpuOnly.ts: detail
  geometry, ring/LOD meshes, wave textures, close-up atlas), the unused
  full-res terrain mesh freed, startup flood buffers freed, closed bitmaps on
  eviction; cache sizes from budget.ts (phones / ≤4 GB keep fewer tiles).

| run | p95 ms | max ms | frames >50 ms | worst ground step | JS heap MB |
|---|---|---|---|---|---|
| cold-beach | 19 | 31 | 0 | 0.02 px | 284 |
| zoom-in | 19 | 31 | 0 | 0.04 px | 250 |
| low-pass | 19 | 63 | 1 | 1.0 px | 307 |
| cruise | 19 | 38 | 0 | 0.1 px | 313 |

4× CPU: worst frame 54–62 ms (was up to ~1.2 s), 1–2 frames over 50 ms per run
(was dozens), p95 20–23 ms. JS heap 750–860 → 250–330 MB. Left: a ~0.5 s stall
at startup (scene setup + first flood), before the first frame.

## B7: waves only near the water (2026-12-03): b7-desktop.json

Explore: waves (swell, breakers, refraction bakes) full below 700 m of eye
height above the ground or sea, gone by 1.6 km (was 2.5 → 4 km over the
target). With no waves the sea draws on a 48² grid instead of 420²
(176k → 2.3k vertices). Spot/region pages keep the old gate. Frame times as
B5 (p95 17–20 ms, 0–1 frames over 50 ms); the gain is GPU headroom when high.

## B8: frame-rate governor (2026-12-03): b8-desktop.json

governor.ts replaces the 3-level, fps-threshold governor. Before, on a
GPU-heavy screen (2560×1440 at 2×) it dropped 2× → 1× pixel ratio at once,
sat at 44–47 fps (between its thresholds) for 15 s, then pumped between
1× and 0.75× every ~10 s.

Now: 10 levels (pixel ratio as a share of the device's, water grid, tree
thinning distance, close-up imagery off at the low end), judged by the 75th
percentile frame time against the display's refresh (60/120 Hz learned),
steps down 1–2 levels by how slow, up one level after 5 s of easy frames; a
level that fails soon after a step up is blocked for 30 s, doubling. Waits
for the first load to settle before judging. Same 2560×1440@2× run: settles
at 1.04× (from 2×) at 51–60 fps, one failed try up in 60 s. Bench window
(1200×750@1×) stays at the top level; 4× CPU stays at the top level.

## B9: distant detail while flying (2026-12-03): b9-desktop.json

Flight captures (scripts/fly-capture.mjs) showed two chunky effects:
- Trees were only on the 3×3 z14 tiles (~6 km) around the camera and appeared
  a whole ~2 km tile at a time; buildings likewise at the block's edge.
  Now trees go out to 5×5 tiles, and buildings and trees fade out by distance
  from the eye just inside the loaded block (eased when the block grows), so
  tiles arrive beyond the fade and come in as you approach. Tiles past the
  fade aren't drawn. Looking across (pitch < 0.5) loads the full block.
- On prod a never-visited window tile takes ~3 s (terrain) / ~6 s (imagery)
  to arrive; until then the z11 ring (~60 m imagery) showed, then a 6×4 km
  block sharpened ~20× at once. A z13 ring (7×7, ~15 m) now sits between, so
  the wait looks reasonable and the arrival is a ~4× step. (Those responses
  are CDN-cached and brotli-compressed after the first visit.)

Bench: p95 18–21 ms, 0–3 frames over 50 ms, JS heap +40 MB (the extra ring and
trees), ~150 more tile requests per run (AWS terrain / USGS imagery, not Vercel).

## Sea level what-if (2026-12-03)

"What if…" panel: sea level rise slider (0–200 ft) plus a number box for any
height (capped at 10,000 ft). The rise adds to the tide (and surge), so the
flood, the wave refraction bake, runup, surf peaks and the intertidal band
(MHHW + rise) all follow it. Flood seeds widen to edge cells below the raised
sea; the horizon rings flood ground up to 1.5 m + rise (bathtub: no
connectivity outside the window); trees under the raised sea are hidden.
Raise only: the window DEM (CUDEM) is topobathy, but the rings' Terrarium sea is
~0 m near shore, so a lowered sea would show no seafloor there.

Bench (rise 0, desktop / --cpu 4): p95 19–22 / 21–24 ms, 0 / 0–2 frames over
50 ms, heap 336–401 MB: as B9.

## LOD follow-ups (2026-12-03)

- Close-up imagery: each level now eases in with the eye's range (uCloseW,
  from 55% of its max range) instead of switching on as a ~4 km block; per-tile
  fade-in is slower near the eye (1.8 s) and quicker for outer tiles (0.6 s).
- Window water: over its outer 500 m it takes the horizon rings' flat-sea look
  (no wave displacement, opaque), softening the window/ring water seam.
- Tried: distance/approach-based window tile fade (far tiles up to 5 s).
  Interleaved A/B at --cpu 4 cruise: 27–67 vs 14–19 frames over 50 ms, since
  the ground map redraws every frame while any tile fades. Not landed; would
  need the ground-map signature to quantise fades first.
- Sea "line" when low over water: inside the window's wave field (moves with
  swell direction; stays with rings hidden), likely where eikonal fronts from
  two bake-grid edges meet. Open.

Bench desktop / --cpu 4: p95 19–21 / 21–24 ms, 0–1 / 0–16 frames over 50 ms
(machine under outside load for the 4× run; base A/B in the same conditions 14–19).

## Wave line, startup stall, distance tile fade (2026-12-04)

- Sea "line" when low over water: the screen-projected water grid draws
  back-facing, so `if (!gl_FrontFacing) n = -n` (meant for the underside of a
  curling lip) flipped every wave normal; far off, normals blend toward +y and
  the blend of -y and +y passes through zero, so the normal snapped at one
  distance: a sharp ring on the sea. Now flips only when the normal faces away
  from the eye. The wave field itself was clean (checked offline). The window
  water's ring-sea blend widened to 1.5 km.
- Startup: yield before engine setup; first paint uses a bathtub mask while
  the worker floods (no 60 ms sync flood, no main-thread MHHW reach); shaders
  linked with compileAsync before the first frame; placeCoarse columns
  precomputed (39 → 17 ms). Interleaved cold starts: worst stall 163–174 ms
  vs 412–750 ms on main.
- Ground maps redraw per 1/20 of a blend (tile fade, ring morph) instead of every
  frame. With that, the distance-based window tile fade lands: near tiles 1.5 s,
  tiles 6 km+ away 5 s, and closing in advances them (capped at the near rate,
  so a fast pass can't step the morph). A window shift carries a fading tile's
  progress to its new slot (it used to snap to done: a ground step).
- Bench (machine capped at 30 fps during these runs): cruise long frames
  cur 6/20 vs main 8/15 (--cpu 4); low-pass ground step 1.3 m vs main 2.8 m;
  cruise no ground steps.

## B10: town loading, no dither, forecast clouds (2026-12-06): b10-desktop.json

Same-machine A/B against main (afb542c) on :3001; the laptop was capped at
30 fps that day for both, so compare columns with each other, not with B9.

- Detail tiles no longer wait for their aerial photos (USGS export, NAIP:
  seconds warm, 40-90 s or 504 cold in a new town); they build from the vector
  tiles and canopy, and photos are folded in when they land. Failed downloads
  retry with backoff instead of being cached as "nothing here".
- Buildings and trees settle into the ground photo instead of a screen-door
  dither: no `discard` in their shaders (early depth test back on).
- One finished tile goes on screen per frame; tree meshes indexed (~4x fewer vertices).

| run | detail tiles built (main → new) | still loading at end | p95 ms | frames >50 ms |
|---|---|---|---|---|
| cold-beach | 10 → 49 | 42 → 5 | 36 → 41.5 | 5 → 17 |
| zoom-in | 8 → 47 | 44 → 6 | 36.5 → 35.8 | 3 → 4 |
| low-pass | 11 → 63 | 41 → 0 (settled 0.8 s) | 35.8 → 36.4 | 13 → 12 |
| cruise | 13 → 74 | 46 → 0 (settled 3.9 s) | 36.8 → 35.5 | 10 → 9 |

## B11+ Phase A: governor, shadow pass, sky, cars, planes (2026-12-14), branch perf/audit-3

Same-machine A/B against main (4911908) served from a worktree on :3002. The
machine was under heavy outside load the whole time (load avg 10–186, an iOS
simulator app at ~140% CPU), so wall-clock numbers swing ±30% run to run.
Every comparison is interleaved main/branch/branch/main (ABBA).

Changes:
- Governor (governor.ts, engine.ts LADDER): only steady frames count (no job,
  no stats event, no new GPU geometry/texture in the frame; if nothing is
  steady for 20 s, every frame counts). A descent that doesn't pay (≥3 levels
  down bought <3% a level) is undone and blocked with backoff. The ladder now
  trades shadow/reflection refresh rate (every 2nd/3rd frame) and size, then
  MSAA and bloom, before pixel ratio.
- Shadow pass (shadows.ts, scene.ts): casters culled to the light's box;
  the pass is skipped when the box, the held sun (moves in 0.05° steps), the
  eye (4 m), the ground map version and every caster drawn (id, matrix,
  instance count, fades) hash the same; depth-only (colorWrite off); casters
  drawn through a camera layer instead of hiding every other mesh; no
  per-frame allocations in place().
- Sky drawn after the near opaque things with a depth test (far plane), so it
  only shades uncovered pixels. Horizon rings and quad tiles draw after it:
  their polygon offset can push depth to the far plane, where the sky would
  cover them (caught in a screenshot A/B). Water computes the sky colour only
  when there's no planar reflection.
- Cars: one Intl formatter per zone (roadDemand.zoneFormat, also Viewer's
  roadNote); local clock re-read only when the tide clock moves 30 s; no
  per-vehicle colour parse, palette closure or [-1, 1] array; step() reuses
  its buffer; the nearest-first sort precomputes distances; reground does
  at most 2000 points a frame; canvas.clientWidth → scene.cssW.
- Planes/ships: per-family arrays instead of 8 Maps a frame; colours parsed
  once per CSS string; ground under planes re-read once a second, never for
  ships; blink phase cached; only drawn instances uploaded; no layout reads
  (ResizeObserver for card sizes, scene.cssW/H) and no style writes unless
  changed.
- Shader warm-up: each new caster vertex shader's depth variant is linked
  with compileAsync when its tile (or the aircraft) arrives.
- lod-bench: new runs sf-steady (warm SF, slow orbit) and flight-sf, the
  governor level in each result, and --level n to hold a quality level.
  perf-probe/-governor/-profile take BASE=… for the A/B server.

Steady SF downtown at forced High, 10 s CPU profile (perf-profile.mjs), ABBA:

| | main | branch |
|---|---|---|
| frames in 10 s | 234, 249 | 391, 388 |
| p50 / p95 ms | 44.0 / 55.0, 39.5 / 50.7 | 25.7 / 27.4, 25.6 / 28.8 |
| renderShadows ms/frame | 0.79, 0.92 | 0.30, 0.28 |
| cars clock (refresh → localTime) ms/frame | 0.38, 0.35 | ~0 |
| placePlanes ms/frame | 0.35, 0.38 | 0.26, 0.19 |

Shadow pass with the camera still: drawn 30 of 183 frames (detail still
fading in); orbiting: every frame (the light's box moves), 10 casters after
culling.

lod-bench at level 0 (fixed), ABBA (cold-beach twice); main → branch:

| run | fps | p95 ms | frames >50 ms |
|---|---|---|---|
| cold-beach | 24, 28, 24, 23 → 24, 23, 23, 20 | 67.8, 68.1, 97.9, 77.2 → 87.1, 90.2, 93.9, 93.4 | 108, 97, 244, 206 → 176, 156, 220, 248 |
| zoom-in | 40, 31 → 36, 33 | 61, 61.4 → 58.6, 55.9 | 56, 45 → 63, 47 |
| sf-steady | 26, 26 → 33, 34 | 54.6, 58.8 → 53.1, 42.7 | 40, 64 → 44, 21 |
| flight-sf | 22, 16 → 25, 20 | 90.6, 89.1 → 84.5, 84.9 | 209, 228 → 188, 199 |
| low-pass | 23, 26 → 26, 25 | 74.8, 78.3 → 69.1, 73 | 227, 170 → 192, 228 |
| cruise | 29, 26 → 27, 26 | 81.4, 90.9 → 76.4, 82 | 212, 264 → 182, 238 |

sf-steady is the clear win (+30% fps). Cold start is load-bound (stall
totals even: 7.2 / 6.6 s main vs 5.8 / 7.1 s branch; texSubImage2D swung
either way with the network); the rest is within noise.

Governor (perf-governor.mjs, auto; level/fps every 3 s):
- main: SF sinks to 9 (Lowest) at ~35 fps; Santa Cruz to 6 at ~53.
- branch: SF 0 → 2 → 4 → 6 and holds 6 at 45–55 fps (one late step to 9);
  Santa Cruz tried 2 and 4, undid them, stayed at High at 30–37 fps.
  Still noisy under this load: worth re-running on a quiet machine.

Not done in Phase A (Phase B): reflection size in CSS px and a cheaper
reflection pass, React panel split, worker pool for town builds.

## B11+ Phase B #9: town load (2026-12-14)

`node scripts/town-load.mjs <lat,lon> 60` (cold page, waits until the detail layer has no work left; with `stats.tiles` it also breaks each tile's time down). ABBA against main on :3002, machine load avg 45–57, so absolutes are pessimistic.

| settle (s) | main | branch | main | branch |
|---|---|---|---|---|
| SF downtown | 42.9 | 19.7 | 32.4 | 23.8 |
| Santa Cruz | 26.3 | 17.0 | 25.7 | 18.8 |

(The branch also loads the far-ring lite tiles, which main doesn't have.)

What it was, SF, one worker: 49 tiles × ~1 s each built in turn (~60 s of worker time), and each tile held one of 5 build slots through its downloads and a 0.9 s wait for its photo, so most tiles hadn't started downloading. Worker time by stage: photo decode 30 s, tree mask 14 s, buildings 8.5 s, mesh + roof atlas 5 s.

Changes:
- Tree mask (treeSpots.ts OpenMask): scanline fill for polygons and per-row capsule spans for roads, the same cells exactly; 18× faster (14 s → 0.5 s of worker time at SF).
- Build workers: a pool of up to 3 (hardwareConcurrency/3; 2 on low-memory devices), least-loaded first.
- Downloads start for every wanted tile at once (prefetch, ordered by the load queue); only building is limited. Photos are then usually in by build time: rebuilds for late photos 5–22 → ~1.
- No-ground check before a tile takes a slot.
- Photo decode without colour/alpha conversion. (WebCodecs ImageDecoder tried: same pixels, no faster; not kept.)

Still short of the <5 s target: worker time is now buildings (~0.3 s/tile), mesh/atlas and decode, under load.
