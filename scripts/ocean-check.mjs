// node scripts/ocean-check.mjs [--before] [--production] [--wharf-only] [--trees] [--mirror] [--diagnostics] [--passes] [--compare-water=path/to/previous/shaders.ts]
// BASE sets the local server URL. RUNG defaults to Medium (3) for comparisons and High (0) otherwise.
import { chromium } from 'playwright-core';
import { compareWater } from './water-comparison.mjs';
const port = process.argv.includes('--production') ? 3005 : 3000;
const base = process.env.BASE ?? `http://localhost:${port}`;
const compare = process.argv.find(a => a.startsWith('--compare-water='));
const tag = process.argv.includes('--before') ? 'before' : 'after';
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
  page.on('pageerror', e => { console.error(e.message); process.exitCode = 1; });
  page.on('console', m => {
    if (/Shader Error|GL_INVALID|WebGL: INVALID|VALIDATE_STATUS|Trying to use \d+ texture units/.test(m.text())) {
      console.error(m.text().slice(0, 1600));
      process.exitCode = 1;
    }
  });
  if (process.argv.includes('--diagnostics')) {
    const failed = new Set();
    page.on('requestfailed', req => {
      const host = new URL(req.url()).host;
      if (!failed.has(host)) console.warn(host, req.failure());
      failed.add(host);
    });
    const status = setInterval(async () => {
      if (page.isClosed()) return;
      console.log(await page.evaluate(() => {
        const s = window.__tideline?.scene;
        return s ? { rings: s.farField?.rings.map(r => [r.z, r.loaded, r.shown]), tile: s.tileProg[4],
          layers: s.layers.children.length } : document.body.innerText.slice(0, 160);
      }).catch(() => 'Waiting for scene'));
    }, 15000);
    status.unref();
  }
  await page.goto(`${base}/explore/36.9593,-122.0190?debug`, { timeout: 120000 });
  await page.waitForFunction(() => window.__tideline?.scene?.farField?.underReady, null, { timeout: 180000 });
  await page.addStyleTag({ content: '.world-labels,.place-chip,.chart-wrap,.hud,header,nav,.overlay {visibility:hidden!important}' });
  await page.evaluate(rung => {
    const eng = window.__tideline;
    eng.qualityMode = 'fixed';
    eng.applyQuality(rung);
  }, Number(process.env.RUNG ?? (compare ? 3 : 0)));
  for (const [name, distance, pitch, yaw] of [
    ['coast', 4500, .75, .35], ['bay', 18000, 1.22, 0],
    ['out', 11000, .36, Math.PI], ['high', 65000, 1.18, .4], ['region', 240000, .92, .4],
    ['return', 520, .17, .56],
  ]) {
    if (process.argv.includes('--wharf-only') && name !== 'return') continue;
    await page.evaluate(({distance, pitch, yaw}) => {
      const s = window.__tideline.scene;
      const [x,z] = distance < 1000 ? s.farField.toLocal(-122.0178, 36.9578) : s.farField.toLocal(-122.019, 36.94);
      Object.assign(s.camera, { distance, pitch, yaw, target:[x,0,z] });
    }, {distance, pitch, yaw});
    if (name === 'return') await page.waitForFunction(() => {
      const s = window.__tideline.scene;
      return s.nearOn && s.tileProg[4] > .99 && s.farField.underReady && s.waveFade === 1;
    }, null, { timeout: 120000 });
    await page.waitForTimeout(name === 'coast' || name === 'return' ? 9500 : 3800);
    console.log(name, await page.evaluate(async () => {
      const s = window.__tideline.scene, info = s.renderer.info;
      const ground = s.groundMap.version, rings = s.ringMap.version;
      const prev = info.autoReset;
      info.autoReset = false;
      info.reset();
      const times = [];
      let t = performance.now();
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        times.push(now - t);
        t = now;
      }
      info.autoReset = prev;
      times.sort((a,b) => a - b);
      if (s.viewRange > 5000 && s.groundMap.version !== ground) throw new Error('Unused structure height pass');
      if (!s.nearOn && s.ringMap.version !== rings) throw new Error('Unused window height pass');
      return { height: Math.round(s.eye()[1]), near: s.nearOn, p50: times[30].toFixed(1),
        p95: times[57].toFixed(1), triangles: Math.round(info.render.triangles / 60) };
    }));
    await page.screenshot({ path: `/tmp/ocean-${tag}-${name}.jpg`, quality: 94 });
  }
  if (compare) console.log('Water ABBA', await compareWater(page, compare.slice('--compare-water='.length)));
  if (process.argv.includes('--passes')) {
    // Isolate draw costs without reloading the coast. Submission time includes
    // driver backpressure, so compare wall times too, especially on Metal.
    for (const omit of ['none', 'water', 'layers', 'post', 'draws', 'none']) {
      console.log(omit, await page.evaluate(async omit => {
        const s = window.__tideline.scene, r = s.renderer;
        const render = r.render, post = s.post;
        let submit = 0;
        r.render = function(scene, camera) {
          if (omit === 'draws') return;
          const water = s.meshes.water, layers = s.layers;
          const w = water.visible, l = layers.visible;
          if (omit === 'water') water.visible = false;
          if (omit === 'layers') layers.visible = false;
          const start = performance.now();
          try { render.call(this, scene, camera); }
          finally {
            submit += performance.now() - start;
            water.visible = w;
            layers.visible = l;
          }
        };
        if (omit === 'post') s.post = null;
        try {
          for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
          submit = 0;
          const start = performance.now();
          for (let i = 0; i < 60; i++) await new Promise(requestAnimationFrame);
          return { meanMs: ((performance.now() - start) / 60).toFixed(2),
            submitMs: (submit / 60).toFixed(2) };
        } finally { r.render = render; s.post = post; }
      }, omit));
    }
  }
  if (process.argv.includes('--mirror')) {
    console.log('Reflection passes', await page.evaluate(async () => {
      const s = window.__tideline.scene, r = s.renderer;
      const render = r.render, yaw = s.camera.yaw, cadence = s.reflEvery;
      let mirrors = 0;
      r.render = function(scene, camera) {
        if (camera === s.reflection.cam) mirrors++;
        return render.call(this, scene, camera);
      };
      const sample = async (frames, moving = false) => {
        mirrors = 0;
        const start = performance.now();
        for (let i = 0; i < frames; i++) {
          if (moving) s.camera.yaw += 0.002;
          await new Promise(requestAnimationFrame);
        }
        return { frames, mirrors, meanMs: (performance.now() - start) / frames };
      };
      try {
        const still = await sample(60);
        s.reflEvery = 1;
        const baseline = await sample(60);
        s.reflEvery = cadence;
        const moving = await sample(20, true);
        if (!still.mirrors || still.mirrors >= baseline.mirrors || moving.mirrors < 19)
          throw new Error(JSON.stringify({ still, baseline, moving }));
        return { still, baseline, moving };
      } finally {
        r.render = render;
        s.camera.yaw = yaw;
        s.reflEvery = cadence;
      }
    }));
  }
  if (process.argv.includes('--trees')) {
    // Use the same loaded tiles. Switch only the tree draw range at submission.
    await page.waitForFunction(() => window.__tlStats.settled(), null, {timeout: 20000}).catch(() => {});
    for (const full of [true, false, false, true]) {
      console.log(await page.evaluate(async full => {
        const s = window.__tideline.scene, r = s.renderer;
        const tick = () => new Promise(requestAnimationFrame);
        const draw = r.renderBufferDirect, totals = {};
        const times = [];
        let count = false;
        r.renderBufferDirect = function(camera, scene, g, material, obj, group) {
          const start = g.drawRange.start, size = g.drawRange.count;
          const tree = g.userData.fullIndices;
          if (tree && full) g.setDrawRange(0, tree);
          const before = r.info.render.triangles;
          draw.call(this, camera, scene, g, material, obj, group);
          if (count) {
            const pass = camera === s.viewCamera ? 'main' : camera === s.reflection.cam ? 'mirror'
              : camera.isOrthographicCamera ? 'shadow' : 'other';
            const a = g.attributes;
            const kind = tree ? 'trees' : a.aAnchor ? 'buildings' : a.aLamp ? 'lamps'
              : obj === s.meshes.water ? 'waves' : a.aUV ? 'terrain' : 'other';
            const key = pass + '/' + kind;
            totals[key] = (totals[key] ?? 0) + r.info.render.triangles - before;
            if (tree) {
              // Counterfactual cost for the exact same instances, even as tiles stream.
              totals.fullTreeCost = (totals.fullTreeCost ?? 0) + tree / 3 * g.instanceCount;
              totals.selectedTreeCost = (totals.selectedTreeCost ?? 0) + size / 3 * g.instanceCount;
            }
          }
          if (tree && full) g.setDrawRange(start, size);
        };
        try {
          for (let i = 0; i < 5; i++) await tick();
          let t = performance.now();
          count = true;
          for (let i = 0; i < 40; i++) {
            await tick();
            const now = performance.now();
            times.push(now - t);
            t = now;
          }
          count = false;
          times.sort((a,b) => a-b);
          for (const k in totals) totals[k] = Math.round(totals[k] / times.length);
          if (!totals.fullTreeCost) throw new Error('No tree geometry loaded');
          return { full, p50: times[20].toFixed(1), p95: times[37].toFixed(1), totals };
        } finally { r.renderBufferDirect = draw; }
      }, full));
    }
  }
} finally { await browser.close(); }
