# Streamed cliffs and mirror depth

Run against `npm run build && npm start`. Both scripts open a fresh tab
and leave the current quality settings in the app unchanged.

```sh
BASE=http://localhost:3000 node scripts/flight-cliffs.mjs
BASE=http://localhost:3000 node scripts/lake-bench.mjs check-out/mirror --gpu
```

## Physical Android

Use USB debugging on a connected, authorized Android phone with Chrome
open in landscape. Keep Chrome in the foreground. Forward its debugging
socket and let the phone access the production build over USB.

```sh
adb forward tcp:9222 localabstract:chrome_devtools_remote
adb reverse tcp:3000 tcp:3000
CDP=http://127.0.0.1:9222 BASE=http://localhost:3000 node scripts/lake-bench.mjs check-out/mirror-phone --gpu
CDP=http://127.0.0.1:9222 BASE=http://localhost:3000 node scripts/flight-cliffs.mjs check-out/cliffs-phone
adb reverse --remove tcp:3000
adb forward --remove tcp:9222
```

The CDP path retains the phone's viewport and device scale. Record the
GPU and drawing buffer in each report. The viewer still caps High at 2×.
Some phones omit WebGL2 elapsed queries or HDR targets. A failed GPU
check leaves the depth cost unknown. Frame intervals cannot isolate it.

## Emerald Bay flight

The script flies a controlled camera from 38.966, −120.082 to 38.955,
−120.106 at 2,150 m. It uses the real streaming scheduler, elevation,
imagery and tree meshes. Keep the default 20 s path for comparisons. JPEG
readback and CPU probes add overhead, so use the flight for transition
inspection only.

Open `check-out/flight-cliffs/index.html` to scrub the flight or jump to
the next split. In `report.json`, frames list child tiles
replacing ancestors, parent-to-child imagery blends, growing tree tiles
and visible tree mesh instance counts before shader thinning. The
`jumps` array records absolute changes in drawn ground height at 168
fixed geographic probes when the selected zoom increases between two
consecutive draws. These changes include any unfinished morph of the
previous surface. Heights describe the mesh, independent of photo or
canopy shading. Each split has a numbered JPEG alongside the report.

## Desktop results · 2026-12-18

The local production build at `b21a32a` ran in Chrome 159 on Apple M5
Metal. Both cases used High at 640 × 360 CSS with a 1,280 × 720 buffer.

Over 472 frames the flight captured 134 distinct child tiles replacing
ancestors, 154 tiles blending photographs and eight with growing trees.
Of 64 probe refinements, 63 moved less than 3.1 cm. The largest step
was 21.7 cm at 38.95815, −120.1024 on a z16 to z17 switch at 9.26 s.
Frames 208, 216 and 217 show continuous shore and forest silhouettes
across that switch. Distant trees still look flat and some cliff imagery
looks stretched. This spot check cannot exclude other visual jumps.

The separate [Tahoe mirror test](clouds.md#tahoe-gpu-timing) replayed
one z17 snapshot in 40 paired groups. Streaming had not settled after
30 s. The 480 × 270 mirror took a median 12.48 ms with depth copying
and 12.04 ms reusing cached depth. The median paired difference was
+0.29 ms with the middle half spanning −4.01 to +3.57 ms. This spread
does not support changing the copy or cloud sample caps.

CDP attachment and tab cleanup passed on desktop Chrome. No phone
was connected, so physical mobile timings remain open.
