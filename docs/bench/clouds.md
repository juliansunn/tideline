# Forecast cloud checks · 2026-12-17

Chrome 159, Apple M5, ANGLE Metal, Next dev, streaming viewer at Santa Cruz.
High quality, true terrain scale, paused simulation, fixed tide and swell.
Each case uses the same 5 × 5 forecast and camera path for both shaders.
Clear hides both meshes. The storm has 96% cover and 6 mm/h rain. Flight
climbs from 1 to 3 km through 58% cover. The coastal view checks that the
planar reflection was active. Live terrain, town data and traffic can vary.

Run the first command in a separate terminal, then the others from the same tree.

```sh
npm run dev -- --hostname 127.0.0.1 --port 3197
export BASE=http://127.0.0.1:3197
node scripts/cloud-bench.mjs check-out/cloud
node scripts/cloud-bench.mjs check-out/proxy --proxy
node scripts/town-materials.mjs check-out/market
node scripts/cloud-check.mjs check-out/cloud/grid.png --volume --cost
node scripts/cloud-check.mjs check-out/cloud/peaks.png --volume --peaks
```

## Frame delivery

The benchmark alternates layer, volume, volume, layer. Each block warms
for 15 frames and records 60 animation frame intervals. Screenshots and
switches are outside the measurement. Each cell shows p95 in ms / intervals
strictly over 50 ms out of 120. The proxy uses a 390 × 844 viewport at 2×
and Chrome's 4× CPU slowdown. It still uses the laptop GPU.

### Baseline at 565c6d3

| Scene | 1280 × 720 layer | Volume | Proxy layer | Volume |
|---|---:|---:|---:|---:|
| Clear | 83.3 / 16 | 50 / 5 | 33.4 / 4 | 33.4 / 3 |
| Storm | 66.6 / 10 | 66.6 / 13 | 33.3 / 2 | 33.3 / 2 |
| Flight | 33.4 / 1 | 33.4 / 1 | 33.4 / 5 | 33.4 / 3 |
| Reflection | 33.3 / 0 | 33.3 / 0 | 66.8 / 11 | 66.7 / 11 |

The clear control alone varied by 33 ms on desktop. The detail queue
didn't settle within the 30 s observation window. Streaming and other
work on the laptop make these runs unsuitable for attributing small
differences to the shader. Keep volume opt-in. Test on a physical phone
and repeat on an idle machine before deciding whether to change defaults.

### Filtered volume and unchanged layer

| Scene | 1280 × 720 layer | Volume | Proxy layer | Volume |
|---|---:|---:|---:|---:|
| Clear | 116.6 / 31 | 116.6 / 34 | 283.3 / 51 | 183.3 / 52 |
| Storm | 66.7 / 15 | 83.3 / 16 | 133.4 / 37 | 116.7 / 36 |
| Flight | 116.7 / 45 | 66.7 / 35 | 116.7 / 36 | 83.3 / 51 |
| Reflection | 66.8 / 39 | 83.3 / 49 | 150 / 49 | 150 / 47 |

The desktop rerun coincided with high system load. Even the clear control
reached 116.6 ms p95 in both modes. Neither the desktop frame target nor
the 5 s town target was demonstrated. The initial run froze the wind clock
at setup and the rerun reset it to zero. For exact alignment use the fixed
weather grid screenshots from the isolated check.

## Streamed materials

Market Street near the Embarcadero, San Francisco. A 5 m eye shows the
mullions, dark street reflections and distinct lit rooms. Low sun warms
the façades. No strong specular glint from this direction. At 430 m the
wet roof response is subtle against the aerial textures. The wet shot keeps
the light and cloud cover fixed, sets 6 mm/h rain and hides the falling
streaks. Haze still changes with rain. At 1.1 km the night window grids
blend into the city lights. Check oblique motion for aliasing separately.

## Isolated rendering before depth clipping

The initial canvas test drew a 960 × 540 sky at 58% cover. Median ms per
draw over nine rotating bursts of eight frames, with synchronous one-pixel
readback at the boundaries. Includes browser and driver overhead. Excludes
terrain, HDR, presentation, forecast upload, switching and shader compilation.

