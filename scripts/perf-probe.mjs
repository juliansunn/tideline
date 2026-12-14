// A/B probe: dense/flight scenarios at forced High quality, uncapped frames; toggles shadows/reflections.
//   node scripts/perf-probe.mjs [scenario]   (against next dev on :3000)
import { chromium } from 'playwright-core';
const SC = [
  { name: 'sf-downtown', at: '37.7946,-122.3999', vp: [1200, 750, 1], cam: { distance: 900, pitch: 0.45 } },
  { name: 'sf-downtown-4k', at: '37.7946,-122.3999', vp: [1920, 1080, 2], cam: { distance: 900, pitch: 0.45 } },
  { name: 'beach-low', at: '36.9547,-122.0251', vp: [1200, 750, 1], cam: { distance: 300, pitch: 0.22 } },
  { name: 'flight-sf', at: '37.7946,-122.3999', vp: [1200, 750, 1], fly: true },
];
const only = process.argv[2];
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-precise-memory-info', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const out = [];
for (const s of SC) {
  if (only && s.name !== only) continue;
  const ctx = await b.newContext({ viewport: { width: s.vp[0], height: s.vp[1] }, deviceScaleFactor: s.vp[2] });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const t0 = Date.now();
  await p.goto((process.env.BASE ?? 'http://localhost:3000') + '/explore/' + s.at + '?debug', { timeout: 120000 });
  await p.waitForFunction(() => window.__tideline?.scene?.firstViewReady && window.__tlStats, null, { timeout: 120000 });
  const firstView = (Date.now() - t0) / 1000;
  if (s.cam) await p.evaluate((c) => { const cam = window.__tideline.scene.camera; cam.distance = c.distance; cam.pitch = c.pitch; }, s.cam);
  // let it load (or 25 s)
  const settleT = Date.now();
  await p.waitForFunction(() => window.__tlStats.settled(), null, { timeout: 25000 }).catch(() => {});
  const settleS = (Date.now() - settleT) / 1000;
  if (s.fly) { await p.getByRole('button', { name: /Fly/ }).click().catch(e => errs.push('fly ' + e.message)); await p.waitForTimeout(2000); }
  const res = await p.evaluate(async ({ fly }) => {
    const eng = window.__tideline, sc = eng.scene;
    eng.qualityMode = 'fixed'; eng.applyQuality(0); await new Promise(d => setTimeout(d, 1500));
    const base = { sh: sc.shadowSize, rf: sc.reflScale };
    const cfgs = fly ? [['base', base.sh, base.rf]] : [['base', base.sh, base.rf], ['noShadow', 0, base.rf], ['noRefl', base.sh, 0], ['neither', 0, 0], ['base2', base.sh, base.rf]];
    const r = {};
    const ri = sc.renderer.info;
    for (const [nm, sh, rf] of cfgs) {
      sc.shadowSize = sh; sc.reflScale = rf;
      await new Promise(d => setTimeout(d, 800));
      const fr = []; let last = performance.now(); const T = last; let calls = 0, tris = 0, n = 0;
      await new Promise(done => { const step = () => { const now = performance.now(); fr.push(now - last); last = now; if (!fly) sc.camera.yaw += 0.003; calls += ri.render.calls; tris += ri.render.triangles; n++; if (now - T < (fly ? 20000 : 6000)) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
      const f = fr.slice(2).sort((a, b) => a - b); const q = x => +f[Math.min(f.length - 1, Math.floor(x * f.length))].toFixed(1);
      r[nm] = { fps: Math.round(1000 / q(0.5)), p50: q(0.5), p95: q(0.95), max: q(1), long50: f.filter(v => v > 50).length, calls: Math.round(calls / n), ktris: Math.round(tris / n / 1000) };
    }
    sc.shadowSize = base.sh; sc.reflScale = base.rf;
    return { r, level: eng.qualityLevel, autoReset: sc.renderer.info.autoReset, geoms: ri.memory.geometries, tex: ri.memory.textures, heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6), dom: document.querySelectorAll('*').length };
  }, { fly: !!s.fly });
  if (s.name === 'sf-downtown') await p.screenshot({ path: '/tmp/perf-probe-sf.jpg', type: 'jpeg', quality: 70 });
  out.push({ name: s.name, firstView, settleS, ...res, errs: errs.slice(0, 3) });
  console.log(JSON.stringify(out.at(-1)));
  await ctx.close();
}
await b.close();
