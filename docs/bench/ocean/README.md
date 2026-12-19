# Santa Cruz ocean review · #48 and #49

Chrome on Metal, 19 December 2026. The left column uses main at `51e95f5`.
Both columns use Medium, the same eye position, zero tide, a 1.5 m swell
from 235° with a 12 s period, and wind from 285°. The sun is 1.4° up.

![Matched sunset views at 20 m, 300 m and 2 km](sunset.jpg)

At 20 m the sun path crosses the old dark band. At 300 m the crest colours
no longer dominate the reflection. The 2 km view is the control, where
only the distant shading runs. At zero wind the path is narrow and bright.
Increasing the wind spreads it into smaller highlights. I saw no fixed
boundary or large colour swirls. A single simulated swell still makes
regular rows of waves, especially at noon.

## Weather, quality and motion

![Wind sweep at sunset, noon and under overcast skies](conditions.jpg)

The full sweep rendered 270 views across all ten quality rungs, three
heights (20, 300 and 2,000 m), three skies and three winds (0, 7 and 15 m/s).
Another 60 Medium views used two swells and wind sea, winds of 2, 5, 10,
13 and 15 m/s, and the same heights plus 700 m, halfway through the fade.

Each rung also ran a 48-frame orbit at 20 m, 7 m/s and sunset, advancing
yaw by 0.001 radians per step with waves paused. High, Medium, Low and
the last rung repeated it with waves moving. Glints separate more on the
rungs without bloom. I saw no moving seam or persistent flicker across
the transition.

## Photo comparison

![California Pacific coast photos and mixed-swell sunset renders](references.jpg)

The photos show how the reflection breaks across wave faces. Locations,
exposures and sea states differ. The simulation's highlights are broader
and brighter in the foreground.

- [Sunset in the Ocean](https://commons.wikimedia.org/wiki/File:Sunset_in_the_Ocean.jpg) by ((brian)), Sonoma Coast.
- [Sunset on the Pacific Ocean](https://www.flickr.com/photos/franckmichel/5202641662/) by Franck Michel, Coronado.

Both photos are [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/).
They were resized and placed beside the renders.

## Medium frame rate

Two 80-frame samples per shader in main / updated / updated / main order,
after 15 warmup frames each. Both versions shared one scene and the same
loaded tiles. The open-water runs used moving waves at sunset and 7 m/s.
The wharf used the regular `ocean-check` return view. Results cluster
around the 60 Hz display ceiling, which limits comparisons of GPU cost.

| View | Canvas | Main FPS | Updated FPS |
| --- | --- | --- | --- |
| 20 m | 1200 × 750 | 60.1, 60.5 | 60.0, 59.7 |
| 300 m | 1200 × 750 | 60.0, 59.8 | 59.8, 60.3 |
| Wharf, 5.30M triangles | 1024 × 640 | 58.5, 60.0 | 59.9, 60.1 |
| 20 m repeat | 1200 × 750 | 60.0, 59.9 | 60.0, 60.0 |
| Wharf, 0.75M triangles | 1024 × 640 | 60.0, 59.9 | 58.2, 60.1 |

The wharf had different triangle counts across sessions. In the second
session one updated frame took 77 ms. Compare shaders within each row.

## Repeat the checks

Run a local production server on port 3000. The capture script chooses
sunset from the simulation date, so the sun's heading varies by season.

```sh
RUNGS=0,1,2,3,4,5,6,7,8,9 MOTION=1 OUT=/tmp/ocean node scripts/ocean-views.mjs
MIXED=1 RUNGS=3 WINDS=2,5,10,13,15 HEIGHTS=20,300,700,2000 OUT=/tmp/mixed node scripts/ocean-views.mjs
MIXED=1 MOTION=live WINDS=7 SKIES=sunset HEIGHTS=20 OUT=/tmp/motion node scripts/ocean-views.mjs
git show 51e95f5:src/sim/shaders.ts > /tmp/water-main.ts
RUNGS=3 SKIES=sunset WINDS=7 HEIGHTS=20,300 node scripts/ocean-views.mjs --compare-water=/tmp/water-main.ts
node scripts/ocean-check.mjs --wharf-only --compare-water=/tmp/water-main.ts
```
