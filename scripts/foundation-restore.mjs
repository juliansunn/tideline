// Destructive only to this fresh test tab. Observe the old loop and any replacement.
import { openBenchPage } from './bench-browser.mjs';
import { mkdir, writeFile } from 'node:fs/promises';

const [dir, base = 'http://127.0.0.1:3287', mode = 'default'] = process.argv.slice(2);
const query = { default: '', quad: '&terrain=quad', stream: '&runtime=stream' }[mode];
if (!dir || typeof query !== 'string' || process.env.CDP) throw Error('Use local Chrome, OUT [BASE] [default|quad|stream]');
await mkdir(dir, { recursive: true });
const { page, version, close } = await openBenchPage({ width: 680, height: 480 }, 1);
const report = { mode, version, errors: [], checks: [] };
page.on('pageerror', error => report.errors.push(error.message));
try {
  await page.addInitScript(() => {
    localStorage.setItem('tl-craft', 'skylark');
    localStorage.setItem('tl-fly-coach', '1');
  });
  await page.goto(base + '/explore/36.9517,-122.0368?debug&rung=4' + query, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene.firstViewReady && window.__plane);
  for (const phase of ['explore', 'flight']) {
    if (phase === 'flight') {
      await page.getByRole('button', { name: /Fly/ }).click();
      await page.waitForFunction(() => window.__plane.active);
      await page.waitForTimeout(500);
    }
    await page.evaluate(() => {
      const engine = window.__tideline;
      const canvas = engine.scene.canvas;
      const ext = engine.scene.renderer.getContext().getExtension('WEBGL_lose_context');
      if (!ext) throw Error('WEBGL_lose_context unavailable');
      const events = [];
      for (const type of ['webglcontextlost', 'webglcontextrestored'])
        canvas.addEventListener(type, () => events.push(type), { once: true });
      const s = engine.scene;
      const where = s.farField.lonLat(s.camera.target[0], s.camera.target[2]);
      window.probe = { engine, ext, events, where };
      ext.loseContext();
    });
    await page.waitForFunction(() => window.probe.events.includes('webglcontextlost'));
    await page.waitForTimeout(500);
    await page.evaluate(() => window.probe.ext.restoreContext());
    await page.waitForFunction(() => {
      const e = window.__tideline;
      return e && e !== window.probe.engine && e.scene.firstViewReady;
    }, null, { timeout: 60000 });
    for (const ms of [250, 750]) {
      await page.waitForTimeout(ms);
      report.checks.push(await page.evaluate(() => {
        const e = window.__tideline, r = e.scene.renderer;
        return {
          before: window.probe.where, after: e.scene.farField.lonLat(e.scene.camera.target[0], e.scene.camera.target[2]),
          flying: window.__plane.active, events: window.probe.events, replaced: e !== window.probe.engine,
          lost: r.getContext().isContextLost(), frame: r.info.render.frame, ready: e.scene.firstViewReady,
        };
      }));
    }
    const [a, b] = report.checks.slice(-2);
    if (report.errors.length || b.lost || !b.events.includes('webglcontextrestored') || b.flying ||
        !b.ready || b.frame <= a.frame || b.before.some((x, i) => Math.abs(x - b.after[i]) > 0.001))
      process.exitCode = 1;
  }
  await page.screenshot({ path: dir + '/restore.jpg' });
} finally {
  await close();
  console.log(report);
  await writeFile(dir + '/restore.json', JSON.stringify(report, null, 2));
}
