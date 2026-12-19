# Santa Cruz renderer profile (#54)

Use a production build, Chrome with Metal, 1200 × 750 at DPR 1 and the
same midday town view as [the shadow benchmark](shadows.md).

```sh
npm run build && npm start -- -p 3161
# In another shell
BASE=http://localhost:3161 node scripts/bench-renderer.mjs
BASE=http://localhost:3161 MODES=auto,high,high SHOT=/tmp/town.png node scripts/bench-renderer.mjs
```

After 25 seconds of loading, each trial resets yaw, waits 1.8 seconds
and pans 0.2 radians over five seconds. FPS measures animation callbacks.
The probe counts submitted triangles, including geometry outside the
viewport. It skips one category of main-camera draws at a time on High.
The mirror trial switches off reflections. Draw omissions can change
occlusion, so the timing differences are approximate and cannot be added.

## Main d49f016, December 19

The first pass reached 28.3 FPS in Auto (rung 0) and 28.5 / 28.0 on
High. Skipping trees reached 33.4 and skipping buildings reached 33.7.
Skipping all UV grids together (terrain and water) reached 35.1.
Turning off reflections reached 29.0. High p95 was 50 ms and maximum
83.4 ms. Tree submissions varied from 4.69M to 4.26M during loading.

A second run separated water from terrain and counted auxiliary passes.
All trials reached the 60 Hz ceiling, even with the full scene. There
were no reflection draws. The shared machine showed enough variation
between runs to preclude attributing an FPS change to any one edit.

## Tree geometry

The previous mesh selection used horizontal distance only. Looking down
from a kilometre up could select the same geometry as standing beside a
tree. Include elevation above the tile, allow 40 m for canopy and terrain
uncertainty, and use the existing simpler crown above 1 m per CSS pixel.
Switch back below 0.82 m per pixel to avoid flicker. Density is unchanged.

| Build | Mode | Main tree triangles/frame | FPS | p95 ms | Max ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Main, second run | High | 4,263,000 | 60 / 60 | 16.8 / 16.7 | 16.8 / 16.8 |
| Candidate | High | 1,578,000 | 25 / 25.8 | 50.1 / 50.1 | 133.3 / 83.3 |
| Candidate | Auto, rung 2 | 1,564,000 | 27.3 | 50.1 | 66.7 |

High submitted 63% fewer tree triangles. The candidate missed the frame
budget. The screenshots captured before timing showed similar canopy
coverage, but Auto chose different rungs. Check transitions in flight,
repeat interleaved on a quiet machine and test a physical phone before
drawing conclusions about frame time or visual quality.

## Retina canvas, December 19 (perf/renderer-54b)

At 1200 × 750 and DPR 1 every build reaches the 60 Hz ceiling on this
machine. The 27–29 FPS pans come from a Retina canvas: rung 0 draws at the
device ratio (2), 3024 × 1890 here. `scripts/bench-gpu.mjs` runs the same
view and pan at 1512 × 945, DPR 2, optionally without vsync, and switches
parts off inside one session so A/B pairs share the loaded tiles.

```sh
BASE=http://localhost:3101 UNCAPPED=1 WHOLE=1 MODES=high,high:terrain,high,high:tflat,high node scripts/bench-gpu.mjs
```

Other GPU work on the shared Mac (another browser, a simulator, other
agents' benches) halved frame rates for minutes at a time, so only
neighbouring runs are compared.

The frame is fragment-bound: skipping the window ground's draws took the
uncapped p50 from 17.5 to 9.8 ms, a flat-colour ground shader to 8.3 ms.
Trees cost about 2.7 ms, buildings 3.1, MSAA 2.4, bloom 0.4, the UI and
water nothing measurable. Inside the ground shader: haze 2.5 ms, close-up
imagery 1.5–2, normals (four height reads) 1.7, shadow taps 0.8.

| Change | In-session A/B |
| --- | --- |
| Ground haze per vertex (`applyFog` is `col * T + A` for a given position) | p50 −2.5 ms quiet; screenshots match apart from moving cars |
| Buildings and trees drawn before the ground (three sorted by material id first) | −0.6 ms |
| No depth resolve of the HDR target | −0.5 ms |
| Ground slopes from a half-float texture of central differences, one read | about −6% GPU time |
| Coarse tree crowns in the shadow maps | no measurable change, dropped |

Main 99cb160 against the branch, separate production builds, sessions
interleaved, High unless noted:

| Conditions | Build | FPS | p50 ms | p95 ms | Max ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Quiet, vsync | Main | 54.2 | 16.7 | 33.3 | 33.4 |
| Quiet, vsync | Branch | 60 | 16.7 | 16.7 | 16.8 |
| Quiet, vsync, Auto | Main | 59.4 (rung 8, Lowest) | 16.7 | 16.8 | 33.4 |
| Quiet, vsync, Auto | Branch | 60 (rung 0) | 16.7 | 16.7 | 16.8 |
| Quiet, no vsync | Main (earlier run) | 50.5–56.5 | 17.5–19.7 | | |
| Quiet, no vsync | Branch | 70.5 | 14.3 | 15.8 | 17.5 |
| Contended, no vsync, 6 runs each | Main | 20.6–33 | 31–49 | 37–68 | 51–84 |
| Contended, no vsync, 6 runs each | Branch | 32.2–34.1 | 29.8–32 | 36–42 | 49–57 |

Main's governor sinks Auto to Lowest (DPR 0.6 share, no shadows or
reflections) to hold 60. Under vsync it can also stay at rung 0 and 30 FPS:
frame times quantise to 33 ms, so the cheaper rungs 1–3 show no gain and the
"steps must pay" rule undoes them. Not changed here.

