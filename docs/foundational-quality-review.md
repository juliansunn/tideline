# Tideline foundational quality review

24 December 2026 · application commit `09dcf34` · local production build

## Implementation follow-up

The six items below track the work authorized after the review. The original findings, failed runs and first-change specification remain below as historical evidence.

1. **Restore the renderer.** Viewer now stops the scene on loss, detaches input and workers, and rebuilds on a fresh canvas after restore. StreamViewer owns its preview restart. Active flight or play ends in Explore near the last camera target. Layer choices and craft selection survive. Session-only settings such as simulation time reset. If restoration never arrives, an error appears after 30 seconds. Late downloads cannot restart a disposed worker pool. [Default](bench/foundation/followup/default.json), [quad](bench/foundation/followup/quad.json) and [stream](bench/foundation/followup/stream.json) each passed two forced losses in one tab, first exploring and then flying. All six replacement renderers advanced with zero page exceptions. A separate loss followed by navigation to a named location also completed without page errors. [Recovered view](bench/foundation/followup/recovery.jpg).
2. **Separate loading stalls from steady rendering cost.** The route now records >50 ms intervals, engine CPU work, triangles and detail commits. A [fixed-camera probe](../scripts/foundation-hold.mjs) compares the same Wharf view with detail on, off and back on. The toggle also affects moored boats. In the [pre-change repeat](bench/foundation/followup/route-before.json), only 46 of 218 slow flight intervals coincided with a detail commit. The [first hold](bench/foundation/followup/hold-before.json) measured 4.67 million median triangles with detail re-enabled versus 0.51 million off. Loading, host pressure and steady drawing are separate costs. No evidence supports a blanket upload limit. The multi-second stalls and spontaneous context loss remain unexplained under contention.
3. **Keep unnamed coordinates current.** The chip now uses the same periodic camera sample as the URL. Generated labels from older links and cookies no longer become permanent names. In Chrome the chip moved from 36.947°N 122.023°W to 36.971°N 122.026°W over downtown. A named Santa Cruz view retained its name after keyboard travel.
4. **Match local collision activation to visible detail.** Nearby buildings finish growing at fade 0.5. They previously stayed passable until 1. Replacement trees could collide at zero size because they inherited the building gate. Walls, decks and roofs now activate at the shared full-size threshold, and new tree layouts must independently reach it. Tests exercise packed building, pier, roof and tree queries, plus the existing protection against spawning a solid around a moving aircraft. A live approach from 36.97113, −122.02783 towards downtown reported a building strike. This rule addresses arrival timing. Distant thinning, moving tree silhouettes and individual bridge geometry remain approximations.
5. **Keep downloaded imagery fades consistent at lower frame rates.** The old 1/30 s step limit stretched a 1.8 s transition to 3.6 s at 15 fps. CloseUp now uses the engine's 100 ms cap. Deterministic tests exercise 15 and 60 fps plus a long pause. The [updated hold](bench/foundation/followup/hold-after.json) records a West Cliff land probe at 36.953, −122.0368 and a separate submerged point. Maximum first-window steps were 0.25 m on land and 2.51 m underwater, before exaggeration. Both photo levels had reached full center fade by the first capture. This does not resolve survey height changes or missing imagery.
6. **Uncover compact cockpit instruments.** At 680 × 480 with a fine pointer the buttons move above the dash. The separate key legend starts folded and preserves the chase preference. The cabin sits slightly farther forward on narrow landscape screens to keep the outer gauges in frame. Verified C, help expansion, chase and Escape in Chrome. [Before](bench/foundation/cockpit.jpg) · [After](bench/foundation/followup/cockpit.jpg) · [Help open](bench/foundation/followup/help.jpg).

### Memory investigation

A production heap snapshot at West Cliff showed a tree mesh's `onBeforeRender` callback reaching the worker result through its enclosing function. This kept roof pixels and building attributes alive even after Three.js had uploaded them and `gpuOnly` had cleared its references. The lifetime followed the resident tile. This is waste within the cache, with no evidence of unlimited growth.

`Detail.installTreeMirror` in [detail.ts](../src/sim/detail.ts) now creates both callbacks in a separate method. An initial standalone helper was inlined by the production optimizer and failed the same probe twice. Keep the production check even when unit tests pass. [The draw-range test](../tests/detailArrival.test.ts) covers the normal pass, reflected silhouette, restoration and an already coarse mesh.

Run `node scripts/foundation-memory.mjs` against the production server below. This [probe](../scripts/foundation-memory.mjs) uses a fresh 960 × 600 Chrome session at rung 4. It records weak references to mixed tree and building responses through 12 seconds after the first view, waits two more seconds, forces collection, and checks the responses while trees are still present. It fails if no qualifying data arrived or any sampled response survives. If a result survives, check for pending builds and inspect its retaining path before attributing the failure. Forced collection belongs outside timing runs.

[Production measurements](bench/foundation/followup/memory.json) on the same Mac and Chrome version, with 17 resident tree tiles in every run. Two isolated builds for control and final code used the same source snapshot apart from the callback and loop changes. Live tile arrivals varied.

| Build | Worker results retained / sampled | Chrome backing storage after GC, MB |
| --- | --- | --- |
| Original callbacks | 16/47, 16/49 | 536.7, 536.7 |
| Inlined helper, discarded | 17/52, 17/51 | 545.8, 577.8 |
| Separate method only | 1/45, 1/45 | 443.3, 435.1 |
| Separate method and direct tree loop | 0/54, 0/53 | 405.4, 405.7 |

