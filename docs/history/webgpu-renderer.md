# WebGPU rendering feasibility

Keep WebGL2 for the live viewer while measuring where frame time goes. The
[wave worker](webgpu-plan.md) already uses WebGPU for an occasional bake. A
per-frame simulation feeding the water mesh directly would give the renderer
migration a concrete benefit to test.

## Reproduce the HDR comparison

From the project root with Node 24, dependencies and Chrome installed, run

```sh
node --experimental-transform-types scripts/webgpu-post.mjs
```

The script loads the viewer’s `Post` class from `src/sim/post.ts` in Chrome
and compares it with fullscreen WGSL passes. Both use identical 128 × 73
half-float inputs. The odd height exercises rounding at each downsample.
Two controls disable bloom or supply it directly. Two more cases build
the full five-level pyramid with a highlight threshold and additive
upsampling before tone mapping and dithering. One sweeps through the
knee, negative channels and extreme highlights. The other places sparse
glints on a dark field and checks that light reaches neighbouring pixels.

Chrome 159 on Apple M5 matched all 37,376 RGB pixels exactly in the final
8-bit output. The comparison allows a maximum channel error of one step
and a mean below 0.1 for rounding. Each API uses its native row order.
The check requires a WebGPU adapter and covers finite inputs. It compares final pixels only.

## Daylight sky and water replay

```sh
node --experimental-transform-types scripts/webgpu-post.mjs --coast
```

This runs the viewer’s `SKY_FS`, `aerialOcean` and `Post` against a
[WGSL daylight port](../../scripts/webgpu-coast.wgsl). Both render at 960 × 540
with single-sample half-float colour, five bloom levels, tone mapping and
dithering. Each backend keeps the scene and post passes on one device.
A five-second path travels 30 m horizontally over a synthetic shelf at 13 m
altitude, panning across a low sun. The two backends share the same weather,
noise lattice, camera and shallow-water mask. The sun disc, cloud drift,
sky reflection, ripples and wind-dependent glitter are active. Both use
texture noise for clouds and water. Lighting stays fixed as WGSL constants
and GLSL uniforms.

See `check-out/webgpu/` for eight matched PNGs and `results.json`. Four
captures include the start, midpoint before and after a 256 × 256 RGBA8
patch, and end. The hard edge in the water marks the patch boundary.
The replay checks that the update changed the image and compares sky and
water separately with the same thresholds as above. Use `FRAMES=0` for
captures only.

### Desktop measurements

Chrome 159 on Apple M5, 2026-12-18. After 12 warmup poses, the replay
interleaves 100 poses per condition and varies the order. Each frame ends
with a one-pixel readback to limit queue depth. Times in milliseconds
include CPU encoding and browser synchronization. WebGL uses synchronous
`readPixels`, WebGPU uses an asynchronous buffer map. Upload calls measure
CPU time in `texSubImage2D` or `writeTexture` including texture binding,
where applicable. The patched frames include GPU work from the upload.

| Measurement (ms) | WebGL2 p50 | WebGL2 p95 | WebGPU p50 | WebGPU p95 |
| --- | ---: | ---: | ---: | ---: |
| Frame without patch | 4.135 | 14.495 | 4.905 | 13.780 |
| Frame with patch | 6.050 | 13.920 | 4.205 | 13.910 |
| CPU upload call only | 0.045 | 0.080 | 0.180 | 0.315 |

Across 2,073,600 final pixels the maximum channel error was one step.
Mean absolute error stayed below 0.00003 steps in each region. Patched
frame p95 was almost identical. The ordering of median times changed with
the patch, and WebGPU spent longer in the upload call. This single run
gives no clear reason to change the live renderer.

The benchmark excludes presentation, real terrain streaming, nearshore
breakers, planar reflections, night lighting and MSAA. It cannot predict
live viewer frame rate or mobile performance.

## What still needs engineering

- Twelve modules in `src/sim` construct `RawShaderMaterial` at revision
  `1d0f72c`. A renderer change needs a shader strategy for all of them,
  including the shadow pass that reuses other materials' vertex shaders.
- `scene.ts` uses GL texture formats, pixel storage state and partial uploads
  for streamed elevation, imagery and masks. Preserve dirty rectangles and
  measure upload stalls before replacing that path.
- Keep the entire HDR chain on one device. The script reads pixels to compare
  outputs offline. Copying a full frame through the CPU every tick would add
  synchronization and bandwidth costs.

Next, repeat the comparison on phone hardware and profile the real
streaming upload path under load. Keep the WebGL2 viewer until a complete
scene shows a measured benefit and retain it on devices without WebGPU.
