# Perf audit #3 — plan (2026-12-14)

Handoff doc. Audit only so far: no code changed. Start a branch (e.g. `perf/audit-3`) off main.

## Constraints (from user, keep)
- Targets: 60 fps desktop / 30 fps phone, no frame >50 ms while streaming, town fully detailed <5 s.
- No Google tiles, no public Overpass, no NOAA bulk, no new paid services / providers without asking.
- Read `node_modules/next/dist/docs/` before touching Next code. User tests locally (no preview deploys).
- Commit/push/merge only when asked; leave `public/vendor/` out of commits.
- Visual quality must not regress (this is "make it professional", not "make it ugly but fast").

## Where we are (measured)
Bench: `node scripts/lod-bench.mjs --profile --out docs/bench/b11-desktop.json` (next dev :3000).
Machine was heavily loaded (load avg 40–50) — treat absolutes as pessimistic; compare A/B in same conditions, interleaved.

| | B9/B10 (Dec 3–6) | B11 now |
|---|---|---|
| p95 frame | 19–36 ms | 62–90 ms |
| frames >50 ms / run | 0–17 | 53–148 |
| worst stall | ~60 ms | 0.4–1.4 s |
| JS heap | 300–400 MB | 560–690 MB |
| town settled | <5 s | SF never within 25 s |
| flight over SF | — | 189 frames >50 ms in 20 s |