The method alone left a worker result reachable through shared callback scope. Delayed image or canopy handlers can outlive a build. Iterating the tree shapes directly removes the remaining callback capture of the result. Both final runs measured about **131 MB less backing storage** than control. This is Chrome's page-level CDP `Runtime.getHeapUsage` figure. GPU memory, workers and whole-process residency have different accounting. The original responses referenced 162.5 MB of building and atlas views each run. Some buffers still serve undrawn meshes, so that total overstates recoverable memory.

**Desktop route check.** One instrumented pass [before](bench/foundation/followup/profile-before.json) and [after](bench/foundation/followup/profile-after.json) completed all seven flights and returned to Explore without page errors. A temporary wrapper sampled CDP heap usage, cumulative Performance metrics, process RSS by type (MiB via ps) and macOS memory_pressure -Q before and after each leg. It forced collection once after exit. Post-collection backing storage went from 716 to 609 MB. Renderer RSS at that point went from 2,349 to 2,475 MiB. Whole-process savings are unproven.

Both runs had 16.7 ms median intervals on every flight. Flight intervals over 50 ms numbered 19 and 3 respectively, with different network arrivals and host conditions. Neither run reproduced severe pressure. **Stalls remain open.** The final run still had 150 ms gaps in the first 350 ms at the Wharf and forest. Both follow a scripted reposition. The engine samples on return were only 6.1 and 2.1 ms. Next, trace the preceding frames and browser GPU queue during a continuous approach and a reset to the same view. Separate reset costs from ordinary flight before changing rendering budgets.

Isolated production build, typecheck and 465 tests passed. An earlier run failed the randomized Kraken idle-loss test once. It passed unchanged on subsequent runs. These checks exclude concurrent terrain work.

### Land mask cost during flight

A Chrome trace of the UCSC approach recorded a 161 ms main-thread animation task immediately **before** the 150 ms interval. The route's `slowFrames.cpu` measures the callback after the gap, so a small value cannot rule out a long previous frame. Continuous ocean flight reproduced a pause when the 3 × 3 terrain window shifted, without another call to `Aircraft.place`.

On top of `f4edfc6`, [erodeLand](../src/sim/flood.ts) now tracks the last row blocked by each column's nearby water or unmapped cells. A full 2880 × 1920 pass uses 11,520 temporary array bytes instead of 5,552,644, excluding input and output. The shoreline buffer, square neighborhood and treatment of grid edges stay the same.

* A temporary Chrome comparison used one West Cliff land grid captured after nine tiles loaded at 960 × 600, rung 4. Both versions processed the same bytes into preallocated outputs, alternating order for 24 pairs at radius 5. Median time fell from 21.4 to 9.1 ms. All 5,529,600 cells matched. Separate comparisons matched on 10,000 randomized row bands. [Regression tests](../tests/erodeLand.test.ts) check against a brute-force implementation including thin grids and radii larger than the map.
* A temporary timing wrapper measured `Engine.refreshLand` on production builds before and after. Fly the benchmark's ocean leg for eight seconds without resetting, then reset to the forest leg. The two ocean updates around the shift took 86 and 88 ms before, 27 and 22 ms after. The first forest update took 84 and 59 ms respectively. The largest intervals on those segments went from 150 to 100 ms and 150 to 133 ms. These are individual runs with different live tile arrivals. They do not establish a repeatable frame-time gain.
* The separate [full desktop journey](bench/foundation/followup/land-mask.json) on the same patched base finished without a crash or page error. Twelve flight intervals exceeded 100 ms. The Wharf and return each had a 33.3 ms median, with worst flight interval 216.7 ms at the Wharf. The faster mask alone does not ensure smooth rendering.
* Remaining work includes measuring the land counts and texture uploads separately. Keep the main-thread trace aligned to the callback preceding each gap. Severe host memory pressure was not reproduced in this comparison.

### Incoming water masks at the Wharf

The eastward window shift exposed three new tiles. Their elevation data was already available, but the land grid began with 1,843,200 unknown cells. That meant a second flood-guard rebuild and texture upload once water classification caught up. The new [window preparation](../src/sim/world.ts) uses only cached masks, working on one tile at a time in 80-row strips during the approach and outgoing fade. Three prepared tiles use 1.84 MB in the existing cache. Missing or incomplete inputs still take the normal path on entry. [Tests](../tests/windowLand.test.ts) cover missing data, cancellation and incoming lake levels.

[Wharf measurements](bench/foundation/followup/wharf-masks.json) used separate production Chrome sessions at 960 × 600, fixed rung 4, six seconds each of Explore, ocean and Wharf using the reference placements. A temporary wrapper logged the shift, land counts following refresh, and changed rectangles returned by Scene.sendChanged for the one-byte land texture. The first pair (upload1, upload3) tested d760c0c without and with preparation. The second pair (wharf-control, wharf-final) used the patch on 1090a0d with the outgoing fade. The control disabled prepareLand in the page. Shift records give start and elapsed ms, direction, cached elevations and ready masks. Refresh records give start and elapsed ms followed by land and ocean counts.

Both pairs went from two land uploads totalling 7,372,800 bytes to one of 2,580,480 bytes (65% less). Both prepared runs reached the same 2,409,782 land and 3,105,718 ocean cells at the first refresh as the controls reached at the second. These figures exclude other textures and driver overhead. **Frame stalls persist.** The integrated Wharf runs both had a 33.3 ms median and the prepared run still peaked at 216.6 ms. An earlier full journey before integrating the outgoing fade completed but peaked at 449.9 ms over the forest. Host load and arrivals varied. No reliable speedup is established.

