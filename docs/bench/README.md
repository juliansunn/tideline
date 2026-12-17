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

## Audit 3 follow-up · terrain, lighting and flight · 2026-12-16

The height maps now draw only intersecting grid rows and stop after a finer
ring covers the entire map. The GPU probe replays both paths on the same
live terrain and compares every R32F sample. These are triangles per ring
height pass, excluding the separate window mesh.

| View | Full grid | Cropped window map | Cropped detail map | Different heights |
|---|---:|---:|---:|---:|
| SF flight, production smoke | 1,635,342 | 377,118 | 273,896 | 0 / 8,388,608 |
| Santa Cruz beach, dev smoke | 1,635,342 | 353,612 | 274,918 | 0 / 8,388,608 |

- Terrain and wave depth use hardware float filtering where available.
  The four-tap fallback remains. Rock noise is skipped on gentle slopes.
  HiDPI mirrors use CSS dimensions with a mip correction. At 1920 × 1080
  CSS pixels and 2× DPR, High renders a 1440 × 810 mirror instead of
  2880 × 1620. The main view keeps its original resolution.
- Terrain, land and flood uploads use changed rectangles. Seabed smoothing
  pads edits for the 7 × 7 filter and refreshes the entire grid on tide
  changes. A single 960 × 640 height tile is 2.46 MB of worker input vs
  22.12 MB for the whole desktop grid, plus land data only when changed.
  Aerial uploads use painted canvas slots. All 27 sampled texels matched
  the canvas in the beach probe.
- Existing workers decode Terrarium. The initial visible ring has priority
  and the loading overlay waits up to three seconds for terrain. This changes
  the meaning of first-view timing compared with previous runs. The desktop
  cache holds 208 ring tiles, down from 400. All four active rings use 148.
- Lighting precomputes ray steps and merges pending rebuild requests.
  Interleaved Node comparison on synthetic 2880 × 1920 elevations, 6 m
  cells, exaggeration 1.5, sun (-0.55, 0.37, 0.76) gave 350/309/301/309 ms
  before and 268/198/185/185 ms after with identical bytes. Low sun
  (0.7, 0.08, -0.3) gave 523/517 vs 560/296 ms, also identical.
- Flight instruments poll locally. The sunrise/sunset display caches the
  next crossing and refines the ten-minute search to one second.

Run `node scripts/perf-probe.mjs beach-low --smoke --check-heights --check-textures`
against dev or add `--production` for port 3005. Smoke waits for the sharp
ring and samples three seconds. The optional readbacks run after timing.
Draw counters now include every pass. Older results counting only the final
tone-map triangle are unsuitable for comparing geometry.

Final production flight, `node scripts/perf-probe.mjs flight-sf --production --check-heights --check-textures`,
1200 × 750, forced High, Chrome/Metal, 20 s after the capped loading wait.
Median 33.7 ms (30 FPS), p95 105.2 ms, worst 525.3 ms, 81 frames over
50 ms, heap 773 MB. First view signal 5.69 s. The 27.4 s wait exceeded
the 25 s timeout, so this run does not establish town settlement time.
Both height maps repeated the SF counts above. All 27 photo samples
matched and no WebGL errors were reported. The probe selects Skylark
instead of flying with the ride chooser covering the view.

The machine's one-minute load average was 141 just after the flight.
Treat these wall times as stress measurements. No matched whole-app FPS
gain, phone result or sub-five-second town load is established by this run.

### Santa Cruz Wharf water check

With the dev server on port 3000, run `node scripts/wharf-check.mjs` in an
environment with Chrome. Use `--production` for a production server on port
3005. The check waits for terrain and the wharf building tile, samples a
41 × 61 grid offshore, and writes overhead, side, end and west views to
`/tmp/wharf-*.jpg`. The end view faces 328° toward the beach. Inspect the
pilings and the water beyond the end of the deck for exposed terrain.

