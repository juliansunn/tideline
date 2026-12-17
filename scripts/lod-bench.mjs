// Streaming / LOD bench: scripted camera runs in real Chrome (GPU) against a
// dev server, reporting frame times, time until everything wanted is loaded,
// and every visible swap ("pop"): ground that jumps under a fixed point,
// detail tiles rebuilt in view, horizon rings swapped, window tiles arriving.
//   node scripts/lod-bench.mjs [--base URL] [--cpu 4] [--level n] [--only name] [--out file.json] [--profile] [--terrain quad|window] [--soft]
// --terrain: which terrain engine (quad is the quadtree preview); default: the window.
// --soft: no GPU (bundled Chromium, software GL): for request and loading checks, not frame times.
// --profile: CPU-profile each run and print the main thread's top functions by self time.
import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const BASE = opt('--base', 'http://localhost:3000');
const CPU = Number(opt('--cpu', 1));
const ONLY = opt('--only', '');
const OUT = opt('--out', '');
const PROFILE = argv.includes('--profile');
const TERRAIN = opt('--terrain', 'window');
// --level n: hold quality level n (no governor), to compare builds at equal quality.
const LEVEL = opt('--level', '');

// From a CDP CPU profile: busy stretches (no idle sample for > 50 ms) are the
// stalls; within them, time per function, inclusive (once per sample) and self.
function stalls(profile, n = 25) {
  const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]));
  const parent = new Map();
  for (const nd of profile.nodes) for (const c of nd.children ?? []) parent.set(c, nd.id);
  const name = (nd) => { const cf = nd.callFrame; return (cf.functionName || '(anon)') + ' ' + cf.url.replace(/^.*\/(_next\/static\/chunks\/|src\/)/, '').replace(/%5B.*?%5D__/, '').slice(0, 40) + ':' + (cf.lineNumber + 1); };
  const t = [], ids = profile.samples;
  let now = profile.startTime;
  for (let i = 0; i < ids.length; i++) { now += profile.timeDeltas[i] ?? 0; t.push(now); }
  const idle = (i) => { const f = byId.get(ids[i]).callFrame.functionName; return f === '(idle)'; };
  const incl = new Map(), self = new Map();
  const runs = [];
  let i = 0;
  while (i < ids.length) {
    if (idle(i)) { i++; continue; }
    let j = i;
    while (j + 1 < ids.length && !idle(j + 1)) j++;
    const dur = (t[j] - t[i]) / 1000;
    if (dur > 50) {
      runs.push(Math.round(dur));
      for (let k = i; k <= j; k++) {
        const dt = ((t[k + 1] ?? t[k]) - t[k]) / 1000;
        let nd = byId.get(ids[k]);
        self.set(name(nd), (self.get(name(nd)) ?? 0) + dt);
        const seen = new Set();
        for (let id = ids[k]; id != null; id = parent.get(id)) { const nm = name(byId.get(id)); if (!seen.has(nm)) { seen.add(nm); incl.set(nm, (incl.get(nm) ?? 0) + dt); } }
      }
    }
    i = j + 1;
  }
  const top = (m) => [...m].filter(([k]) => !k.startsWith('(root)')).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [Math.round(v), k]);
  runs.sort((a, b) => b - a);
  return { stalls: runs.length, stallMs: runs.reduce((a, b) => a + b, 0), worst: runs.slice(0, 8), incl: top(incl), self: top(self) };
}
const SC = '36.9547,-122.0251'; // Santa Cruz: town, cliffs, hills behind
const SF = '37.7946,-122.3999'; // San Francisco downtown: dense buildings, cars, planes

// Each run: where to start, then a camera path (t in 0..1 → camera), then a hold.
const RUNS = [
  { name: 'cold-beach', at: SC, secs: 0, hold: 25 },
  { name: 'zoom-in', at: SC, secs: 10, hold: 10, path: 'zoom' },
  { name: 'low-pass', at: SC, secs: 40, hold: 8, path: 'low' },
  { name: 'cruise', at: SC, secs: 40, hold: 8, path: 'cruise' },
  // Steady state in a dense city (after loading), slow orbit; and flying over it.
  { name: 'sf-steady', at: SF, secs: 20, hold: 0, path: 'orbit', warm: 25 },
  { name: 'flight-sf', at: SF, secs: 20, hold: 0, fly: true, warm: 25 },
];

