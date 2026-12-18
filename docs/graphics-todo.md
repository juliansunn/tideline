# Tideline graphics handoff · 2026-12-18

The latest desktop benchmarks use a production build based on `b21a32a`,
which includes the flight changes and background coastal surveys.
Check `git status -sb`, `git log -5 --oneline` and `git worktree list`
before editing. The original `visual/atmosphere` worktree predates the surf
optimization. Coordinate with Claude on antialiasing, streaming, shared shaders
and GPU benchmark timing. Read [the performance plan](perf-plan-3.md) for
targets and [benchmark notes](bench/README.md) for results.

## In the viewer

- [x] Keep browser delivery. Three.js uses WebGL2 for rendering and optional
  WebGPU for wave calculations, with a CPU fallback.
- [x] Improved default cloud lighting and distant detail filtering. The
  optional volume uses a 3D noise texture, forecast grid and wind.
  Open `/explore/36.9547,-122.0251` and choose **World settings → Layers →
  Live clouds → Volumetric clouds (experimental)**. Clear weather or missing
  grid data can leave the deck invisible.
- [x] Added window reflections, frames, blinds and wet building surfaces in
  `src/sim/detail.ts`. Typecheck and 223 tests passed at the merge with the
  performance edits present. Chrome checks used controlled weather and buildings.

## Cloud pass on `visual/cloud-pass` · based on `565c6d3`

- [x] Measured the streamed viewer on desktop and a CPU-throttled proxy.
  See [results and commands](bench/clouds.md). Full town detail missed the
  target and the proxy shares the laptop GPU. Volume stays opt-in.
- [x] Reduced shimmer and filtered unresolved detail for long steps. Added
  aligned pan checks, peak views and an isolated sky cost measurement.
- [x] Captured streamed San Francisco in daylight, low sun and darkness,
  plus dry and wet roof views. Local comparison at `check-out/review.html`.

- [x] Clip the march to opaque depth in the HDR main view. Compare
  `check-out/final/peaks.png` with `check-out/depth/peak-msaa.png`.
  The direct canvas retains the first-hit path.

## Lake and street pass on `visual/lake-and-street`

- [x] Captured slow turns above the deck and over three lake elevations.
  Fixed the inverted reflected sky, clipped the volume between water and
  terrain, and filtered the cloud base over long steps. See the
  [motion notes](bench/clouds.md#lake-and-street-motion).
- [x] Moved along a street at low sun and at night. Filtered thin window
  bars and blinds and kept floors visible as adjacent panes merge.
- [x] Compared wet sand, rock and foliage under fixed lighting. Added
  sand film detail, layered rock, rain stains and leaf clusters. Matched
  rain darkening across the ground, streamed tiles, rings and trees.
  Local comparison and playback in `check-out/motion.html`.

## Streamed Tahoe on `visual/lake-benchmark`

- [x] Unblocked the initial streamed sketch when the coastal DEM is slow.
  The preview starts linking shaders without polling a disposed program.
- [x] Compared the final rippled surface with sky-only reflections and
  measured MSAA on/off at the same resolution. See the [Tahoe run](bench/clouds.md#streamed-lake-tahoe).
  The timings varied too much to change the antialiasing defaults.

## Tile transitions and GPU timing on `visual/gpu-timing`

- [x] Blend cliff lighting during tile arrivals and shade nearby trees
  as their crowns grow. See [motion checks](bench/clouds.md#cliff-and-canopy-transitions).
- [x] Isolate MSAA and mirror depth work on desktop with GPU timers.
  [Tahoe results](bench/clouds.md#tahoe-gpu-timing) show no consistent
  win from dropping the final depth resolve. Live MSAA stays unchanged.
- [x] Match the five-level bloom chain and final colour pass in WebGPU
  against WebGL2. See [HDR parity](webgpu-renderer.md).
- [x] Match lake colour across the window, horizon rings and streamed
  terrain. Fade ocean detail at missing neighbours and overlap water at
  tile edges. Waves, tides and flooding still use the same simulation.
  With the dev server running, use
  `BASE=http://127.0.0.1:3000 node scripts/water-tiles.mjs check-out/water`.
  The Chrome check forces Terrarium elevations, fixes the camera and
  weather, then shows zero, five and nine detailed tiles. Compare the
  `rings`, `split` and `full` images for Tahoe and Monterey Bay. Land
  sharpness and nearshore detail should still change.

## Production checks · 2026-12-18

- [x] Repeated [Santa Cruz cloud cases](bench/clouds.md#production-recheck)
  on desktop and a CPU-throttled proxy. Full detail missed the 5 s target.
- [x] Checked [real tile swaps over forested cliffs](bench/flight.md).
  The largest measured ground change was 21.7 cm. Desktop mirror depth
  timings varied too much to support a change.
- [x] Isolated [antialiasing at the surf camera](bench/surf.md). MSAA
  cost 9.5–9.7 ms. Skipping the final depth resolve gave mixed results.
  Synthetic depth, cut, origin shift and transparent motion tests passed.
- [x] Compared [daylight sky and water through HDR](webgpu-renderer.md#daylight-sky-and-water-replay)
  on desktop. WebGL2 and WebGPU matched within one channel step across
  2.07 million pixels. Patched frame p95 was almost identical. Keep WebGL2.

## Next steps in priority order

1. [ ] Run the [cloud cases](bench/clouds.md#production-recheck) and
   [mirror depth test](bench/flight.md#physical-android) on physical phone
   hardware. Repeat on an idle desktop to control for background load.
   Keep cloud sample caps. Targets remain 60 fps on desktop, 30 fps
   on phone and full detail within 5 s.
2. [ ] Separate visible town coverage from the full tile block. In the desktop
   run all 28 missing tiles were waiting for ground samples.
3. [ ] Test live water, rain and cloud motion masks and history resets
   before enabling temporal antialiasing. The fastest upscaled pan still
   loses detail in the [offline test](bench/surf.md#temporal-history).
4. [ ] Compare WebGPU upload stalls in the live streaming path and on
   phone hardware before considering migration.

## Reproduce locally

Run from the repository root with Node 24, Chrome and dependencies installed.
The last seven checks run independently of the Next development server.

```sh
npm run typecheck
npm test -- --maxWorkers=2
node scripts/cloud-check.mjs /tmp/layer.png
node scripts/cloud-check.mjs /tmp/volume.png --volume
node scripts/material-check.mjs /tmp/buildings.png
node scripts/cliff-check.mjs check-out/cliff
node scripts/temporal-check.mjs
node --experimental-transform-types scripts/webgpu-post.mjs
node --experimental-transform-types scripts/webgpu-post.mjs --coast
```

The interactive comparison is local only in
`../tideline-atmosphere/check-out/Tideline.html`. Preserve it before removing
that worktree. The screenshot scripts above are tracked in Git.