### Moving shadow maps

Moving cameras forced a near shadow redraw every frame even on settings configured for two or three frames between updates. Scene now counts moving frames and can reuse the map and its projection together. [Regression tests](../tests/shadows.test.ts) check both intervals and immediate redraws after invalidation, large movements, turns, radius changes and sun shifts.

[Measurements](bench/foundation/followup/near-shadows.json) used production headless Chrome 159 on a shared M5 Mac, 960 × 600, DPR 1, fixed rung 4. A temporary page probe alternated shadowEvery in order 1, 3, 3, 1 to compare forced redraws against the configured interval in the same build.

| Clear Explore pan | Near redraws per 18 frames | Mean submitted triangles/frame, all passes | Total ms per pass in run order |
| --- | --- | --- | --- |
| Wharf (36.958, −122.017) | 18 → 7 | 7.34M → 6.14M (−16%) | 426, 375, 379, 393 |
| UCSC (36.9968, −122.057) | 18 → 7 | 12.62M → 9.03M (−28%) | 301, 304, 302, 306 |

For pan rows, n is the interval. Set distance 220, pitch 0.45, yaw 0.24 at local noon. Wait for nine loaded world tiles, no active refinement and at least 20 detail tiles, then seven seconds more. Pause simulation, reset the shadow counter and invalidate before each pass. Render at fixed wave time with camera target x offsets 0–17 m in 1 m steps, resetting renderer.info each frame.

For pixel checks, freeze time and redraw reflections every frame. At offsets 10, 40 and 75 m, move two more metres and compare the reused map against a forced refresh at the same pose. At most 2 Wharf and 34 forest pixels out of 576,000 changed by more than 8 in any RGB channel. Two forced refreshes differed by zero pixels at that threshold (noise). Mean is the average largest channel difference. An earlier uncontrolled forest pair differed by about 30% with only nine detail tiles loaded. Its cause remains unresolved. These settled samples cannot rule out flicker during streaming or turns.

Flight rows cover 3.5-second Skylark approaches. Here n counts frames, every gives the interval, draws counts near refreshes, mean and groupTris give triangle submissions per frame, ms lists median/p95/p99/max and stalls counts frames over 50/100 ms. Forest submissions fell from 19–20M to about 13.2M. Wharf loading varied too much for a comparison. **Stalls persist and no consistent frame-time gain is established.**

### Terrain stall attribution

Run `STREAM_TIMINGS=1 DESKTOP=1 node scripts/foundation-bench.mjs /tmp/flight` against the production server below. The optional wrappers record synchronous calls taking at least 3 ms as method, page start time and duration in ms. Compare starts against sample.begin + slowFrame.at. Times are inclusive, so a shift can contain lake leveling and a terrain refresh can contain elevation uploads. They include scheduling delays and do not measure GPU execution.

[Measurements](bench/foundation/followup/stream-timings.json) cover Chrome 159 on the shared M5 Mac at 960 × 600, DPR 1, rung 4. Before and after use the local water-mask preparation, shadow changes and updated main. Each route row gives frame count, median/p95/p99/max ms, counts over 50/100 ms and longest observed calls. Selected shift records use leg-relative starts. A 367 ms Wharf frame gap included a 135 ms window shift (39 ms leveling lakes), 32 ms shifting the engine and 110 ms refreshing terrain. Other gaps coincided with render alone among the measured methods.

Lake leveling previously read every sampled height, even on dry land. It now collects the height range while sampling water, combines visitation and component labels, and sizes traversal buffers by wet sample count. In a paused Chrome page, a temporary probe alternated old and new functions on identical input copies, four warmups then 30 timings per implementation (times arrays in that order, excluding copies).

| Input | Median ms before → after | p95 ms before → after |
| --- | --- | --- |
| Wharf window, 2,880 × 1,920, 14,100 inland cells | 7.8 → 6.4 | 10.4 → 7.4 |
| Dense 1,792² fixture from levelLakes.test.ts | 20.8 → 20.6 | 21.0 → 20.8 |

Both output grids and 205 additional seeded grids matched byte for byte. The [edge test](../tests/levelLakes.test.ts) covers separate components, coastal exclusion and partial coarse blocks.

**No route-level speedup established.** The Wharf peak rose from 367 to 417 ms and forest from 217 to 550 ms. The return peak fell from 450 to 233 ms. Host load varied and the first run overlapped a test suite. Both journeys completed without blank flight frames or crashes. In the 550 ms gap, terrainChanged took 353 ms with 269 ms before elevChanged. Next, time Engine.refreshLand directly and separate map counting, shore buffering and exposure updates under controlled load. The gap currently includes any browser scheduling delays.

### Shore buffer during land refresh

A forced full refresh on the prior production build spent about 18 of 27 ms at the Wharf and 16 of 23 ms near UCSC in erodeLand. It scanned every cell twice, including large uninterrupted areas. Aligned runs of four land, ocean or unmapped cells can now be read together. Whole output rows use fill when a single row blocks every column or all blockers have expired. Mixed boundaries retain the column checks. [Tests](../tests/erodeLand.test.ts) compare against a brute-force square neighborhood on aligned and unaligned maps, including partial row updates.

