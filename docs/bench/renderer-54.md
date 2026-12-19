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
