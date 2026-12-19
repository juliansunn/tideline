// Run against a local production build with BASE=http://localhost:3146.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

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
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setExag(1);
    e.weatherLocal = null;
    const t = new Date(e.t * 1000);
    t.setUTCHours(21, 30, 0, 0);
    e.setTime(+t / 1000);
    e.setSim({ weather: { cloud: 0, rainMm: 0, visKm: 30 } });
    Object.assign(e.scene.camera, { pitch: 0.73, distance: 1500, yaw: 0 });
  });
  await page.waitForTimeout(25000);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const runs = ['hold', 'pan', 'hold', 'pan'];
  if (process.env.CONTROL) runs.push('off', 'off');
  for (const run of runs) {
    if (run === 'off') {
      await page.evaluate(() => {
        const s = window.__tideline.scene;
        s.camera.yaw = 0;
        s.shadowSize = 0;
      });
      await page.waitForTimeout(900);
    }
    const sample = await page.evaluate(async pan => {
      const s = window.__tideline.scene, frames = [];
      const start = await new Promise(requestAnimationFrame);
      let last = start, near = s.shadow.draws, far = (s.farShadow?.draws ?? 0);
      let both = 0;
      const initialNear = near, initialFar = far;
      while (last - start < 5000) {
        const now = await new Promise(requestAnimationFrame);
        frames.push(now - last);
        if (near !== s.shadow.draws && far !== (s.farShadow?.draws ?? 0)) both++;
        near = s.shadow.draws;
        far = (s.farShadow?.draws ?? 0);
        last = now;
        if (pan) s.camera.yaw = (now - start) * 0.00004;
      }
      frames.sort((a, b) => a - b);
      return {
        pan, size: s.shadowSize, farSize: s.farShadow?.size ?? 0, casters: s.farShadow?.drawn ?? s.shadow.drawn, frames: frames.length,
        near: near - initialNear, far: far - initialFar, both,
        fps: frames.length * 1000 / (last - start),
        p95: frames[Math.floor(frames.length * 0.95)], max: frames.at(-1),
      };
    }, run !== 'hold');
    console.log(sample);
    if (run === 'off') {
      assert.equal(sample.near + sample.far, 0);
      continue;
    }
    assert.equal(sample.size, 2048);
    assert(sample.casters > 0);
    if (!process.env.BASELINE) assert.equal(sample.farSize, 1024);
  }
  if (!process.env.BASELINE) {
    for (const rung of [1, 8, 0]) {
      const state = await page.evaluate(async level => {
        const e = window.__tideline, s = e.scene;
        e.applyQuality(level);
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        return [s.shadowSize, s.farShadow?.size ?? 0, s.uniforms.uShadowFarOff.value > 0];
      }, rung);
      assert.deepEqual(state, [rung === 8 ? 512 : 2048, rung === 0 ? 1024 : 0, rung === 0]);
    }
  }
} finally {
  await browser.close();
}
