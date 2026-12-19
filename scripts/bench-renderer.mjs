// Run against a local production build with BASE=http://localhost:3161.
// Auto and High are complete frames. Other modes omit one category on High.
// Use MODES=auto,high,high for before/after runs without omissions.
import { chromium } from 'playwright-core';


const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 750 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => { console.error(error); process.exitCode = 1; });
  page.on('console', msg => {
    if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(msg.text())) {
      console.error(msg.text());
      process.exitCode = 1;
    }
  });
  const base = process.env.BASE ?? 'http://localhost:3000';
  await page.goto(base + '/explore/36.974,-122.026?debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 90000 });
  await page.evaluate(() => {
    const e = window.__tideline;
    e.setExag(1);
    e.weatherLocal = null;
    const t = new Date(e.t * 1000);
    t.setUTCHours(21, 30, 0, 0);
    e.setTime(+t / 1000);
    e.setSim({ weather: { cloud: 0, rainMm: 0, visKm: 30 } });
    Object.assign(e.scene.camera, { pitch: 0.73, distance: 1500, yaw: 0 });
  });
  await page.waitForTimeout(25000);
  const defaults = ['auto', 'high', 'trees', 'buildings', 'terrain', 'water', 'mirror', 'high'];
  const modes = process.env.MODES?.split(',') ?? defaults;
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  for (const mode of modes) {
    if (!defaults.includes(mode) && mode !== 'other') throw Error('Unknown mode ' + mode);
    console.log(await page.evaluate(async mode => {
      const e = window.__tideline, s = e.scene, renderer = s.renderer;
      if (mode === 'auto') e.qualityMode = 'auto';
      else if (e.qualityMode !== 'fixed') {
        e.qualityMode = 'fixed';
        e.applyQuality(0);
      }
      s.camera.yaw = 0;
      const draw = renderer.renderBufferDirect, reflection = s.reflScale;
      if (mode === 'mirror') s.reflScale = 0;
      const counts = {};
      renderer.renderBufferDirect = function(camera, scene, geometry, material, object, group) {
        const a = geometry.attributes;
        const kind = a.aAnchor ? 'buildings' : a.aRank ? 'trees' : object === s.meshes.water ? 'water' :
          a.aUV ? 'terrain' : 'other';
        if (camera === s.viewCamera && mode === kind) return;
        const before = renderer.info.render.triangles;
        draw.call(this, camera, scene, geometry, material, object, group);
        const pass = camera === s.viewCamera ? kind : camera === s.reflection?.cam ? 'reflected' : 'aux';
        counts[pass] = (counts[pass] ?? 0) + renderer.info.render.triangles - before;
      };
      await new Promise(resolve => setTimeout(resolve, 1800));
      const tick = () => new Promise(requestAnimationFrame);
      const start = await tick(), times = [];
      for (const k in counts) counts[k] = 0;
      let last = start;
      while (last - start < 5000) {
        const now = await tick();
        times.push(now - last);
        last = now;
        s.camera.yaw = (now - start) * 0.00004;
      }
      renderer.renderBufferDirect = draw;
      s.reflScale = reflection;
      for (const k in counts) counts[k] = Math.round(counts[k] / times.length / 1000);
      times.sort((a, b) => a - b);
      return { mode, rung: e.qualityLevel, fps: Math.round(times.length * 10000 / (last - start)) / 10,
        p95: +times[Math.floor(times.length * .95)].toFixed(1), max: +times.at(-1).toFixed(1), ktris: counts };
    }, mode));
  }
} finally {
  await browser.close();
}
