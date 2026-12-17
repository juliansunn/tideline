// Streamed façades and roofs at fixed lighting. Run against local next dev.
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const base = process.env.BASE ?? 'http://127.0.0.1:3000';
const dir = process.argv[2] ?? 'check-out/materials';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(m.text())) errors.push(m.text()); });
  await page.goto(base + '/explore/37.7946,-122.3940?debug&runtime=stream', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene.firstViewReady, null, { timeout: 90000 });
  await page.evaluate(() => {
    const e = window.__tideline;
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setExag(1);
    e.weatherLocal = null;
    window.__tlDeck.update = function () { this.mesh.visible = false; };
    // Keep wetness but remove rain streaks to inspect the underlying material.
    e.scene.meshes.rain.visible = false;
  });
  await page.waitForFunction(() => window.__tlStats.tiles.filter(t => !t.lite && t.shown).length >= 5,
    null, { timeout: 90000 });
  for (const [name, height, pitch, yaw, hour, rain] of [
    ['street', 5, -0.2, 2.35, 20, 0],
    ['sunset', 5, -0.2, 2.35, 24, 0],
    ['night', 5, -0.2, 2.35, 28, 0],
    ['roofs', 430, 0.66, 2.35, 20, 0],
    ['wet', 430, 0.66, 2.35, 20, 6],
    ['distant', 1100, 0.62, 2.35, 28, 0],
  ]) {
    const image = await page.evaluate(async ({ height, pitch, yaw, hour, rain }) => {
      const e = window.__tideline, s = e.scene;
      const day = Math.floor((e.tides.start + e.tides.end) / 172800) * 86400;
      e.setTime(day + hour * 3600);
      e.setSim({ weather: { cloud: 0.1, rainMm: rain, windMs: 3, windFrom: 270, visKm: 30 } });
      const [x, z] = s.farField.toLocal(-122.3940, 37.7946);
      const distance = Math.max(height, 75), d = distance * Math.cos(pitch);
      const pose = () => ({ distance, pitch, yaw, target: [x - d * Math.sin(yaw),
        s.groundAt(x, z) + height - distance * Math.sin(pitch), z - d * Math.cos(yaw)] });
      Object.assign(s.camera, pose());
      s.rig.apply = () => { s.pose = pose(); };
      for (let i = 0; i < 35; i++) await new Promise(requestAnimationFrame);
      return new Promise(resolve => {
        const render = s.render;
        s.render = function (...args) {
          s.render = render;
          render.apply(this, args);
          resolve(s.canvas.toDataURL().split(',')[1]);
        };
      });
    }, { height, pitch, yaw, hour, rain });
    await writeFile(dir + '/' + name + '.png', Buffer.from(image, 'base64'));
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
