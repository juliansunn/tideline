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

## Terrain outside the flood mask, 20 December 2026

Profiled the same 5 s Santa Cruz pan at 1512 × 945 and DPR 2 in a
production build of `ac13fd8`. Under load, uncapped High took
23.2–23.6 ms p50. Skipping terrain draws reached 14.5 ms, skipping
trees 19.7 ms, skipping buildings 21.8 ms and disabling MSAA 20.2 ms.
These are separate omissions and change occlusion. They point to terrain
as the first place to look. Auto with vsync reached 60 FPS on rung 6,
with a 16.8 ms maximum. Fixed High reached 36.9 and 40.7 FPS and had
six intervals over 50 ms across the two pans.

The new terrain program compiles out shoreline shading when neither a
lake nor a nonzero flood texel can contribute. The flood worker includes
a 32 × 32 cell occupancy index (5,400 bytes at 2880 × 1920) with each
mask. Both channels count, including intertidal and swash-only cells.
Queries expand two cells for filtering. Unreachable low ground still gets
its elevation-based shading. Tile fades, shadows, AA and imagery are unchanged.

For an in-session control, `high:allshore` selects the old shader on dry
blocks, sharing the camera path, loaded tiles and quality settings.
`NATIVE=1` leaves Chrome's extension defaults and Auto's GPU timer alone.
The benchmark waits for all nine terrain tiles to avoid timing an empty
ocean when tile downloads fail.

```sh
BASE=http://localhost:3187 LOAD_MS=19000 NATIVE=1 MODES=auto,high:allshore,high,high,high:allshore node scripts/bench-gpu.mjs
BASE=http://localhost:3187 LOAD_MS=15000 NATIVE=1 PHONE=1 MODES=auto,high node scripts/bench-gpu.mjs
```

On `afac4b0` with the optimization, I compared synchronous High renders
of the same loaded scene. I changed just the visible upland materials to
their shoreline equivalents and read back both postprocessed frames. All
5,715,360 pixels matched in each view. The views used pitch 0.73,
distance 1500 m at yaw 0, 0.2 and π, and distance 600 m at yaw 0. Between
19 and 30 visible blocks used the new program per view.

Matched production pans on the shared Mac with vsync, after the rebase
on `afac4b0`, in trial order. The 1-minute load average exceeded 65 during
these measurements. I discarded an earlier session that included a 14 s
stall during severe host contention.

| Mode | FPS | p50 ms | p95 ms | Worst ms | Over 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Auto, ended on rung 5 | 52.4 | 16.7 | 33.4 | 133.4 | 1 |
| High, allshore | 35.0 | 33.3 | 33.4 | 116.7 | 3 |
| High | 35.3 | 33.3 | 33.4 | 133.2 | 2 |
| High | 35.9 | 33.3 | 33.4 | 116.6 | 1 |
| High, allshore | 34.7 | 33.3 | 33.4 | 33.5 | 0 |

Each High pair had three frames over 50 ms. The small FPS difference
does not establish an improvement in frame time. The 50 ms target
remains open.

The touch viewport (390 × 844, DPR 3, renderer capped at 2) ran Auto
at 60 FPS, maximum 16.8 ms, and High at 59.4 FPS, maximum 50.0 ms.
Both recorded zero intervals over 50 ms. This used the desktop GPU.
Physical phone verification is still pending.

### Auto overload response

After the measurements above, I changed the emergency decision to
check ten recent frames so an abrupt overload stays visible in
an otherwise fast window. Three steady frames over 50 ms within that
sample and two seconds can now trigger the usual descent of up to two
rungs. This lets rung 0 drop Retina MSAA on the first decision. The
same cost, cooldown, backoff and rollback rules apply to ordinary and
emergency decisions.

In the governor test, after 105 easy frames a burst of expensive
70 ms frames triggers rung 2 on the third. Occasional spikes and cheap
drawing with long intervals do not trigger it. Constant 70 ms frames
that never improve return to rung 0. These are synthetic tests.
The change does not prevent isolated stalls and needs new Auto
measurements under controlled load.

### Integrated run with boats and sea-floor rendering

With the revised governor, on the same Santa Cruz path after 22 seconds of
warmup, the shared Mac recorded the following results. The one-minute
system load average reached 74. The run verifies overload handling under
contention. Isolated stalls still exceed the target.

| Mode | Buffer | FPS | p95 ms | Worst ms | Over 50 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Auto, ended on rung 6 | 1874 × 1171 | 54.6 | 33.3 | 83.4 | 1 |
| High | 3024 × 1890 | 36.3 | 33.4 | 100.0 | 1 |

An earlier 16-second warmup run had a 2.72 s Auto stall and three High
frames over 50 ms. With changing system load, neither run isolates the
effect of the governor. A quiet machine and a physical phone are still
needed for acceptance.

## December 21, streaming stalls and Auto

Chrome Metal, one browser benchmark at a time on the shared Mac.
The reported change from 31–51 to 19–34 FPS does not identify a single
bad merge. Two repeatable problems showed up.