[Paired measurements and route](bench/foundation/followup/shore-buffer.json) used local production Chrome 159 on the shared M5 Mac at 960 × 600, DPR 1, rung 4. A temporary probe paused Explore 1.8 seconds after nine loaded tiles and a nonempty land count. It ran the TypeScript sources stripped of types in the same page, swapping only erodeLand from 4c6ef99 versus this revision. A sentinel in landSeen forced a full refresh before each call. The two standalone functions and the two refreshes ran in alternating forward/reverse order, four warmups then 20 measured rounds on each 2,880 × 1,920 map at radius five. All final masks matched the production implementation byte for byte.

| Location | Shore buffer median ms | Full refresh median ms | Full refresh p95 ms |
| --- | --- | --- | --- |
| Wharf | 19.20 → 8.05 | 28.25 → 16.65 | 49.1 → 30.8 |
| UCSC | 16.45 → 8.10 | 25.05 → 16.50 | 31.8 → 20.7 |

The full route with STREAM_TIMINGS now includes refreshLand and refreshExposure. It completed without blank flight frames or crashes under high host load. Forest peaked at 300 ms, with a 142 ms refreshLand call. No refreshExposure call reached the 3 ms recording threshold. Wharf peaked at 267 ms with a 248 ms render and no recorded shift. **The controlled result applies to full map refreshes only.** Scheduling and streaming varied too much for a frame-rate conclusion. Repeat on an idle host before attributing the remaining spikes.

### Separating draw stalls from terrain work

Run these against the local production server below. The first repeats the flight with individual Three.js passes timed. The second starts at the Wharf, waits for nine loaded tiles, no active refinement and at least 20 detail tiles, then gives the scene seven more seconds. It pauses the engine and uses six-second animation callback samples in this order — idle, normal pan, two pans without reflections, normal pan, idle. Paused callbacks draw nothing during idle. The pan advances yaw by 0.04 radians per second with a fixed wave clock. Pending asynchronous work may still finish.

```sh
STREAM_TIMINGS=1 DESKTOP=1 node scripts/foundation-bench.mjs /tmp/flight-passes
SETTLED=1 DESKTOP=1 node scripts/foundation-bench.mjs /tmp/wharf-passes
```

[Measurements](bench/foundation/followup/render-passes.json) used the same 481c093 production build on the shared M5 Mac, Chrome 159, 960 × 600, DPR 1, rung 4. Each row lists frame interval median/p95/p99/max in ms, frame count, stalls above 50/100 ms, and median calls and triangles. maxMs and over50 are inclusive wall times and counts for individual methods. Only calls of at least 3 ms appear. A long renderer call can include browser scheduling or waiting for earlier GPU work. These timings cannot isolate GPU execution.

| Live leg | Under high load, median / max ms | Repeat, median / max ms | Repeat observation |
| --- | --- | --- | --- |
| Wharf | 100 / 1,316.6 | 16.7 / 66.7 | Reflection and shadow calls each peaked near 56 ms. |
| Forest | 16.7 / 333.4 | 16.7 / 83.4 | The gap included a shift and 62.1 ms terrain refresh, of which 49.1 ms was refreshLand. |
| Return | 16.7 / 1,116.6 | 16.7 / 83.3 | The worst gap coincided with an 80.4 ms ground map call. |

The host's one-minute load average exceeded 150 during the first run and fell below 30 during the repeat. The Wharf shift also occurred at different points along the route. The spread between these runs on unchanged code makes one-off comparisons unreliable. Even on the repeat, the long calls occurred in several passes.

Both paired sessions had a 16.7 ms median and zero gaps over 50 ms across idle and drawing samples. On the repeat, temporarily disabling reflections reduced median calls from 273 to 142 and triangles from 5.38M to 2.91M. The normal pan already met the 60 Hz display limit for most frames. This result gives no reason to trade away the visible pier reflection. An earlier exploratory pan without the paired comparison did reach 100.1 ms, so the settled scene can still stall. This control does not reproduce low-altitude flight, live updates or sustained GPU saturation.

Compare the [normal pan](bench/foundation/followup/wharf-pan.jpg) and [reflection diagnostic](bench/foundation/followup/wharf-no-reflection.jpg). Both show orange lines over the water at left. Their origin is unresolved. The captures are at slightly different headings. Next, profile the same terrain shift repeatedly with controlled inputs, including land counting and shore buffering separately, before changing rendering quality.

### Replaying land changes

The forest shift changed rows 0–1705 of 1920. Counting the old and new values for that band read 9.83 million cells, versus 5.53 million for a fresh count. Engine.refreshLand now recounts once when at least half the rows change. Smaller edits still subtract the old band and add the new one. Both paths group four identical land or ocean codes where aligned and copy only the edited rows to the snapshot. The shore buffer still uses the original band and radius. [Regression tests](../tests/landCounts.test.ts) compare counts, snapshots, sea classification and partial erosion with full scans.

[Replay and live samples](bench/foundation/followup/land-counts.json) used headless Chrome 159 on the shared M5 Mac. A temporary probe on f2d84c9 captured landSeen, land, prior counts and grid dimensions at the first refresh after shiftWorld during the desktop reference journey. In a separate Chrome page it ran the old and new TypeScript methods stripped of types, restoring the previous snapshot, counts and shore mask outside the timer. The order reversed each round. Six warmups preceded 30 measured pairs per shift. The replay excludes scene callbacks, live exposure updates and GPU work. Counts agreed between versions, snapshots matched the new input, and shore masks matched full recomputation.