| Eye | Sky alone | Shaded layer + sky | Volume + sky |
|---|---:|---:|---:|
| 50 m | 0.42 | 0.60 | 1.58 |
| 1,950 m | 0.50 | 0.68 | 2.56 |

## Horizon stability before depth clipping

A one-pixel off-axis pan reuses the same rays. Compare the green channel
after alignment over 479 × 85 pixels near the horizon. RMS is in 8-bit
levels. Spikes count differences above eight levels. This isolates sampling
noise with fixed weather. It cannot detect every band or change in motion.

| Eye | Original RMS | Filtered RMS | Original spikes | Filtered spikes |
|---|---:|---:|---:|---:|
| 50 m | 2.83 | 0.45 | 1,166 | 0 |
| 1,390 m | 5.95 | 0.66 | 3,665 | 0 |
| 1,950 m | 5.42 | 0.59 | 2,942 | 0 |
| 2,750 m | 5.24 | 0.86 | 2,888 | 0 |

Small jitter alone exposed horizontal bands. The revised march anchors
grazing samples to the eye when close to the deck and to the layer entry
when far outside. Long intervals lose fine noise in both density and shadow.
The 24 main and 10 reflection sample caps stay unchanged. The synthetic
summit initially showed a hard transition where the first contributing sample
passes behind the peak. A single depth test cannot split that ray.

## Terrain depth and flight follow-up

In the main HDR view, copy the opaque depth just before drawing the
experimental volume. Reconstruct the surface distance along each ray and
truncate the last step. This preserves clouds in front of the peak while
removing contributions behind it. The shadow, direct canvas and mirror
paths need no copy. The mirror and direct canvas retain first-hit depth.
Three r187's internal framebuffer handles distinguish the MSAA draw buffer
from its resolved texture. Recheck this on upgrades and on mobile hardware.

```sh
node scripts/cloud-check.mjs check-out/peak-single.png --volume --peaks --cost
node scripts/cloud-check.mjs check-out/peak-msaa.png --volume --peaks --cost --msaa
```

The peak fixture shows a gradual transition at the lower slopes and summit.
A wall 10, 80, 200 and 600 m into dense cloud returned green channel values
22, 55, 88 and 117 with both sample settings. The test requires strictly
increasing values. The current cost check rotates four modes on a 960 × 540
RGBA8 target. Median ms per draw, including the sky and one readback per
eight draws. The first-hit column disables the depth copy on the same shader.

| Samples | Eye | Layer | First hit | Clipped volume |
|---|---:|---:|---:|---:|
| Single | 50 m | 0.41 | 0.78 | 1.80 |
| Single | 1,950 m | 0.35 | 1.88 | 2.96 |
| 4× MSAA | 50 m | 0.70 | 2.23 | 2.41 |
| 4× MSAA | 1,950 m | 0.60 | 2.55 | 3.10 |

The revised spacing puts more samples close to the eye and keeps them stable
over a wider range of angles. Horizontal bands decreased in the flight
captures. Some broad bands remain above the deck, and fine detail looks
softer. Aligned pan RMS at 50, 1,390, 1,950 and 2,750 m was 0.45, 0.72,
0.64 and 0.81 respectively. One spike at 2,750 m across all four views.

Desktop viewer rerun, same 120 intervals per mode, p95 ms / stalls over 50 ms.
Town detail again exceeded the 30 s wait. No physical phone connected.

| Scene | Layer | Clipped volume |
|---|---:|---:|
| Clear | 83.3 / 15 | 100 / 20 |
| Storm | 50 / 3 | 50 / 2 |
| Flight | 50.1 / 9 | 50.1 / 9 |
| Reflection | 50 / 4 | 66.6 / 16 |

## Lake and street motion

Local `check-out/motion.html` compares 25 frames per turn at 800 × 448
in Chrome. The fixtures use the viewer shaders, a 48° vertical field of
view, and synthetic geometry. The camera turns 5.16° across each sequence.
The street camera also moves 6 m. These are visual comparisons. The earlier
timings predate the new mirror depth copy and material work.

