# Antialiasing in heavy surf · 2026-12-18

Keep the live MSAA settings. Disabling MSAA saved about 10 ms per main pass
at this camera. Skipping only the final depth resolve preserved every HDR
colour bit, but its timing difference changed sign between runs.

## Santa Cruz replay

Run against a production server with Chrome installed.

```sh
BASE=http://localhost:3000 node scripts/surf-gpu.mjs check-out/surf
BASE=http://localhost:3000 MODE=stream node scripts/surf-gpu.mjs check-out/surf-stream
```

Chrome 159, Apple M5 Metal, fixed High, 1024 × 640 viewport at 2×,
2048 × 1280 HDR buffer, two hardware samples. The beach camera from
`trough-check.mjs` looks toward 36.9625, −122.012 from 51.65 m above
zero. Swell is 6 m at 18 s from 200°, 5.1 m after shelter. Both runs
replayed the same Santa Cruz survey. Other terrain and imagery can arrive
at different times. Compare settings within a row.

Each run freezes the scene for 36 rotating and reversed groups. Elapsed GPU
queries measure the main HDR pass and resolve. A one-pixel read drains
the target after each draw, outside the query. Bloom, mirror rendering
and presentation are excluded. The output directory contains the scene
screenshot and raw timings. Use FRAMES to change the group count.

Median GPU times in ms. Paired deltas show median and middle 50%.

| Viewer | Single | MSAA | MSAA colour only | MSAA − single | MSAA − colour only |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 46.43 | 55.58 | 55.61 | 9.53 (2.21 to 15.64) | 0.45 (−9.42 to 5.27) |
| Stream | 40.97 | 51.10 | 51.83 | 9.71 (0.55 to 19.39) | −3.11 (−8.38 to 4.03) |

Even the single-sample main pass alone exceeds the desktop 16.7 ms budget.

## Temporal history

`node scripts/temporal-check.mjs` runs offline in WebGL2. At 100% and 75%
input resolution, revealing 512 previously occluded pixels produced zero
residual error. A simulated cut or world shift moves the edge at unchanged
depth. Resetting history on either event reduced peak error from 0.875 to 0.

The new mask test draws synthetic transparent shapes without depth writes
and compares newly covered and revealed pixels with a fresh frame. The
mask rejects current covered pixels and tags them in history so a later
frame also rejects their colour. Peak error fell from 0.70 for a rain
streak, 0.31 for a cloud and 0.57 for a water band to below 0.000004 for
each. These tests use a black-to-white range of 0 to 1.

Keep the prototype offline. The fastest upscaled pan (1.2 pixels per
frame at 75% input) still had 0.311 pixels of error per scanline versus
0.307 with bilinear sampling. The live renderer still needs masks from the
actual water, cloud and rain shaders, cut and origin-change signals, and
a measured comparison of motion quality and GPU cost.