| Shift | Counts and snapshot median ms | Shore buffer median ms | Refresh median ms | Refresh p95 ms |
| --- | --- | --- | --- | --- |
| Wharf | 4.60 → 2.60 | 2.30 → 2.30 | 7.55 → 5.60 | 7.90 → 5.90 |
| Forest | 7.60 → 2.60 | 3.70 → 3.80 | 11.45 → 6.45 | 11.70 → 6.80 |
| Return | 7.45 → 2.70 | 4.40 → 4.40 | 12.00 → 7.20 | 12.60 → 7.40 |

Replay times list old then new samples, each containing total, counts with snapshot, and shore buffer in ms. Band end is exclusive. The measurements isolate repeatable CPU work. They do not explain the full 49 ms outlier in the earlier live run.

With the production build at 960 × 600 and rung 4, STREAM_TIMINGS recorded a 16.7 ms median on every leg. The only interval above 50 ms was 83.2 ms near UCSC. That gap included 12.6 ms in shift and 58.1 ms in terrainChanged, of which 46.4 ms was refreshLand. The route completed without blank flight frames or crashes. **The faster isolated refresh has not eliminated the live stall.**

In a separate diagnostic run, a page wrapper called the production refresh 12 times synchronously per shift, restoring the previous snapshot, counts and shore mask between calls. The first three Wharf calls took 21–25 ms, then 6.9–7.3 ms. All forest calls took 5.7–6.4 ms after that earlier repetition. This is consistent with warmup effects, but the extra calls also change scheduling and caches. Do not use that run for frame timings. Next, compare first visits across fresh browser sessions with a CPU profile before considering more changes.

### Follow-up verification

Use the server commands below. The current recovery probe waits up to 60 seconds for a replacement, then checks advancing draws twice per loss. The route permits startup callbacks before the first draw but rejects empty flight frames. New commands for the desktop repeat and the fixed view follow.

```sh
DESKTOP=1 node scripts/foundation-bench.mjs check-out/desktop
node scripts/foundation-hold.mjs check-out/hold
```

The [compact rerun](bench/foundation/followup/route-after.json) completed all seven approaches at 16.7 ms median in each. Seventeen flight intervals exceeded 50 ms, none exceeded 100 ms. The original build already ran much faster in the separate pre-change repeat than under severe contention. Host load, cached data, network errors and tile arrival order differed. **No causal frame-rate gain is claimed.** Engine CPU samples exclude between-frame browser activity and GPU completion. The measurements cannot rule out delayed effects of uploads.

The [960 × 600 repeat](bench/foundation/followup/desktop-after.json) completed the route and exit without losing WebGL. **Desktop stalls under pressure remain open.** macOS reported 3–4% free during this run. The worst forest interval was 4,483 ms with zero detail commits and a 1,602 ms engine CPU sample. It contained only five intervals over the entire forest leg. In the compact fixed-view run, toggling detail changed median triangle submissions from 4.68 M to 0.52 M and back while median frame time held at 16.7 ms. Neither reducing geometry nor deferring uploads has been shown to fix the pressure case. The next diagnostic is a memory and scheduling trace of that same desktop route with competing workloads isolated.

Production build, typecheck and 464 tests across 89 files passed. Recovery probes ran before the final compact cabin framing and pending tide callback changes. No long worker-count soak, permanent GPU failure, touch hardware, active game restore, live tree or pier impact, or controlled three-pair performance comparison was tested.

## Original assessment before changes

**First task — recover the default viewer after WebGL context loss.** Twice the scene disappeared during ordinary rendering under pressure. A separate forced restore consistently crashed the renderer even though the browser reported a healthy context. This can end a session, has a small reproduction and affects every activity. Preventing the original loss needs separate investigation.

**Movement verdict.** I would revisit the low pass toward the Wharf. The pier, surf line and hills give a clear sense of destination without a mission. I would abandon this session before reaching the forest at the measured cadence. The plane can respond predictably to controls when frames arrive, but a six-second input window can contain only six frames. Fix reliability and cadence before tuning roll or adding detail.

## Evidence and reproduction

[Route data](bench/foundation/run.json) · [Desktop failure](bench/foundation/desktop-failure.json) · [Forced restore](bench/foundation/restore.json) · [Flight script](../scripts/foundation-bench.mjs) · [Recovery script](../scripts/foundation-restore.mjs)

From the repository root with dependencies and Google Chrome installed, run the server and the probes in separate terminals. Each probe opens its own fresh headless browser via `bench-browser.mjs`. Run serially. Use a new output folder per trial.

```sh
npm test
npm run build && npm start -- -H 127.0.0.1 -p 3287
```

```sh
base=http://127.0.0.1:3287
node scripts/foundation-bench.mjs check-out/flight-1 "$base" default
node scripts/foundation-restore.mjs check-out/restore-1 "$base" default
```

Replace the last argument with `quad` or `stream` for the two existing experimental paths. The original recovery probe deliberately lost only the test canvas, waited for loss, requested restoration after 500 ms and checked at roughly 1.5 and 4.5 seconds. That probe exited nonzero on the original default build. Inspect the image too. A changing Three.js counter alone cannot prove a valid picture.

### What ran