The lake fixture shows the actual half-float reflection target upright
before ripple distortion, with the eye 340 m above the lake. At 1,100 m
the old depth test cut a jagged line across reflected peaks. At 1,950 m
the mirrored eye included cloud below water. At 2,850 m the whole deck
should be hidden, but it still appeared in the mirror. The new sky rays
use the horizontal and vertical projection scales so the tilted far plane
can no longer flip the sky. Each cloud interval only contributes between
the water plane and opaque depth. Separate targets avoid reallocating on
every switch between main and mirror. Reflections still use ten steps.

At 3,000 m the hard bands across the underside of the deck softened.
Some streaks remain near the mirror horizon. The direct canvas still
uses first-hit depth. Volume stays optional pending device measurements.

At 8° sun elevation, the glint spans several windows. The finer frames
fade while the floor pattern persists. In the night sequence, distant
rooms average together along each row. Static comparisons use a low
sun over intertidal sand and matched dry and 6 mm/h views of a cliff
and two tree shapes. Fine highlights fade at distance. The fixtures
exclude streaming, the final HDR pass and traffic.

## Streamed Lake Tahoe

Run against local Next dev. Open the generated `index.html` to compare
the final rippled water with sky-only reflections or MSAA enabled.

```sh
BASE=http://127.0.0.1:3197 node scripts/lake-bench.mjs check-out/tahoe-light
```

Chrome 159 on M5 Metal, fixed High, 640 × 360 CSS at 2×, 22% low cloud,
experimental volume, frozen waves and wind clock. From 42 m above water
at 38.966, −120.070, the mirror plane at 1,897.554 m matched the drawn
terrain at the target within 3 mm. The mountain and tree line appear in
the reflection and disappear in the sky-only control. MSAA softened the
ridge edges. A few bright seams remain near shore. At 45% cloud cover
the camera was in dense fog, obscuring most of the terrain.

Initially the viewer was still waiting for the terrain sketch after
120 s. The stream now starts its global fallback after 1.5 s if the
coastal grid is pending. Full simulation tiles still follow the usual
loading path. The first view and weather grid were both ready at 10.3 s
on the 22% run. Streaming was still active after another 30 s.

Each block warms 15 frames then records 60 animation frame intervals.
The drawing buffer stayed at 1,280 × 720. Bloom stayed enabled.

| Requested MSAA | Median ms | p95 ms | Intervals over 50 ms | Streaming events |
|---|---:|---:|---:|---:|
| 2× | 33.4 | 116.7 | 17 | 9 |
| Off | 33.3 | 99.9 | 13 | 9 |
| Off | 33.3 | 116.6 | 15 | 11 |
| 2× | 16.7 | 116.7 | 9 | 8 |

The machine was busy and every block included streaming activity.
These intervals include presentation and scheduling. They cannot
isolate the GPU cost of MSAA or the mirror depth copy.

## Tahoe GPU timing

```sh
BASE=http://127.0.0.1:3197 node scripts/lake-bench.mjs check-out/gpu --gpu
```

Chrome 159, M5 Metal, same High Tahoe view as above. Each run replays one
streamed snapshot synchronously in 40 rotating, reversed groups. No new
tiles can land between draws. WebGL2 elapsed queries include the HDR scene
and its resolve at 1280 × 720 or the complete mirror draw at 480 × 270.
They exclude postprocessing, presentation and the one-pixel target read
after each query. Reading the target keeps the queue short. A canvas read
left overlapping timings on this machine. Discard runs with GL errors,
clock discontinuities or summed durations exceeding wall time by over 5%.

Median paired differences in ms, with the middle 50% in parentheses.
Each comparison changes one setting. The mirror control reuses the same
depth texture on a fixed scene, preserving the clipped cloud rays.

| Cost | Run 1 | Run 2 |
|---|---:|---:|
| 2× MSAA vs single sample | 1.30 (0.42 to 2.19) | 1.39 (−0.64 to 2.29) |
| Resolving and storing MSAA depth vs colour only | 0.31 (−1.34 to 1.30) | −0.90 (−3.37 to 1.50) |
| Mirror depth copy vs reuse | −0.11 (−1.09 to 0.74) | 1.03 (−1.01 to 3.32) |