async function run(browser, r) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 750 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.text().startsWith('POPS')) console.log(r.name, m.text()); });
  let reqs = 0, bytes = 0;
  const byHost = {};
  const kindOf = (u) => u.includes('elevation-tiles') ? 'terrarium' : u.includes('/api/closeup') ? 'naip' : u.includes('/api/dem') ? 'dem'
    : u.includes('openfreemap') ? 'vector' : u.includes('nationalmap') || u.includes('arcgisonline') ? 'imagery' : u.includes('/api/scene/') ? 'window'
    : u.includes('/_next/') ? 'app' : 'other';
  page.on('response', async (res) => {
    reqs++;
    const n = Number(res.headers()['content-length'] ?? 0);
    bytes += n;
    const k = byHost[kindOf(res.url())] ??= [0, 0, new Set()];
    k[0]++; k[1] += n / 1e6; k[2].add(res.url());
  });
  const cdp = await ctx.newCDPSession(page);
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  if (PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
  const t0 = Date.now();
  await page.goto(BASE + '/explore/' + r.at + `?terrain=${TERRAIN}&debug${argv.includes('--stream') ? '&runtime=stream' : ''}`, { timeout: 120000 });
  // The first view: when the loading screen lifts (the quadtree waits for its coarse levels).
  await page.waitForFunction(() => window.__tideline?.scene?.farField && window.__tlStats && window.__tideline.scene.firstViewReady, null, { timeout: 120000 });
  const firstView = (Date.now() - t0) / 1000;
  if (LEVEL !== '') await page.evaluate((l) => { const e = window.__tideline; e.qualityMode = 'fixed'; e.applyQuality(l); }, Number(LEVEL));
  // Warm runs: let the place load first (up to warm s), camera at a city view.
  if (r.warm) {
    await page.evaluate(() => { const c = window.__tideline.scene.camera; c.distance = 900; c.pitch = 0.45; });
    await page.waitForFunction(() => window.__tlStats.settled(), null, { timeout: r.warm * 1000 }).catch(() => {});
  }
  if (r.fly) { await page.getByRole('button', { name: /Fly/ }).click().catch((e) => errors.push('fly ' + e.message)); await page.waitForTimeout(2000); }
  const res = await page.evaluate(async ({ secs, hold, path }) => {
    const eng = window.__tideline, s = eng.scene, st = window.__tlStats, far = s.farField;
    const ev0 = st.events.length;
    const cam = s.camera;
    const start = { target: cam.target.slice(), distance: cam.distance, pitch: cam.pitch, yaw: cam.yaw };
    const [lon0, lat0] = far.lonLat(start.target[0], start.target[2]);
    const ease = (t) => t * t * (3 - 2 * t);
    const M = 111320, cosl = Math.cos(lat0 * Math.PI / 180);
    // Camera at path time u (0..1). Moves are in lon/lat so window shifts don't matter.
    const at = (u) => {
      if (path === 'zoom') return { lon: lon0, lat: lat0, distance: 60000 * Math.pow(300 / 60000, ease(u)), pitch: 0.9 - 0.45 * ease(u), yaw: 0.6 };
      if (path === 'low') return { lon: lon0 - (u * 6000) / (M * cosl) * 0.6, lat: lat0 + (u * 6000) / M * 0.8, distance: 450, pitch: 0.28, yaw: 0.6 + Math.PI };
      if (path === 'orbit') return { lon: lon0, lat: lat0, distance: start.distance, pitch: start.pitch, yaw: start.yaw + u * 1.2 };
      if (path === 'cruise') return { lon: lon0 + (u * 9000) / (M * cosl), lat: lat0 + (u * 4000) / M, distance: 3000, pitch: 0.35, yaw: 1.2 };
      return null;
    };
    const frames = [];
    const pops = [];
    let probe = null, probeAt = 0, settledAt = null, last = performance.now(), maxStep = 0;
    const T0 = performance.now();
    const ground = (lon, lat) => { const [x, z] = far.toLocal(lon, lat); const g = s.groundAt(x, z); return g == null ? null : Math.max(g, s.level); };
    await new Promise((done) => {
      const step = () => {
        const now = performance.now();
        frames.push(now - last); last = now;
        const el = (now - T0) / 1000;
        const p = secs > 0 && el <= secs ? at(el / secs) : null;
        if (p) {
          const [x, z] = far.toLocal(p.lon, p.lat);
          cam.target[0] = x; cam.target[2] = z;
          cam.distance = p.distance; cam.pitch = p.pitch; cam.yaw = p.yaw;
        }
        // Ground pops: fixed points (lon/lat) around the target; any change
        // in their height between frames is a data swap, not motion.
        if (!probe || now - probeAt > 1000) {
          const [lon, lat] = far.lonLat(cam.target[0], cam.target[2]);
          const r = cam.distance * 0.35;
          probe = [];
          for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) {
            const plon = lon + (dx * r) / (M * cosl), plat = lat + (dy * r) / M;
            probe.push([plon, plat, ground(plon, plat)]);
          }
          probeAt = now;
        } else {
          let worst = 0;
          let why = '';
          for (const q of probe) {
            const [x, z] = far.toLocal(q[0], q[1]);
            // The visible surface: under water, the sea's (seafloor changes don't show).
            const g = s.groundWithSource(x, z), h = g ? Math.max(g.h, s.level) : null;
            if (h != null && q[2] != null && Math.abs(h - q[2]) * s.exag > worst) { worst = Math.abs(h - q[2]) * s.exag; why = (q[3] ?? '?') + '>' + g.src + (g.src === 'm' && s.lastMorph ? '[' + s.lastMorph.map((v) => v.toFixed(2)).join(' ') + ']' : ''); }
            q[2] = h; q[3] = g?.src + '@' + (h ?? 0).toFixed(0) + (g?.src === 'm' && s.lastMorph ? '[' + s.lastMorph.map((v) => v.toFixed(2)).join(' ') + ']' : '');
          }
          // Visible jump: over a pixel at the target's distance (min 1 m) in one
          // frame; a blend spreads its change over many frames.
          const px = Math.max(1, s.metresPerPixel());
          maxStep = Math.max(maxStep, worst / px);
          if (worst > px) pops.push({ t: el, kind: 'ground', size: worst, why: why + (s.quadTerrain ? ' quad:' + JSON.stringify(s.quadTerrain.drawnLevels()) : ' rings:' + far.rings.map((r) => r.z + (r.shown ? 'S' : '') + (r.loaded ? 'L' : '') + r.morph.toFixed(2) + (r.par ? 'p' + r.par.z : '')).join(',')), d: Math.round(cam.distance), q: s.quality.terrainStep });
        }
        const settled = st.settled();
        if (el > secs) { if (settled && settledAt == null) settledAt = el - secs; if (!settled) settledAt = null; }
        if (el < secs + hold) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    });
    const evs = st.events.slice(ev0).map((e) => ({ t: (e.t - T0) / 1000, kind: e.kind, size: e.size }));
    const all = [...pops, ...evs.filter((e) => e.kind !== 'detail-new' && e.kind !== 'window-tile')];
    const byKind = {};
    for (const e of all) { const k = byKind[e.kind] ??= { n: 0, max: 0 }; k.n++; k.max = Math.max(k.max, e.size ?? 0); }
    const counts = {};
    for (const e of evs) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    const f = frames.slice(1).sort((a, b) => a - b);
    const q = (p) => f[Math.min(f.length - 1, Math.floor(p * f.length))];
    const info = s.renderer.info;
    if (globalThis.__benchDebug ?? true) console.log('POPS ' + JSON.stringify(pops.slice(0, 12).map((p) => [p.t.toFixed(1), p.size.toFixed(1), p.why, p.d, p.q])));
    return {
      fps: Math.round(1000 / q(0.5)), p95ms: +q(0.95).toFixed(1), maxms: +f[f.length - 1].toFixed(0),
      long50: f.filter((v) => v > 50).length, settleS: settledAt == null ? 'never' : +settledAt.toFixed(1),
      pops: byKind, loads: counts, groundStepMaxPx: +maxStep.toFixed(2),
      gpu: { geometries: info.memory.geometries, textures: info.memory.textures, tris: info.render.triangles },
      busyAtEnd: Object.fromEntries(Object.entries(st.busy).map(([k, f]) => [k, f()]).filter(([, v]) => v)),
      pendingZ: s.quadTerrain?.pendingLevels?.(),
      level: eng.qualityLevel,
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
    };
  }, { secs: r.secs, hold: r.hold, path: r.path ?? null });
  let profile;
  if (PROFILE) profile = stalls((await cdp.send('Profiler.stop')).profile);
  await ctx.close();
  if (profile) console.log(r.name + ' stalls: ' + profile.stalls + ', ' + profile.stallMs + ' ms, worst ' + profile.worst.join(' ') + '\n inclusive:\n' + profile.incl.map(([ms, k]) => '  ' + ms + '  ' + k).join('\n') + '\n self:\n' + profile.self.map(([ms, k]) => '  ' + ms + '  ' + k).join('\n'));
  const kinds = Object.fromEntries(Object.entries(byHost).map(([k, [n, mb, u]]) => [k, `${n}/${mb.toFixed(1)}MB` + (u.size < n ? ` (${n - u.size} repeats)` : '')]));
  return { run: r.name, firstViewS: +firstView.toFixed(1), ...res, reqs, MB: +(bytes / 1e6).toFixed(1), kinds, errors: errors.slice(0, 3) };
}

// --soft: the bundled Chromium with software GL (no GPU; a few fps, for request and load checks only).
const browser = argv.includes('--soft')
  ? await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info'] })
  : await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-precise-memory-info'] });
const out = [];
for (const r of RUNS) {
  if (ONLY && r.name !== ONLY) continue;
  const res = await run(browser, r);
  out.push(res);
  console.log(JSON.stringify(res));
}
await browser.close();
if (OUT) await writeFile(OUT, JSON.stringify({ base: BASE, cpu: CPU, terrain: TERRAIN, date: new Date().toISOString(), runs: out }, null, 2));