- Apple M5, 24 GB unified memory, macOS 26.5 arm64, Node 24.21.0, Next 16.4.6, Chrome 159.0.8154.113, headless with ANGLE Metal requested. Local optimized server, live upstream data, no CPU/network throttle. Chrome backend and physical presentation timing weren't independently verified.
- **Contended stress sample.** Other heavy workloads were running. macOS reported 4–5% system-wide memory free during multiple stalls and about 9.8 GB swap in use during a desktop attempt. Neither number belongs solely to Tideline. No clean-machine speed estimate or causal attribution to memory, CPU or GPU is possible here.
- Completed route at 680 × 480 CSS pixels, DPR 1, fixed quality rung 4, default window terrain, Skylark chase, paused at 20:00 UTC that day. Width below 720 selects a smaller world grid. The short screen also selects smaller caches. Fixed quality suppresses volumetric clouds. Remaining conditions and network responses vary. The script uses the current UTC date to stay inside the tide window.
- Two larger attempts failed. At 1200 × 750 with Auto, an earlier probe used a date clamped to the tide window, resulting in dawn. By the [Wharf](bench/foundation/lost.jpg) the HUD remained over white and median draw calls stayed zero through exit. At 960 × 600, daylight and rung 4, West had four frames and Lighthouse ended with `isContextLost() === true`. Exclude failed intervals from performance comparisons. These attempts changed several variables.
- Production build succeeded. Vitest passed 460 tests in 87 files. Existing `flight.test.ts` exercises a synthetic flat world, `solids.test.ts` checks packed shapes, `meshHeight`, `shift`, `quadtree`, `camera`, `nav` and `governor` isolate important invariants. None of those passes demonstrate a recovered GPU scene. Keep `lod-bench.mjs` for fixed-point ground steps, `travel-bench.mjs` for offline jumps, `crash-check.mjs` for object strikes and `stream-bench.mjs` for pass attribution. Older [measurements](bench/README.md) used different routes and conditions.

### Route and measurements

One page, one Explore start, Fly button, seven **separate straight approaches** in order, Escape. Each starts with `Aircraft.place` and a speed reset. Physics, follow camera, collisions and streaming then run normally until the first animation frame at or after six seconds. No settling gate between legs. This stresses arrivals and revisits. The jumps skip connecting travel and reset flight history. Endpoints depend on stalls. Screenshots follow each sample and can differ from its last frame. West and return share a start, not an identical final pose.

Each name links to its actual capture. Position, bearing and final flight state are in the JSON. Heights are starting metres above scene datum, before relief scaling.

| Approach | m / m/s | Intervals | Median / p95 / p99 ms | Max ms | >50 / >100 ms | Calls | M triangles | Geometries / textures | Heap MB | Detail / with solids |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| [Explore](bench/foundation/explore.jpg) | — | 110 | 33.4 / 150 / 300 | 367 | 31 / 11 | 185 | 0.48 | 115 / 39 | 232 | 3 / 3 |
| [West Cliff Drive](bench/foundation/west.jpg) | 52 / 40 | 88 | 33.3 / 300 / 416.6 | 417 | 29 / 21 | 320 | 5.82 | 216 / 50 | 630 | 30 / 20 |
| [Lighthouse Point](bench/foundation/point.jpg) | 38 / 55 | 10 | 399.9 / 2250 / 2250 | 2250 | 9 / 9 | 313 | 3.86 | 214 / 52 | 673 | 34 / 20 |
| [Ocean](bench/foundation/ocean.jpg) | 13 / 80 | 48 | 66.8 / 383.3 / 750 | 750 | 29 / 19 | 325 | 4.84 | 257 / 52 | 646 | 35 / 20 |
| [Wharf](bench/foundation/wharf.jpg) | 36 / 40 | 6 | 583.3 / 4799.8 / 4799.8 | 4800 | 6 / 6 | 364 | 7.66 | 269 / 57 | 676 | 35 / 20 |
| [Downtown](bench/foundation/downtown.jpg) | 84 / 55 | 11 | 500 / 1266.6 / 1266.6 | 1267 | 11 / 11 | 185 | 7.58 | 272 / 56 | 620 | 35 / 20 |
| [UCSC forest](bench/foundation/forest.jpg) | 355 / 80 | 22 | 133.3 / 633.3 / 2466.5 | 2467 | 22 / 15 | 175 | 11.82 | 278 / 58 | 742 | 36 / 24 |
| [Return](bench/foundation/return.jpg) | 52 / 40 | 12 | 316.6 / 1283.2 / 1283.2 | 1283 | 11 / 10 | 316 | 6.94 | 282 / 58 | 664 | 36 / 28 |
| [Explore again](bench/foundation/exit.jpg) | — | 4 | 833.3 / 6116.4 / 6116.4 | 6116 | 4 / 4 | 240 | 2.69 | 274 / 56 | 738 | 36 / 26 |

- Browser rAF deltas, nearest rank. Small samples often put both tails at the maximum. Calls and triangles are independent medians across all Three.js passes between callbacks with auto-reset disabled and counters reset once per interval. They include repeated draws. Geometry and texture counts are end snapshots. JS heap is Chrome's approximate `performance.memory`, excluding GPU residency and other processes. No forced GC. West to return gained 34 MB, 66 geometries and 8 textures while more detail was cached. One lap cannot establish a leak.
- Debug hooks available after 1.77 s. This measures initialization, not usability. Window heights went 0→9 during Explore with six surveys still refining, then zero refining at West end. All flight endpoints reported 9/9. Detail tiles with solid data rose 3→28 by return. Residency says nothing about local visibility or fade completion. Six EOX resets, one National Map failure, local 404/503 responses, weather 404 and canceled requests occurred. No uncaught page error on the completed run.
- Across flight samples, 35.45 of 48.75 seconds exceeded the engine's per-frame 100 ms allowance, summed as `max(0, interval - 100 ms)`. This approximates lost simulation time. At the Wharf the plane moved about 24 m in 9.92 s at 40 m/s. Six capped steps explain that distance. Removing the cap could create tunneling or runaway catch-up work.
- For change detection, repeat at least three paired runs on an otherwise idle host, same build settings, time, layers, viewport and route. Compare per-leg distributions, endpoints, errors, work counts and images. Record upstream failures. Treat zero draws, crashes or restoration as invalid timing trials and retain them as correctness evidence. Use longer uninterrupted runs before setting percentile gates.

