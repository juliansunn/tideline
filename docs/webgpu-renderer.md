# WebGPU rendering feasibility

Keep WebGL2 for the live viewer while measuring where frame time goes. The
[wave worker](webgpu-plan.md) already uses WebGPU for an occasional bake. A
per-frame simulation feeding the water mesh directly would give the renderer
migration a concrete benefit to test.

## Reproduce the final-pass check

From the project root with Node 24, dependencies and Chrome installed, run

```sh
node --experimental-transform-types scripts/webgpu-post.mjs
```

The script runs the actual final fragment shader from `src/sim/post.ts` on
WebGL2 and a fullscreen WGSL triangle on WebGPU. Both sample the same 64 × 32
half-float HDR texture and half-resolution bloom texture. Inputs sweep through
the tone mapping knee, bright colored highlights and negative channels. Both
passes blend bloom, compress highlights and dither the 8-bit result.

On Apple hardware in local Chrome, all 4,096 pixels matched exactly in RGB
across bloom strengths 0 and 0.12. The check allows a maximum channel error of
one 8-bit step and a mean below 0.1 to accommodate rounding. It requires a
WebGPU adapter and compares finite synthetic inputs in each API's native row
order. It excludes invalid floats, bloom pyramid generation, canvas presentation,
frame timing and the rest of the scene.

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
