# Tideline graphics handoff · 2026-12-17

Start from local `main` containing the cloud merge `1f16fe5`, the
lake and street pass `303e954` and the Tahoe follow-up. The older `perf/audit-3` worktree
may have independent flight work in progress.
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

## Next steps in priority order

1. [ ] Repeat the matched cases on a physical phone and an idle desktop.
   Targets remain 60 fps desktop, 30 fps phone and full detail within 5 s.
2. [ ] Profile the mirror depth copy on mobile GPUs. Check real tile swaps
   in a streamed flight over forested cliffs. Keep the current cloud sample caps for now.
3. [ ] The [surf benchmark](bench/README.md) attributes 12–14 ms to
   antialiasing at 2× High. Repeat the isolated GPU comparison at
   the surf camera before changing `post.ts`. The temporal
   prototype improved most synthetic edges but slightly worsened the
   fastest upscaled pan. Test depth history, camera cuts, world shifts and
   motion masks for water, rain and clouds before enabling it live.
4. [ ] Extend [WebGPU parity testing](webgpu-renderer.md) to sky and water
   feeding the HDR chain.
   Compare frame time and upload stalls before deciding on migration.

## Reproduce locally

Run from the repository root with Node 24, Chrome and dependencies installed.
The last six checks run independently of the Next development server.

```sh
npm run typecheck
npm test -- --maxWorkers=2
node scripts/cloud-check.mjs /tmp/layer.png
node scripts/cloud-check.mjs /tmp/volume.png --volume
node scripts/material-check.mjs /tmp/buildings.png
node scripts/cliff-check.mjs check-out/cliff
node scripts/temporal-check.mjs
node --experimental-transform-types scripts/webgpu-post.mjs
```

The interactive comparison is local only in
`../tideline-atmosphere/check-out/Tideline.html`. Preserve it before removing
that worktree. The screenshot scripts above are tracked in Git.