On the AWS fallback, the original terrain included returns up to +18 m
beside the wharf. After applying the ocean mask, all 2,501 offshore samples
were below zero, with a maximum of −5.53 m before the local datum offset.
The sloping shelf is an estimate capped at 15 m depth. It affects simulated
depths where fallback terrain is used. NOAA grids retain their original
elevations. The coarse startup preview can still use height alone until the
mapped terrain loads.

### Aerial ocean and descent

Run `node scripts/ocean-check.mjs --production` with Chrome and a production
server on port 3005. Omit the flag for dev on port 3000. The probe saves
`/tmp/ocean-after-*.jpg` or, with `--before`, a separate baseline set.
It samples 60 frames per stationary view at 1024 × 640, fixed High,
and checks that unused height maps stop updating. The last view returns
to Santa Cruz Wharf from a regional overview and waits for wave detail.

The original bay shot showed a rectangular lighting change where the wave
window met the distant sea. The two now use the same aerial lighting once
waves fade out, with a separate term for nearshore depth. Offshore colour
and wind texture are procedural. The ocean shader skips the wave and foam
path at full aerial blend. Sun glitter uses fixed scales in the world so
the view-dependent pixel footprint only fades detail. The 60 km view can
still show a sharp imagery resolution boundary on land as tiles load.

The first production pass before the tree and pole culling changes gave
16.5–16.7 ms median frames in the five aerial shots. The 88 m return drew
13.13 million triangles per frame across all passes and took 65.7 ms
median. The dev baseline used different live wind and machine load.

Final production repeat, Chrome/Metal, 60 stationary frames per view

| Eye height and direction | Median ms | p95 ms | Triangles/frame |
| --- | ---: | ---: | ---: |
| 3,067 m toward shore | 16.4 | 21.2 | 203,884 |
| 16,904 m over bay | 18.3 | 55.3 | 178,090 |
| 3,875 m toward sun | 16.6 | 32.3 | 552,548 |
| 60,099 m coast | 16.9 | 28.4 | 398,936 |
| 190,944 m regional | 16.1 | 24.2 | 77,576 |
| 88 m wharf return | 60.0 | 170.3 | 13,282,664 |

Both height-map checks passed. The wharf and full wave detail returned.
Streaming state and system load varied between runs. The return still
misses the frame budget, and the repeat does not establish an overall
triangle or frame-time improvement from instance culling. Profile the
main, shadow and reflection draws on the return with matched loaded tiles.

### Wharf reflection cadence and tree detail

Run `node scripts/ocean-check.mjs --production --mirror --trees` for the
descent plus a stationary versus moving reflection check and an ABBA
comparison of tree geometry. Add `--wharf-only` for a direct visit, which
can have different streamed content and frame times.

Chrome/Metal production repeat, fixed High at 1024 × 640. The five aerial
medians in the order above were 16.9, 16.3, 16.5, 16.6 and 16.8 ms.
Both height-map checks passed. The wharf return measured 53.4 ms median,
84.0 ms p95 and 4,302,618 triangles/frame. Water was clear of the raised
terrain around the wharf. The 60 km land imagery edge remains visible.

The mirror rendered 30 times in 60 stationary frames (52.7 ms mean),
60 with forced refresh (54.9 ms mean), and 20 in 20 frames while panning.
The main view still animates waves every frame. With matching instance
counts and no shadow redraw, the main and mirror tree draws together
fell from 6,200,547 to 2,383,502 triangles/frame. Full-detail medians
were 56.1 and 56.7 ms versus 57.1 and 56.9 ms with distance-based detail.
This saves geometry but shows no consistent frame-time win from trees.
Profile CPU and GPU time separately before further reducing detail.

### Wharf water shader (2026-12-16)

The wharf view is GPU-bound on the water's fragment shader. At 1440 x 900 @2x
(canvas 2419 x 1512), fixed High, replacing it with a flat colour took 130 ms
to 45 ms. Shadows and reflections were worth about 3 ms together. Open-water pixels now
interpolate the vertices' wave surface, and the chop uses a closed-form noise
gradient. Same page, shaders swapped back and forth, median ms before / after:

| View | Before | After |
| --- | --- | --- |
| Wharf, 1024 x 640 @1x | 26, 47, 48 | 35, 36, 38 |
| Wharf, @2x | 115-124 | 86-96 |
| Wharf, @2x, runtime=stream | 94-101 | 87-90 |
| 6 m surf at the beach, @2x | 157-170 | 149-163 |

Absolute times move between runs, so compare within a row only.

### Big surf and the near edge of the wave mesh (2026-12-16)

Breakers now interpolate the mesh's wave surface too, except where waves are
short of grid cells and at the waterline. 6 m swell, @2x, fixed High, current
viewer, per-pixel waves versus interpolated, median ms:

| View | Before | After |
| --- | --- | --- |
| At the beach (eye 53 m) | 64, 105-115 | 77-86 |
| Off the wharf | 105-114 | 97-103 |
| Above the bay (eye 720 m) | 127-146 | 120-131 |

Waves now fade out between 400 and 1,000 m up (was 700 to 1,600). Turning
them off altogether took 720 m from 121-144 to 85-100 ms, and 1,400 m from
114-120 to 92-95 ms. At 720 m they are still partly on.

The mesh was laid out on the flat sea, so tall crests near a low eye lifted
its near edge into view (a dark wedge, up to 7.7% of the screen).
`gridBottom()` in scene.ts starts it closer. 96 checks, four views in both
viewers: nothing missing.

### Ground shading (2026-12-16)

Measure by drawing in a loop and reading back a pixel after each frame, so the
GPU has finished before the clock stops, with settings rotated in short bursts.
Timing requestAnimationFrame right after a switch partly times the setting
before it: that wrongly put ~60 ms on the town. Buildings, trees,
lamps and vehicles together are worth 0 to 7 ms here. The ground's shader was
about half of a street-level frame.

- Lake shading is compiled out for ground with no lake (lakeCells.ts, DRY_FS in
  quadTerrain.ts). Its presence alone cost time, even where it never ran.
- Ground and sea tiles under opaque water are no longer shaded (uSeaHide).

@2x, fixed High, median ms, old versus new in the same page:

| View | Current viewer | runtime=stream |
| --- | --- | --- |
| Wharf | 47.4 to 34.1 | 42.4 to 34.4 |
| Above the bay (eye 720 m) | 64.1 to 54.6 | 52.0 to 40.8 |
| Street level, no lake near | 20.6 to 18.9 | 20.9 to 19.1 |
| By the river | 27.9 to 26.6 | 19.8 to 19.3 |
| Beach, 6 m surf | 66.7 to 66.3 | 52.7 to 52.9 |

The same method on the water changes above: wharf 87.5 to 61.4, beach in 6 m
surf 106.8 to 79.5, off the wharf in 6 m surf 76.4 to 61.9 (before this ground work).

### Big surf (2026-12-17)

In 6 m surf at the beach the water's pixels were ~45 of ~85 ms. The shaders
that draw the sea (water mesh, horizon rings, streaming tiles) now read their
noise from a table (noiseLattice.ts, NOISE_TEX) instead of four sin hashes a
sample. All three must use the same noise: they share the far sea's colour.

@2x, fixed High, other work running on the laptop, median ms, old versus new
in the same page:

| View | Current viewer | runtime=stream |
| --- | --- | --- |
| Beach, 6 m surf | 84.5 to 72.1 | 88.2 to 76.3 |
| Close to the surf | 74.9 to 66.2 | 66.0 to 59.0 |
| 6 km up | 33.3 to 28.4 | 40.9 to 37.0 |
| Wharf; offshore in 6 m surf | within noise | within noise |

Tried and left out:

- A denser water mesh in place of per-pixel waves: 640 cells cost 3 ms more
  than it saved, 800 cells 10 ms more.
- Hiding more of the seabed by the breaking limit: at the default wave
  exaggeration the safe depth only goes from 22 to 19 m, no gain.
- Leaving out the swell crossfade or the sky: 0 to 3 ms, within noise.

What's left is spread thin over the water's shading (foam ~8 ms, the rest a few
ms each). Antialiasing is 12 to 14 ms of this view.