Other evidence:
- `scripts/perf-governor.mjs`: governor ends at level 9 (Lowest: dpr floor 0.6, no shadows, no reflections) at SF (~28 fps) and Santa Cruz (~50 fps). Starts judging at 12 s while still streaming.
- `scripts/perf-profile.mjs 37.7946,-122.3999`: at forced High, SF steady state, main thread ~75% idle yet ~20 fps → GPU/geometry-bound (dropping dpr barely helps: governor's ladder scales the wrong thing). Top CPU: renderShadows ~550 ms/10 s, cars update ~345, React Viewer ~275 (dev), planes placePlanes ~166, Color.setStyle ~123, labels.place ~84, localTime (Intl) ~80.
- Stall profiles (bench runs): React Viewer render (jsxDEV 1.5–4 s/run), erodeLand/levelWindowLakes/landGrid/refreshLand (flood.ts, engine.ts:670, world.ts:92) 1–3 s/run, three `onFirstUse/getUniforms` (lazy shader link) up to 1.4 s, texSubImage2D/createBuffer uploads ~1 s.
- `scripts/perf-probe.mjs`: A/B shadows/reflections per scenario (sf-downtown, sf-downtown-4k, beach-low, flight-sf). Too noisy under load to attribute; rerun on a quiet machine.
- createBuffer ~0.6/frame at SF = streaming uploads (not a leak).

## Phase A — biggest visible wins
1. **Governor** (engine.ts:51-70, 902-935; governor.ts): judge only steady frames (ignore frames while `stats.settled()` false / frames containing a known upload or job), and make the ladder scale real costs first: shadow refresh rate (every 2nd/3rd frame), shadow caster radius, 1024→512 before off; reflection size in CSS px and refresh rate; tree thinning distance; bloom levels; MSAA (post.ts:107) — dpr last. Don't drop below a quality floor when lower levels don't buy fps (if fps didn't improve after a step, step back up and block). Test: tests/governor.test.ts.
2. **Shadow pass** (scene.ts:985-1014, shadows.ts:96-118, detail.ts:771,829,913): cull caster tiles against shadow camera frustum (casters have frustumCulled=false); skip the pass when key (snapped centre texel, radius, sun dir ~0.05°, detail-version counter, aircraft pos when flying) unchanged; colorWrite=false / no unused RGBA8 colour buffer (shadows.ts:14,41); scratch vectors in place() (shadows.ts:80,84); avoid traverseVisible every frame (cache caster list on detail change).
3. **Sky + water sky** (scene.ts:611,648; shaders.ts:277,369): draw sky after opaques with depth test (vertex already z=0.9999); compute skyColor in water only in non-reflection fallback branch.
4. **Cars** (cars.ts): refresh() calls localTime() every frame → new Intl.DateTimeFormat each call (roadDemand.ts:58): cache formatter per tz and only recompute slot every few s. Per-vehicle colour parse (:527), palette.find closure (:532), `for (const s of [-1,1])` (:540), sort comparator with hypot+Map (:489), step() new Float32Array per lane per substep (:320), roadTiles() list rebuilt each frame. reground (:438-459): budget ~2k points/frame, resume next frame. Also Viewer.tsx:207 roadNote uses localTime per render.
5. **Planes/ships** (traffic.ts): placePlanes 8 Maps/frame (:461-468) → per-family arrays in take(); Color.set(string) per plane per frame (:534-540) → parse once; groundAt for ships (unused) and every plane per frame (:510) → cache ~1 s, only when low; light phase hash cached (:559); upload only used instance range (:545-548, like cars.ts:550). Forced layouts: traffic.ts:442 & cars.ts:479 read canvas.clientWidth → use scene.cssW; selected-plane card reads offsetWidth after writes (:731-733) → ResizeObserver; cursor/tooltip written every frame (:709,714).
6. **Shader precompile**: compile shadow-depth and reflection material variants up front (compileAsync like startup) so first use doesn't hitch ~1 s.

## Phase B
7. **Reflection pass** (scene.ts:1019-1049, reflection.ts:29, engine.ts:906): size in CSS px (≤0.5 CSS, cap ~1024 tall); exclude cars/trucks/lights/ships/far tree tiles/cloud deck via layer mask; cheap shader path under uReflPass (no closeup imagery, shadows, swash, caustics); refresh every 2nd frame when camera slow.
8. **React** (Viewer.tsx): split into memoised panels; FlightHud owns its 120 ms polling state (Viewer.tsx:672) with rounding/no-op updates; remove fast-changing values (fps, wx at camera) from the shared Snapshot or give them their own small component; cache Intl formatters (Viewer.tsx:208). Engine.emit (engine.ts:1057) / sunText (156 sunPosition calls, cache per 10 min) .
9. **Town load** (detail.ts:49-66,957-977): 2–3 build workers (or a shared pool sized by hardwareConcurrency; ~14 workers today with duplicated modules); cache parsed tile in worker so photo arrival only redoes roof atlas / roofUv / tree tints; reuse ground grid when signature unchanged (detail.ts:679-727). Roof atlas upload split / smaller (detail.ts:743-765); compact vertex attributes (detailBuild.ts:776, 68 B/vertex non-indexed).

## Phase C
10. **Horizon rings** (farField.ts:600-711): decode Terrarium in workers (decodeTerrarium exists), toroidal textures with texSubImage of new rows only (like closeup.ts); cap farTiles cache (budget.ts:11, 400 → ~120), Int16 heights, close bitmaps.
11. **Land/water reprocessing off main thread**: erodeLand / levelWindowLakes / landGrid / refreshLand on terrainChanged → worker, or incremental per tile.
12. **Misc**: abort in-flight downloads whose priority goes null (loadQueue.ts:54-77, needs AbortSignal into run()); NAIP cache ~12 (detail.ts:545,613,737), transfer instead of .slice(0); allocation-free groundAt returning number (scene.ts:257-289; callers labels.ts:251, traffic, followGround engine.ts:1179); labels early-out when pose/tiles unchanged (labels.ts:179-236); per-frame signature strings (scene.ts:1321-1328, farField.ts:467, engine.ts:743 bakeKey, chart.ts:169); sun/moon/weather recompute only when t or camera moved enough (engine.ts:882-900); per-frame allocs aircraft.ts:588,608; detail.update offsets/keys (detail.ts:887-936), closeup keys (closeup.ts:133-156).
13. **Ground shaders' discard** (shaders.ts:712,749; farField.ts:172,201,204): no-discard variant when fades are done; holed ring geometry instead of clipSkip; baked normals texture (saves ~16 fetches/px). Larger effort, do last, measure.
14. **Cloud deck** (cloudDeck.ts:56-81): bake noise into field texture; hide in reflection.

## Measuring
- Each phase: interleaved A/B vs main on same machine (`lod-bench --profile`, plus `--cpu 4`), and `perf-probe.mjs`, `perf-governor.mjs`, `perf-profile.mjs` (SF and flight). Check machine load (`uptime`) first; close other dev servers.
- Add steady-state SF-downtown and flight runs into lod-bench (and report governor level) so regressions show up.
- Also run once against a production build (`next build && next start -p 3005`, `--base`) — dev React costs are inflated; user tests in dev, so both matter.
- Record results in docs/bench/README.md as B11+ sections, as before.
- Full tests: `npm test`, `npm run typecheck` (waves.test.ts "bakes quickly" is timing-flaky under load).