* #66 (`cd76dc4`) extended the time Auto could be held at High from 12 to
  45 seconds. A background photo request was enough to block reductions.
  With terrain complete, the engine test replayed 34 ms frames and Auto
  never left rung 0 during the pan. Auto now counts steady frames after
  the first view and all terrain tiles are ready. Busy frames are excluded
  during streaming. The original settling rule still gates saving a rung.
* #86 (`afac4b0`) first put the instanced fleet on screen. One motorboat
  submitted all four levels for renderer setup. Three processes buffers
  and materials before checking the instance count. The regression test
  now sees one visible level, zero off camera, then one on return.

On the production explore page a CPU profile attributed 4.12 s of an
8.03 s sample to WebGL program status reads, mostly during reflection.
In a separate trace, building, tree and pole programs linked in the draw
that used them. Their first status reads took 20, 13 and 114 ms. Starting
the links with the tile downloads gave them 2.46–3.65 s of lead time.
The reads then took 4, 4 and 19 ms. These are individual observations
under varying load. The pole path predates the reported drop (#19).

### Controls

At 1100 × 700, 2.5 seconds after the overlay cleared, production builds
gave the following three-second samples. Each pair ran in order, with
live tile requests. The one-minute host load average crossed 100 during
the run. Neither build was consistently slower.

| Page | #66 FPS | #91 (`318b536`) FPS |
| --- | ---: | ---: |
| Home | 22.3 | 29.5 |
| Huntington | 34.1 | 15.5 |
| Explore | 9.3 | 12.7 |
| Inland | 14.2 | 15.1 |

On the 3024 × 1890 Santa Cruz pan, #66 reached 52.2 Auto and 26.7/25.8
High. #91 reached 58 Auto and 39.1/38.9 High. In a single uncapped #91
session, High p50 was 23.0–24.6 ms, 14.7 without terrain, 22.6 without
trees, 23.8 without buildings, 21.8 without shadows and 20.9 without
MSAA. Omissions change occlusion. Removing only the exposed-bed branch
from the ground fragment shader gave 23.3 ms between 23.0 and 23.8 ms
controls. All features remain enabled.

### After the changes

With 18.5 s warmup, Auto ran at 60 FPS on rung 4 (2268 × 1417), p95
and maximum 16.8 ms. Fixed High ran at 41.3 and 42.7 FPS with p95
33.4 ms and three intervals over 50 ms across both pans. Host load
fell between builds. The timing difference alone cannot isolate the fix.
Use `NATIVE=1 LOAD_MS=18500 MODES=auto,high,high` with the production
pan script above. Run `npm run check` for the four early samples.
The check keeps the 30 FPS floor, reports actual elapsed frame times,
the final rung and whether streams settled.

### Huntington trace

The live camera moved by fractions of a millimetre to 1.3 cm between
samples at altitude. Exact matrix equality (#30) prevented alternate
reflection frames even at rest. Reflection occupied 551 ms inclusive
in a 3.87 s profile. Compare against the last reflected camera with a
1/8 pixel tolerance, retaining the tide and projection checks.

Coastal blending took 191 ms self time during that same sample. #90
added survey-edge weighting to this existing work. The tile worker now
blends against a copy of the cached land grid and returns the finished
surface. These costs overlap other work and are not additive FPS gains.

After the worker and camera changes, the live Huntington reflection
cadence counter advanced 85 times in 8.4 s even while the camera failed
the exact equality check. Before, the counter stayed at zero.

The four dev checks after these changes reached 49.4 / 20.8 / 16.4 /
37.8 FPS (Home, Huntington, Explore, Inland). The Retina pan reached
31.5 Auto on rung 6 and 22.9 High. Other Chrome workloads overlapped
these measurements. In the earlier emulated phone run (780 × 1688
buffer), Auto and High reached 60 FPS, maximum 16.8 ms. Physical phone
acceptance and the desktop 50 ms tail target remain open.

For production checks run `npm run check -- --base http://localhost:3276 --production`
against a local production server. This opts into the debug hooks after
the Home redirect. The same warmup, sample length and FPS floor apply.

### Boat sun shadows

Run `BASE=http://localhost:3278 BENCH=1 node scripts/boat-check.mjs`
on a local production build. The Santa Cruz fixture checks a moving
motorboat, its wake and the same boat at rest. For the shadow comparison
it holds the water and camera fixed and hides the hull in both colour
draws. Enabling just the boat in the near map added one instanced draw
and darkened 7,071 water pixels by more than five green-channel levels.

The timing fixture keeps the same 48 sailboats and motorboats visible
on High at 1050 × 700. It toggles only their casting. Wave motion alone
refreshes the near map about 30 times per three-second sample at normal
speed. Moving vessels also change the pose key. No boats enter the
coarse distant map. The first side-view run under contention measured
60 / 57.3 / 49.1 / 55.7 FPS (off / on / on / off). The overlapping
Chrome workload makes this an unreliable estimate of the GPU cost.

The repeat measured 51.4 / 53.7 / 50.1 / 44.4 FPS in the same order
and darkened 7,292 pixels. Across both runs mean FPS was 52.9 off and
52.6 on. Seven intervals exceeded 50 ms with casting and one without.
The change in mean FPS is small relative to run-to-run variation, but
these runs do not establish a 60 FPS or worst-frame guarantee.
