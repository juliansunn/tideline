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
The check requires a WebGPU adapter and covers finite inputs. Intermediate
half-float buffers, scene rendering, presentation, frame time and upload
stalls remain unmeasured.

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

For the next experiment, replay one fixed coastal camera path with water and
sky feeding a complete HDR chain on one GPU device. Compare matched screenshots,
p95 frame times and upload stalls against WebGL2 at identical resolution and
quality on desktop and phone. Retain the current renderer on devices without
WebGPU.