## What the world felt like

![Wharf approach, compact chase view](bench/foundation/wharf.jpg)

West has a convincing turquoise shelf and thin surf against pale cliffs. At Point the heading already looks out to water by capture, so the pass poorly tests the lighthouse model. At 13 m the rolling surface fills most of the view, with broad soft streaks and few nearby speed cues. The Wharf breaks that ambiguity immediately. Downtown reads as blocks, but pale smeared ground between sharp trees and roofs makes the street network harder to follow. UCSC has dense coverage with conspicuously repeated dark crowns. The compact HUD and open key legend cover about the bottom third, and labels compete with the horizon. The return cliff looks softer and differently populated at a different endpoint. These frames cannot demonstrate a terrain jump or a missing building.

**Separate keyboard check.** At 36.947, −122.023 over water, 20 m, heading south, rung 9 and detail disabled, D held for about 700 ms produced 0.84 rad bank at the next sample. After release and C it fell to 0.30 rad at the next sample about 1.54 s later. [Cockpit](bench/foundation/cockpit.jpg) showed the bank but the HUD covered most instruments. C back, W into the water triggered a crash near 6.4 ft indicated altitude with no object strike, then automatic recovery at about 497 ft. No input-to-photon latency measurement. Chase remained level on straight endpoints. Cadence precludes isolating subtle jitter.

## Architecture and failure boundaries

Paths below are under `src/`. The [earlier review](architecture-review.md) documents the transition. Recent changes include worker survey blending (`f6d1324`), water and imagery fixes (`456abd7`), richer street detail (`ba47a9f`), radar and two game modes. No historical A/B was run.

| Ownership | Flow and regression risk |
|---|---|
| Viewer and state | `components/Viewer.tsx` builds World, Engine and a session of layer controllers. React mirrors snapshots and owns UI choices. Engine owns time, environmental overrides, jobs and rAF. Aircraft owns active craft, input, hold and crash state. Games temporarily change flight rules and visibility. Teardown, Escape and game exit must agree on controller ownership. |
| Coordinates | `sim/world.ts` shifts a 3×3 geographic grid. `farField.ts` converts lon/lat to local metres east and south around a changing origin. Detail and quadtree use Mercator tiles. `engine.shiftWorld`, camera targets and texture offsets must shift together. NAVD88 conversion, tide level, vertical exaggeration and HUD feet are distinct. `Viewer.geo` repeats the inverse mapping for forecasts. |
| Terrain | Default uses sketch, full Terrarium grids, coastal survey refinement, clipmap, far rings and close-up imagery. Viewer merges arrivals every 350 ms and checks shifts every 250 ms through `sim/jobs.ts`, which runs one due job per frame. `?terrain=quad` uses projected texel size, parent morphs and samples the tree into the simulation. `?runtime=stream` adds FirstView and keeps independent simulation heights. `Scene.quadWanted` is authoritative. README's remembered preview toggle is stale. |
| Ground and objects | `scene.groundWithSource` approximates drawn triangles and blends on CPU. `groundMap.ts` renders heights for building and tree shaders. `detailWorker.ts` and `detailBuild.ts` prepare z14 geometry, roof atlases, canopy and packed solids. `detail.ts` handles replacement, distance thinning and fades. CPU collision and GPU placement have different sampling and visibility rules. |
| Sea and rendering | `engine.terrainChanged` invalidates flood, lighting and wave work. `waveWorker.ts`, `flood.ts`, `waves.ts` and `shaders.ts` combine water masks, tide, swell and local depth. WebGL2 draws terrain, water, shadows, reflection and post. WebGPU can assist bakes. Aircraft tests a level plane over low ground, so animated crests and collision needn't coincide. |
| Motion | `flightModel.ts` eases stick and computes bank, turn and climb. `aircraft.ts` integrates substeps, samples terrain, roofs and swept object contacts, and sets chase/cockpit pose. `nav.ts` controls Explore. `camera.ts` eases the drawn pose while LOD reads the logical camera. A handover can expose different coverage before the view catches up. |
| Lifetime | `budget.ts` limits caches. World trims bitmaps, Detail disposes replaced meshes and materials, Engine cancels rAF and workers, Viewer detaches layers. `gpuOnly.ts` releases uploaded CPU arrays. This saves memory but makes the old scene unsafe to reupload. Global stats callbacks capture scene/detail instances until overwritten. Test retained references across remounts before assuming leakage. |

## Strictly ordered work

Ranks reflect impact on movement and future gameplay, strength of evidence, effort and regression exposure. Each row is a separate review. Diagnostic rows intentionally stop before choosing a fix.