The half-float colour buffers matched bit for bit when skipping the final
depth resolve. Both depth comparisons changed sign. Keep the live settings.
These measurements cover a lake with experimental clouds, not the surf
benchmark. The two snapshots had different terrain detail (z17 and z15).
The second run included the cliff lighting change. Compare within each run.
An earlier startup emitted a GL program error under heavy load. It did
not recur during tracing or either recorded run. The cause is unresolved.

The desktop Santa Cruz rerun also ran under load. Town detail exceeded
30 s again. Layer / volume p95 in ms was 100 / 83.4 clear, 49.9 / 50
storm, 116.7 / 83.4 flight and 99.9 / 83.3 reflection. Repeat on an idle
desktop and a physical phone before comparing frame budgets.

## Cliff and canopy transitions

```sh
node scripts/cliff-check.mjs check-out/cliff
```

The fixture holds the sloping mesh fixed and pans one pixel per frame to
isolate changes in lighting. It uses the streamed land fragment shader
with synthetic height maps. Values are RMS differences in the 8-bit green
channel after alignment. The first comparison uses the same camera.

| Previous elevation grid | Instant swap | First blended frame | Largest step during pan |
|---|---:|---:|---:|
| Parent (2× spacing) | 12.47 | 0.003 | 0.65 |
| Ancestor (4× spacing) | 29.59 | 0.000 | 1.45 |

Rock coverage and shading now follow the 0.6 s arrival fade. The extra
height samples apply only while a tile arrives with different elevation
data. A second pass writes 60 frames with two tree shapes. Nearby trees
now pick up lighting as the crown grows. Previously the full-size crown
still looked flat halfway through its one-second fade. Check a streamed
flight separately for geometry, photo replacement and tree placement.

## Production recheck

On 2026-12-18 Chrome 159 used the Apple M5 Metal renderer. The runs
used the forecast, cameras and 120 intervals per cell described above.
The desktop and CPU proxy ran separately against a production build.
Both used the laptop GPU. Each cell gives achieved fps / p95 interval
in ms. FPS uses elapsed time across all sampled frames.

| Scene | Desktop layer | Desktop volume | CPU proxy layer | CPU proxy volume |
|---|---:|---:|---:|---:|
| clear | 28.5 / 66.6 | 28.8 / 66.6 | 31.9 / 83.2 | 44.2 / 33.4 |
| storm | 30.4 / 66.6 | 26.8 / 66.7 | 35.3 / 50.1 | 31.4 / 50.1 |
| flight | 29.4 / 50 | 26.8 / 50.1 | 43.1 / 49.9 | 39.3 / 50 |
| reflection | 27.4 / 66.7 | 26.2 / 66.7 | 30.4 / 66.7 | 27.2 / 66.6 |

Both runs used `b21a32a`. The desktop missed 60 fps. The CPU proxy
showed its first town tile at 5.98 s. After 34.72 s, 11 initial full
tiles had appeared and 14 were missing, with zero builds pending and
zero failed builds. Neither run reached full detail within the observation
window. The proxy uses a different drawing buffer and cannot establish
the physical phone result.

A separate desktop run with mapped traffic enabled (`7b97a9e`) showed its first
town tile at 4.73 s. At 33.84 s all 21 requested full tiles had appeared.
All 28 missing tiles had at least one unavailable ground probe. There were
no pending builds or failures. The streamed terrain sampler reports
only surfaces drawn in the current frame, whereas the detail block
extends behind the camera. This can prevent the full block from ever
settling. A missing tile count alone cannot establish a visible gap.
Frame rates ranged from 26.6 to 40.5 fps across the eight cases.
Other desktop apps were active, so these runs do not establish an idle
baseline.

For a physical phone use the [Android connection steps](flight.md#physical-android).
Run this command while USB forwarding is active, leaving Chrome in front.

```sh
CDP=http://127.0.0.1:9222 BASE=http://localhost:3000 node scripts/cloud-bench.mjs check-out/cloud-phone
```

The script records native viewport, pixel ratio, buffer, renderer, frame
intervals, first town tile, pending work and missing ground. The desktop
and proxy commands above still work. Keep GPU timing runs separate.
