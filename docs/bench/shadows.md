# Detail shadows at distance (#36)

High (rung 0) adds a 1024² depth map on a 4 km radius around the near
map's centre. The extra depth and colour attachments cost about 8 MiB,
down from 32 MiB in the 2048² prototype. The first automatic quality
downgrade releases this map while keeping the 2048² near map. The
512² rungs still use hardware comparison alone. The window, horizon
rings and quadtree terrain receive shadows.

At 7.81 m per distant texel, hardware comparison provides soft edges.
The near map blends into it across the outer 8% of its width on each
side. The near five-tap filter widens at grazing angles. The range
depends on loaded detail and light direction. Very clear weather can
leave the haze line beyond the last available casters.

Slow pans check the near map every third frame and the distant one
every twelfth on separate frames. A 96 m shift in eye or centre,
a 0.25° change in sun direction, changes to terrain or casters can
refresh the distant map. Small changes to the clipmap around the eye
alone do not. Large centre jumps or rapid sun movement bypass the delay.

## Reproduce

Run `npm test -- tests/shadows.test.ts` for coverage at 3 km, whole-texel
projection snapping, cache invalidation and scheduling. The tests use a
stub renderer. For actual frame times, build each checkout separately,
start each with `npm start -- -p PORT`, then run the following from the
checkout containing the benchmark.

```sh
BASELINE=1 BASE=http://localhost:3160 node scripts/bench-shadows.mjs
BASE=http://localhost:3161 node scripts/bench-shadows.mjs
```

The second run also checks that dropping to rungs 1 and 8 releases
the far map and returning to 0 restores it. Set SHOT to a JPEG path
to capture the initial view.

## Santa Cruz, December 19, 2026

Chrome 159 with Metal, local production builds, 1200 × 750 at DPR 1.
Fixed rung 0, 36.974° N 122.026° W, 21:30 UTC, clear sky, 1× vertical
scale, camera distance 1500 m and pitch 0.73 rad (about 1 km high).
After 25 seconds, alternate 5 seconds stationary with 5 seconds yawing
from 0 to 0.2 rad, twice. Measure requestAnimationFrame intervals.
The second hold retains the final pan angle.

| Build | View | FPS, runs 1 / 2 | p95 ms | Max ms | Near draws | Far draws |
| --- | --- | --- | --- | --- | --- | --- |
| Main 8b5feae | Still | 30.7 / 29.7 | 50 / 50 | 100 / 66.7 | 0 / 0 | 0 / 0 |
| Main 8b5feae | Pan | 26.2 / 25.9 | 50 / 50.1 | 66.6 / 83.4 | 131 / 129 | 0 / 0 |
| Cached | Still | 31.1 / 29.3 | 50 / 50.1 | 50.1 / 66.7 | 0 / 1 | 0 / 0 |
| Cached | Pan | 26.8 / 28.7 | 50.1 / 50 | 133.3 / 66.7 | 45 / 48 | 2 / 2 |
| Cached build, shadows off | Pan | 30.7 / 31.9 | 50.1 / 50 | 66.8 / 66.7 | 0 / 0 | 0 / 0 |

Set `CONTROL=1` for the two additional pans with shadows disabled.
The two maps never drew together in the timed samples. Ignoring small
tree density changes until the eye moves 96 m reduced far redraws from
12 to 2 in each pan. The quality transitions 0 → 1 → 8 → 0 passed.

The 60 FPS desktop and 50 ms maximum targets remain unmet, including
with shadows disabled. The 133 ms outlier warrants investigation.
Runs were sequential on a shared Mac with variable background load.
The counts establish fewer shadow draws. More samples would be needed
to attribute the timing differences. The visual check covered desktop
screenshots. Motion shimmer and physical phone performance remain unverified.
