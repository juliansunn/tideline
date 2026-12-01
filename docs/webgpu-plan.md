# WebGPU waves: plan (draft, 2026-11-27)

## Why
Waves are drawn from a baked refraction field: the CPU worker solves where
crests travel (fast marching) for each swell, and the shader does shoaling and
breaking live. Bake cost per swell on real terrain (Santa Cruz, M5, Chrome):

| grid | CPU (worker) | GPU (spike) |
|---|---|---|
| 480×320 | 36–40 ms | 8–10 ms |
| 720×480 (explore today) | 82–85 ms | 18–22 ms |
| 1440×960 (2× detail) | 339–370 ms | 105–124 ms |

(An earlier synthetic test put the CPU at 372 s for 1440×960; that was an
artefact of the synthetic terrain, real terrain is ~0.35 s.)

## Approach: compute first, renderer later
The WebGL renderer and all shaders stay. A separate WebGPU device does the
bakes and hands fields back to the existing textures. No WebGPU = today's
worker path (fallback, unchanged).

### Step 0: spike (go/no-go) — done 2026-11-28
- `src/sim/gpu/`: WGSL port of every step of `bakeWaveField`. The eikonal
  solve and ray-tube transport use tiled relaxation (32×32 tiles iterate in
  workgroup memory; only tiles next to a change run again), all in one GPU
  submission with a single readback.
- Matches the CPU: phase within 0.0004 rad (p95), direction within 0.5°,
  Kr within 0.007. On flat bottom both are exact.
- Fixed on the way: float32 cancellation in the quadratic update (solve
  relative to the smaller neighbour), and per-check readbacks costing more
  than the work.
- M5: 18–22 ms per swell at 720×480 (target <=20): met, borderline. 3.5–4.5×
  faster than the CPU; 3× at 1440×960.
- Phone: not measured yet. Test page: `/dev/gpubake` (local and preview
  deploys only).

### Step 1: GPU refraction bake — done 2026-11-28
- Runs inside the wave worker (WebGPU works in workers); CPU bake is the
  fallback when WebGPU is missing or fails. `?cpubake` forces the CPU.
- Phone (user's, 720×480): 44–49 ms per swell (target <=80 ms).
- In the app, all swells: Santa Cruz 27 ms (CPU 89), Mavericks 29 ms (CPU 139).
  Peaks identical: Steamer Lane, Mitchell's Cove, Harbor; Mavericks ~175 m.
- With the GPU, re-bakes trigger on half the tide/swell change (smoother).
- 2× finer grid: done 2026-12-01 when WebGPU is available (desktop explore
  1440×960, regions factor 1). Window shifts offset the wave textures instead
  of re-uploading them, so the shift frame stays ~40-70 ms. Bakes 80-200 ms
  per swell (async, in the worker). `?coarse` forces the old grid.

Original step 1 plan:
- `src/sim/gpu/`: device setup, WGSL kernels, readback into the wave textures.
- Same output format as `bakeWaveField`; tests compare GPU vs CPU fields.
- Gains: wave patterns follow tide/swell changes live while scrubbing; explore
  grid 2× finer (factor 2); every swell partition, not just 3.
- Done: peaks still land on Steamer Lane / Mitchell's Cove / Harbor and within
  ~250 m of Mavericks; `npm run check` passes; fps unchanged; fallback works
  with WebGPU disabled.

### Step 2: shoreline impact — done 2026-11-28 (in the worker, not the GPU)
- The surf-peak search runs in the wave worker on its copy of the baked
  fields: main-thread cost per frame 0.1 ms (was ~23 ms spikes). Fast enough
  on the CPU there, so no GPU kernel was needed.
- Local runup: the worker turns shoreline breaking heights into a runup
  multiplier sqrt(H / median) (clamped 0.4-1.8, spread ~150 m), and the flood
  pushes swash to each stretch's own height (highest first; each cell also
  capped at its own place's height so swash doesn't run sideways). Santa
  Cruz, 4.5 m / 16 s storm: swash area on the exposed west cliffs 1.3-2.4×
  larger, sheltered Main Beach 20% smaller. `?flatrunup` shows the old
  uniform runup.
- Limits: HUD runup number and "water reaches" text are still the typical
  (uniform) value; the probe doesn't show the local value yet.
- 2026-12-01: swash on the beach now reaches each stretch's own runup (the
  flood mask's G channel carries the local multiplier); the 2D storm map
  colours shore by local runup (Stockdon on each segment's surf height).
  Fixed Stockdon's swash term (was sqrt(sqrt(H0 L0)·…), under-predicting
  runup ~2×).

Original step 2 plan:
- One kernel per bake: wave height, breaking, setup and runup at every
  shoreline cell; replaces the main-thread surf-peak search.
- New 3D overlay: where waves + surge reach land (storm impact), surf quality
  along the shore. Serves the "where's good / what gets hit" goal directly.

### Step 3 (decision point, not committed): WebGPURenderer
- Only needed for a per-frame GPU wave simulation (true breaking, rips,
  set-up in real time), since that can't round-trip through the CPU.
- Means porting ~750 lines of GLSL to TSL (three 0.187 has WebGPURenderer
  with a WebGL2 fallback). Largest and riskiest piece; decide after 1-2 ship.

## Risks
- Parallel eikonal solver differs numerically from fast marching: guard with
  CPU-vs-GPU field tests and the known-break checks.
- Readback adds 1-3 frames of latency per bake (fine for bakes, not per frame).
- Phone GPUs and browsers without WebGPU: feature-detect, keep the CPU path.

## Rough size
Step 0: ~half a day. Step 1: 1-2 days. Step 2: 1-2 days. Step 3: several days.
Milestone commit after each step.
