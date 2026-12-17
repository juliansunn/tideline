// A/B probe: dense/flight scenarios at forced High quality, uncapped frames; toggles shadows/reflections.
//   node scripts/perf-probe.mjs [scenario]   (against next dev on :3000)
import { chromium } from 'playwright-core';
const SC = [
  { name: 'sf-downtown', at: '37.7946,-122.3999', vp: [1200, 750, 1], cam: { distance: 900, pitch: 0.45 } },
  { name: 'sf-downtown-4k', at: '37.7946,-122.3999', vp: [1920, 1080, 2], cam: { distance: 900, pitch: 0.45 } },
  { name: 'beach-low', at: '36.9547,-122.0251', vp: [1200, 750, 1], cam: { distance: 300, pitch: 0.22 } },
  { name: 'flight-sf', at: '37.7946,-122.3999', vp: [1200, 750, 1], fly: true },
];
const only = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const baseUrl = process.env.BASE ?? (process.argv.includes('--production') ? 'http://127.0.0.1:3005' : 'http://localhost:3000');
const smoke = process.argv.includes('--smoke'); // short visual + WebGL check, no pass toggles
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-precise-memory-info', ...(process.argv.includes('--vsync') ? [] : ['--disable-gpu-vsync', '--disable-frame-rate-limit'])] });
const out = [];
for (const s of SC) {
  if (only && s.name !== only) continue;
  const ctx = await b.newContext({ viewport: { width: s.vp[0], height: s.vp[1] }, deviceScaleFactor: s.vp[2] });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  p.on('console', msg => {
    if (/Shader Error|VALIDATE_STATUS|WebGL: INVALID|GL_INVALID|GL_OUT_OF_MEMORY/i.test(msg.text()) && errs.length < 3) errs.push(msg.text());
  });
  const t0 = Date.now();
  await p.goto(baseUrl + '/explore/' + s.at + (process.argv.includes('--stream') ? '?debug&runtime=stream' : '?debug'), { timeout: 120000 });
  await p.waitForFunction(() => window.__tideline?.scene?.firstViewReady && window.__tlStats, null, { timeout: 120000 });
  const firstView = (Date.now() - t0) / 1000;
  if (s.cam) await p.evaluate((c) => { const cam = window.__tideline.scene.camera; cam.distance = c.distance; cam.pitch = c.pitch; }, s.cam);
  // let it load (or 25 s)
  const settleT = Date.now();
  if (smoke) await p.waitForFunction(() => {
    const sc = window.__tideline.scene;
    return sc.quadTerrain || sc.farField?.underReady;
  }, null, { timeout: 45000 }).catch(() => errs.push('Sharp terrain ring did not settle'));
  await p.waitForFunction(() => window.__tlStats.settled(), null, { timeout: smoke ? 5000 : 25000 }).catch(() => {});
  const settleS = (Date.now() - settleT) / 1000;
  if (s.fly) {
    await p.getByRole('button', { name: /Fly/ }).click();
    await p.getByRole('dialog', { name: 'Pick a ride' }).getByRole('button', { name: /Skylark/ }).click();
    await p.waitForTimeout(2000);
  }
  const res = await p.evaluate(async ({ fly, smoke }) => {
    const eng = window.__tideline, sc = eng.scene;
    eng.qualityMode = 'fixed'; eng.applyQuality(0); await new Promise(d => setTimeout(d, 1500));
    const base = { sh: sc.shadowSize, rf: sc.reflScale };
    const cfgs = fly || smoke ? [['base', base.sh, base.rf]] : [['base', base.sh, base.rf], ['noShadow', 0, base.rf], ['noRefl', base.sh, 0], ['neither', 0, 0], ['base2', base.sh, base.rf]];
    const r = {};
    const ri = sc.renderer.info;
    // Otherwise Three resets on every pass and reports just the tone-map triangle.
    const autoReset = ri.autoReset;
    ri.autoReset = false;
    for (const [nm, sh, rf] of cfgs) {
      sc.shadowSize = sh; sc.reflScale = rf;
      await new Promise(d => setTimeout(d, 800));
      ri.reset();
      const fr = []; let last = performance.now(); const T = last; let calls = 0, tris = 0, n = 0;
      await new Promise(done => { const step = () => { const now = performance.now(); fr.push(now - last); last = now; if (!fly) sc.camera.yaw += 0.003; calls += ri.render.calls; tris += ri.render.triangles; ri.reset(); n++; if (now - T < (smoke ? 3000 : fly ? 20000 : 6000)) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
      const f = (fr.length > 2 ? fr.slice(2) : fr).sort((a, b) => a - b); const q = x => +f[Math.min(f.length - 1, Math.floor(x * f.length))].toFixed(1);
      r[nm] = { fps: Math.round(1000 / q(0.5)), p50: q(0.5), p95: q(0.95), max: q(1), long50: f.filter(v => v > 50).length, calls: Math.round(calls / n), ktris: Math.round(tris / n / 1000) };
    }
    ri.autoReset = autoReset;
    sc.shadowSize = base.sh; sc.reflScale = base.rf;
    return { r, level: eng.qualityLevel, autoReset: sc.renderer.info.autoReset, geoms: ri.memory.geometries, tex: ri.memory.textures, heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6), dom: document.querySelectorAll('*').length };
  }, { fly: !!s.fly, smoke });
  // Count actual draws after timing so instrumentation doesn't affect fps.
  if (process.argv.includes('--geometry')) {
    res.geometry = await p.evaluate(async () => {
      const sc = window.__tideline.scene, r = sc.renderer, ri = r.info;
      const original = r.renderBufferDirect, totals = {};
      const tick = () => new Promise(done => requestAnimationFrame(done));
      await tick();
      r.renderBufferDirect = function(camera, scene, geometry, material, object, group) {
        const pass = camera === sc.viewCamera ? 'main' : camera === sc.reflection?.cam ? 'mirror'
          : camera.isOrthographicCamera ? 'shadow' : 'maps/post';
        const a = geometry.attributes;
        const kind = a.aAnchor ? 'buildings' : a.aRank ? 'trees' : a.aLamp ? 'lamps'
          : a.aUV ? 'terrain' : object === sc.meshes.water ? 'water' : 'other';
        const before = ri.render.triangles;
        original.call(this, camera, scene, geometry, material, object, group);
        const key = pass + '/' + kind;
        totals[key] = (totals[key] ?? 0) + ri.render.triangles - before;
      };
      try {
        for (let i = 0; i < 30; i++) await tick();
      } finally { r.renderBufferDirect = original; }
      return Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Math.round(v / 30)]));
    });
  }
  if (smoke) await p.screenshot({ path: '/tmp/perf-probe-' + s.name + '.jpg', type: 'jpeg', quality: 85 });
  if (s.name === 'sf-downtown') await p.screenshot({ path: '/tmp/perf-probe-sf.jpg', type: 'jpeg', quality: 70 });
  if (process.argv.includes('--check-textures')) {
    res.imagery = await p.evaluate(() => {
      const sc = window.__tideline.scene, tex = sc.shared.uImagery.value;
      const renderer = sc.renderer, gl = renderer.getContext();
      const handle = renderer.properties.get(tex).__webglTexture;
      if (!handle) throw new Error('No aerial texture');
      const canvas = tex.image, ctx = canvas.getContext('2d');
      const w = canvas.width / 3, h = canvas.height / 3;
      // Exercise each source offset on the same composite without waiting
      // for nine independent downloads. Check multiple samples per slot.
      for (let i = 0; i < 9; i++) sc.imageryChanged(1 << i);
      const fb = gl.createFramebuffer(), pixel = new Uint8Array(4);
      const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);
      let samples = 0, changed = 0;
      for (let i = 0; i < 9; i++) for (const t of [0.1, 0.5, 0.9]) {
        const x = Math.floor((i % 3 + t) * w), y = Math.floor((Math.floor(i / 3) + t) * h);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const expected = ctx.getImageData(x, y, 1, 1).data;
        if (pixel.some((v, c) => v !== expected[c])) changed++;
        samples++;
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
      gl.deleteFramebuffer(fb);
      return { samples, changed, error: gl.getError() };
    });
    if (res.imagery.changed || res.imagery.error) errs.push('Aerial texture comparison failed');
  }
  // Optional, after timing: compare both map footprints, with and without
  // ring culling, using identical live geometry, uniforms and camera.
  if (process.argv.includes('--check-heights')) {
    res.heights = await p.evaluate(() => {
      const sc = window.__tideline.scene, far = sc.farField, renderer = sc.renderer;
      const gl = renderer.getContext(), prev = renderer.getRenderTarget();
      const draw = sc.shared.uGDraw.value, saved = draw.clone();
      const results = [];
      for (const map of [sc.ringMap, sc.groundMap]) {
        if (!map?.bounds || !map.rt) continue;
        const rt = map.rt.clone(), n = map.size;
        draw.set(...map.bounds);
        const render = () => {
          renderer.setRenderTarget(rt);
          renderer.render(far.heightGroup, map.cam);
          const triangles = renderer.info.render.triangles;
          const strip = new Float32Array(n * 64 * 4), data = new Float32Array(n * n);
          for (let row = 0; row < n; row += 64) {
            gl.readPixels(0, row, n, 64, gl.RGBA, gl.FLOAT, strip);
            for (let i = 0; i < n * 64; i++) data[row * n + i] = strip[i * 4];
          }
          if (gl.getError() !== gl.NO_ERROR) throw new Error('Height readback failed');
          return { triangles, data };
        };
        for (const r of far.rings) {
          r.hMesh.visible = r.shown;
          r.hMesh.geometry.setDrawRange(0, Infinity);
        }
        const full = render();
        far.prepareHeights(map.bounds);
        const crop = render();
        let changed = 0;
        for (let i = 0; i < full.data.length; i++) if (full.data[i] !== crop.data[i]) changed++;
        results.push({ full: full.triangles, cropped: crop.triangles, pixels: full.data.length, changed });
        renderer.setRenderTarget(prev);
        rt.dispose();
      }
      draw.copy(saved);
      return results;
    });
    if (!res.heights.length || res.heights.some(h => !h.full || h.changed)) errs.push('Height comparison failed');
  }
  out.push({ name: s.name, firstView, settleS, ...res, errs: errs.slice(0, 3) });
  console.log(JSON.stringify(out.at(-1)));
  await ctx.close();
}
await b.close();
if (out.some(s => s.errs.length)) process.exitCode = 1;
