// BASE=http://localhost:3000 node scripts/coast-loading.mjs check-out/46
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const dir = process.argv[2] ?? 'check-out/46';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  for (const [name, lat, lon, endLat, endLon, hour] of [
    ['point', 36.954, -121.974, 36.970, -121.951, 21],
    ['naz', 39.604, -9.083, 39.58, -9.076, 13],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
    page.on('pageerror', err => { console.error(err); process.exitCode = 1; });
    page.on('console', m => {
      if (/Shader Error|GL_INVALID|WebGL: INVALID|VALIDATE_STATUS/.test(m.text())) {
        console.error(m.text());
        process.exitCode = 1;
      }
    });
    const base = process.env.BASE ?? 'http://localhost:3000';
    await page.goto(base + '/explore/' + lat + ',' + lon + '?debug&terrain=window', { waitUntil: 'commit' });
    await page.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 90000 });
    await page.evaluate(hour => {
      const e = window.__tideline;
      e.qualityMode = 'fixed';
      e.applyQuality(0);
      e.setExag(1);
      e.weatherLocal = null;
      // Keep the shoreline visible from above cloud level.
      if (window.__tlDeck) window.__tlDeck.update = function () { this.mesh.visible = false; };
      const t = new Date(e.t * 1000);
      t.setUTCHours(hour, 30, 0, 0);
      e.setTime(+t / 1000);
      e.setSim({ weather: { cloud: 0, rainMm: 0, visKm: 30 } });
      Object.assign(e.scene.camera, { pitch: 0.73, distance: 900, yaw: 0 });
    }, hour);
    await page.waitForTimeout(7000);
    for (const [height, f] of [[300, 0.35], [1000, 0.65], [5000, 1], [500, 1]]) {
      await page.evaluate(([h, lat, lon]) => {
        const s = window.__tideline.scene, [x, z] = s.farField.toLocal(lon, lat);
        Object.assign(s.camera, { distance: h / Math.sin(0.73), target: [x, 0, z] });
      }, [height, lat + (endLat - lat) * f, lon + (endLon - lon) * f]);
      await page.waitForTimeout(380);
      console.log(name, height, await page.evaluate(() => window.__tideline.scene.uniforms.uTileFade.value));
      await page.screenshot({ path: join(dir, name + '-' + height + '.jpg'), quality: 93 });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
