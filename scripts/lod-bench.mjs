// Streaming / LOD bench: scripted camera runs in real Chrome (GPU) against a
// dev server, reporting frame times, time until everything wanted is loaded,
// and every visible swap ("pop"): ground that jumps under a fixed point,
// detail tiles rebuilt in view, horizon rings swapped, window tiles arriving.
//   node scripts/lod-bench.mjs [--base URL] [--cpu 4] [--only name] [--out file.json]
import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const BASE = opt('--base', 'http://localhost:3000');
const CPU = Number(opt('--cpu', 1));
const ONLY = opt('--only', '');
const OUT = opt('--out', '');
const SC = '36.9547,-122.0251'; // Santa Cruz: town, cliffs, hills behind

// Each run: where to start, then a camera path (t in 0..1 → camera), then a hold.
const RUNS = [
  { name: 'cold-beach', at: SC, secs: 0, hold: 25 },
  { name: 'zoom-in', at: SC, secs: 10, hold: 10, path: 'zoom' },
  { name: 'low-pass', at: SC, secs: 40, hold: 8, path: 'low' },
  { name: 'cruise', at: SC, secs: 40, hold: 8, path: 'cruise' },
];

async function run(browser, r) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 750 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.text().startsWith('POPS')) console.log(r.name, m.text()); });
  let reqs = 0, bytes = 0;
  page.on('response', async (res) => { reqs++; bytes += Number(res.headers()['content-length'] ?? 0); });
  if (CPU > 1) { const s = await ctx.newCDPSession(page); await s.send('Emulation.setCPUThrottlingRate', { rate: CPU }); }
  const t0 = Date.now();
  await page.goto(BASE + '/explore/' + r.at, { timeout: 120000 });
  await page.waitForFunction(() => window.__tideline?.scene?.farField && window.__tlStats, null, { timeout: 120000 });
  const firstView = (Date.now() - t0) / 1000;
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
          if (worst > px) pops.push({ t: el, kind: 'ground', size: worst, why: why + ' rings:' + far.rings.map((r) => r.z + (r.shown ? 'S' : '') + (r.loaded ? 'L' : '') + r.morph.toFixed(2) + (r.par ? 'p' + r.par.z : '')).join(','), d: Math.round(cam.distance), q: s.quality.terrainStep });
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
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
    };
  }, { secs: r.secs, hold: r.hold, path: r.path ?? null });
  await ctx.close();
  return { run: r.name, firstViewS: +firstView.toFixed(1), ...res, reqs, MB: +(bytes / 1e6).toFixed(1), errors: errors.slice(0, 3) };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-precise-memory-info'] });
const out = [];
for (const r of RUNS) {
  if (ONLY && r.name !== ONLY) continue;
  const res = await run(browser, r);
  out.push(res);
  console.log(JSON.stringify(res));
}
await browser.close();
if (OUT) await writeFile(OUT, JSON.stringify({ base: BASE, cpu: CPU, date: new Date().toISOString(), runs: out }, null, 2));