Still open: about 1.5 ms of headroom at 3024 × 1890 is thin for larger
windows or external displays. Next candidates are MSAA at DPR 2 (2.4 ms, a
visible change), the close-up imagery reads and tree fill. Physical phone
verification is pending.

## Ground and detail shaders, 19 December 2026

Compared with `51e95f5` on the same Santa Cruz pan. The four-read
ground normal measurement predates #59. The desktop baseline already
samples one slope texture per pixel. These changes reduce other work.

- The finest available photo is sampled first. Full coverage skips the
  coarser photo and base image. The base uses explicit UV derivatives
  across level boundaries. Missing or black imagery still falls through.
- A streamed elevation edit updates slopes only in the affected rectangle
  plus one texel on each side. A 960 × 640 interior tile writes 617,604
  slope texels instead of 5,529,600. This saves work during streaming.
- Trees and buildings reject fully faded geometry before sampling ground
  height. The shaders skip lighting where only the photo contributes and
  skip shadow taps on surfaces where the result cannot affect the colour.
- Each wall, parapet side and rooftop box face uses four vertices and six
  indices. The main and shadow passes can reuse transformed corners.

### Image and geometry checks

At 1,500 m and 600 m camera distance, switching just the shader programs
between synchronous draws of the same scene changed 37 and 51 pixels
respectively by more than two RGB levels out of 5,715,360. I saw no change
to streets, roofs or canopy coverage. Separately, expanding the new indices
on four z14 OSM/Overture tiles reproduced every previous triangle attribute
exactly, including normals and atlas UVs. The four tiles were 2638/6378,
4932/9786, 7776/6278 and 8414/5384 with a flat 10 m test grid. Combined
building vertices fell from 1,930,851 to 1,483,209 (−23.2%). Packed arrays
including indices fell from 83.7 to 72.0 MB (−14.0%).

### Timing

Local production builds, Chrome Metal, 1512 × 945 CSS pixels, DPR 2,
vsync disabled. Two independent browsers ran the same four five-second
High pans concurrently to sustain GPU load. Both compete for one GPU,
so small differences in these runs have limited predictive value.

| Under load | FPS range | p50 ms | p95 ms | Worst ms | Frames over 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main | 35.9–36.4 | 27.5–28.3 | 44.7–47.0 | 63.2 | 7 |
| Updated | 36.3–36.7 | 27.0–27.5 | 44.3–46.0 | 55.7 | 6 |

```sh
# Run both at once for contention, then individually with MODES=auto,high,high.
BASE=http://localhost:3121 UNCAPPED=1 WHOLE=1 MODES=high,high,high,high node scripts/bench-gpu.mjs &
BASE=http://localhost:3123 UNCAPPED=1 WHOLE=1 MODES=high,high,high,high node scripts/bench-gpu.mjs &
wait
```

In separate solo runs, High was slower on the updated build. Auto picked
rung 8 at 1814 × 1134 on both builds (159.7 and 157.0 FPS respectively).

| Solo High | FPS | p50 ms | p95 ms | Worst ms |
| --- | ---: | ---: | ---: | ---: |
| Main | 70.1–71.1 | 13.9–14.2 | 16.2 | 34.1 |
| Updated | 67.4–67.8 | 14.7–14.8 | 16.7 | 35.7 |

To control for tile loading, I also swapped the ground, water, tree and
building shaders in one loaded scene, keeping the indexed geometry and
shadow passes fixed. Four High pans per version gave overlapping p50s
(14.6–14.7 ms on main, 14.5–15.0 ms updated). One updated pan had four
frames over 50 ms, including a 249.1 ms stall. Earlier intermediate builds
also had isolated 233 ms and 117 ms frames. The cause is unresolved.
The geometry savings are repeatable. Overall frame-time improvement
remains unproven and #54 stays open.

### Remaining costs

In a follow-up run, disabling close-up photos gave 11.2 ms p50 and
flattening normals gave 11.8 ms, bracketed by full draws at 12.5 and
12.9 ms. Skipping trees gave 12.2 ms and skipping buildings gave
13.3 ms, bracketed by 12.9 and 14.2 ms. The full scene drifted to
15.0 ms by the end of the run. That drift makes the building result
especially uncertain. These are diagnostic omissions only.

```sh
BASE=http://localhost:3123 UNCAPPED=1 WHOLE=1 \
  MODES=high,high:tnoclose,high:tnonormal,high,high:trees,high:buildings,high \
  node scripts/bench-gpu.mjs
```