1. **Restore a playable default scene after context loss.** Session-ending, high confidence, medium effort, high lifecycle risk. Specification below.
2. **Isolate the source of multi-second stalls.** Critical impact, confirmed symptom, uncertain cause, small profiling change, low risk. Reproduce the Wharf approach and a stationary hold with the same pose. Compare idle-host cold/warm pairs using `perf-profile.mjs`, `engine.ts` frame timings, `scene.ts` passes and `stats.tiles` arrival timestamps. Correlate >100 ms intervals with CPU tasks, GPU waits, OS pressure and uploads. Forest had the most triangles but a lower median than downtown. Geometry alone is insufficient evidence. If arrivals dominate, separately test limiting the measured upload burst in `detail.ts`. Require lower stalls and capped time without slower local readiness. If contention dominates, establish the idle reference before changing runtime budgets.
3. **Correct stale coordinate text during travel.** High confidence, moderate orientation impact, small effort and low risk. Open the unnamed route and compare the forest chip (36.952°N 122.037°W) with the logged aircraft (36.9981, −122.0579). `Viewer.moved` updates URL and cookie but the chip retains `meta.name` seeded from the starting coordinates. Use current sampled coordinates for unnamed views, keep explicit names separate and avoid persisting generated coordinates as names. Test movement, reload and named searches against `lib/lastSpot.ts`.
4. **Verify collision continuity during detail arrival.** Potentially high impact, confirmed rule discrepancy, unverified player strike, small test effort, medium risk for any later physics change. Hold a known building approach while its tile fades. `Detail.solid` skips fade <1, materials grow over one second, and tree replacement has an independent fade. Ten or more frames can span many wall seconds. Log visible height, `hitAt`, `roofAt` and aircraft contact through replacement. If an already occupied volume activates around a craft, define and test one safe activation rule before altering hitboxes. Repeat at a pier and a tree.
5. **Measure the close-range ground handoff.** Moderate visual impact, softness observed, cause uncertain, small diagnostic effort, medium rendering risk. Lock the West pose, repeat after surveys and imagery settle, record `groundWithSource`, fixed-point screen displacement and photo coverage using `lod-bench.mjs`. Compare `closeup.ts`, `world.ts` and `scene.ts` at the same DPR. Test retaining a valid sharper parent only if a lower-resolution replacement is demonstrated. Verify lower displacement or blur at matched poses with bounded texture counts.
6. **Reduce cockpit obstruction at compact sizes.** Moderate impact, high confidence, small effort, low risk. Repeat C at 680 × 480 with the legend open and closed. Existing flight controls and legend in `Viewer.tsx` overlap the instrument area. Adjust existing spacing or collapse behavior only. Verify readable instruments, keyboard help access and unchanged larger chase layout.

## First change specification — default WebGL recovery

![Restored context with no world](bench/foundation/restored.jpg)

**Failure chain.** Run the recovery command after first view. Both loss and restore events fire on `#scene`. The browser reports `lost=false` and the app reports ready, yet the same renderer counter remains 1 at both checks. An uncaught `Cannot read properties of null (reading 'byteLength')` precedes the black world. The default probe reproduced twice. Quad stalled at 2. Stream also threw, still referenced the old debug engine at both early checks and showed a [loading preview](bench/foundation/stream-restore.jpg). Later stream recovery was not established.

`sim/gpuOnly.ts` nulls uploaded attributes and indices used by Scene, FarField and Detail. Three's `WebGLRenderer.onContextRestore` reinitializes GL state. `WebGLAttributes.createBuffer` reads `attribute.array.byteLength` on the next upload. Engine schedules its next frame after rendering, so an exception halts progress. Default Viewer lacks a rebuild handler. `stream/StreamViewer.tsx` already remounts by generation on restoration, but the old loop can still run during replacement. That race is a hypothesis. The spontaneous loss trigger remains unknown.

**Scope for one PR**

- Start with default Explore and free flight. Reuse the existing Viewer session cleanup and mount path. Keep the stream wrapper as sole restart owner there. No renderer migration, CPU copies of all geometry, LOD tuning or persistent game checkpoint system.
- On main canvas loss, prevent default to allow restore, synchronously stop the old loop and input, block presence-driven resume, capture the last valid geographic position and invalidate pending callbacks. Ignore other canvases. Do not wait for a React render to stop drawing.
- On matching restore, dispose the old session once and construct a fresh canvas, world and engine at that position. Reuse existing loading and error states. A safe Explore restart is the proposed policy after a flight interruption. Preserve selected craft and ordinary layer preferences. Never advance unseen flight or resume stale game hooks. Confirm this reset policy before shipping.
- Guard unmount, duplicate events, failed initialization and loss while already rebuilding. Remove listeners and release workers, queues and debug references. Avoid automatic reload loops. Ensure the existing stream owner and quad selection still work when URL updates have dropped debug flags.
- **Acceptance.** Run the probe twice and repeat loss twice within one tab, including while flying and during a late survey. Require zero page errors, one active loop, successful new draws across two samples, a visible terrain screenshot and working pan, Fly and Escape. Check restored location against the last sampled position within one sample's travel. Verify no duplicate listeners or monotonic worker growth. Exercise navigation away during loss and a failed restore. Repeat quad and stream smoke checks and record any remaining preview failure separately. Run Vitest, production build and paired normal route checks. Recovery does not establish lower loss frequency.

## Limits

No uninterrupted circuit, settled desktop lap, physical mobile/touch test, high-DPR comparison, clean GPU timing, long memory soak, historical regression proof, full preview journeys, game playthroughs or independent geographic survey. No confirmed mesh tear, floating object, invisible collision, disappearing tree or intrinsic camera oscillation. The sparse samples cannot exclude them. Object strikes, fine-grained terrain changes and exact visual water contact remain untested in-browser. The route script gained stricter failed-sample checks and an Escape wait after capture. The saved run predates those guards. No application behavior changed.
