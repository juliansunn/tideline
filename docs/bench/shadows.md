# Detail shadows at distance (#36)

The two highest quality rungs add a second 2048² map with a fixed 4 km
radius, centred on the near map at refresh time. This costs ~32 MiB
for depth and colour attachments. The 1024² and 512² rungs keep one map.
Both terrain paths receive the shadows, including the horizon rings.

The outer map uses hardware comparison filtering (3.91 m per texel).
The inner map blends into it across the outer 8% of its width on each
side. The inner five-tap filter widens at grazing angles, except on
512² maps where the hardware comparison alone is used.

## Repeatable checks

Run `npm test -- tests/shadows.test.ts` for projection, culling and
refresh checks. A synthetic building 3 km from the centre misses the
1.8 km near map and lands inside full-strength far coverage. Across
six updates with camera motion, the far pass redraws once after initial
placement and moves by whole texels. A 1 km jump or a large change of
sun direction forces an immediate update. An unchanged scene draws once
in 13 updates. These checks use a stub renderer and measure no GPU time.

For frame timing, use a settled daytime Santa Cruz town view at ~1 km
AGL. Compare stationary and moving views on the same viewport and quality
rung. Check `scene.shadowSize === 2048` throughout the run, since adaptive
quality can disable the second map. Inspect distant streets for shimmer.
The map covers a finite area and cannot cast beyond loaded detail or
follow arbitrarily long clear-weather visibility.

## Santa Cruz, December 18, 2026

Chrome 159 with Metal, local Next dev server, 1200 × 750 at DPR 1.
Fixed rung 0, 36.974° N 122.026° W, 21:30 UTC, clear sky, 1× vertical
scale, camera distance 1500 m and pitch 0.73 rad. After 25 seconds,
alternate 5 seconds stationary with 5 seconds yawing from 0 to 0.2 rad,
twice. Measure requestAnimationFrame intervals. The second hold retains
the final pan angle. Main at 27c6516 and the combined coast/shadow build
both drew 21 near caster meshes. The far map drew 21 and refreshed 20
times in each pan.

| Build | View | FPS, runs 1 / 2 | p95 ms | Max ms |
| --- | --- | --- | --- | --- |
| Main | Still | 27.0 / 28.5 | 50.1 / 50.0 | 183.3 / 50.1 |
| Combined | Still | 26.5 / 27.4 | 50.1 / 50.0 | 116.7 / 150.0 |
| Main | Pan | 24.1 / 26.2 | 50.1 / 50.0 | 116.7 / 66.7 |
| Combined | Pan | 24.0 / 24.8 | 50.1 / 50.1 | 66.7 / 83.3 |

Both builds missed the 50 ms ceiling. Host load was high and the test
suite overlapped the early baseline run. These samples cannot isolate
the cost of the extra pass. Recheck frame pacing and shimmer on idle
hardware before rollout.
