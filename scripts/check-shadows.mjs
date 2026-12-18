// Run with BASE=http://localhost:3000 node scripts/check-shadows.mjs /tmp
// Auto plus both Lowest rungs at Santa Cruz, then the same view with shadows disabled.
import { chromium } from 'playwright-core';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
  const base = process.env.BASE ?? 'http://localhost:3000';
  await page.goto(base + '/explore/36.974,-122.026?debug', { timeout: 90000 });
  await page.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 90000 });
  await page.evaluate(() => {
    const e = window.__tideline;
    Object.assign(e.scene.camera, { pitch: 1.1, distance: 450 });
    const t = new Date(e.t * 1000);
    t.setUTCHours(21, 30, 0, 0);
    e.setTime(t.getTime() / 1000);
    e.setSim({ weather: { cloud: 0, rainMm: 0 } });
  });
  await page.waitForFunction(() => window.__tideline?.scene?.shadow?.drawn > 0, null, { timeout: 60000 });
  await page.waitForTimeout(10000);
  for (const level of ['auto', 8, 9, 'off']) {
    const result = await page.evaluate(async (level) => {
      const e = window.__tideline, s = e.scene;
      if (level === 'off') s.shadowSize = 0;
      else if (level !== 'auto') {
        e.qualityMode = 2; // freeze the governor
        e.applyQuality(level);
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
      const draws = s.shadow?.draws ?? 0;
      const intervals = [];
      let last = await new Promise(requestAnimationFrame);
      const start = last;
      do {
        const now = await new Promise(requestAnimationFrame);
        intervals.push(now - last);
        last = now;
      } while (last - start < 3000);
      return {
        rung: e.qualityLevel, size: s.shadowSize, strength: s.uniforms.uShadowOn.value,
        casters: s.shadow?.drawn, redraws: (s.shadow?.draws ?? 0) - draws,
        fps: Math.round(intervals.length * 1000 / (last - start)), worstMs: Math.round(Math.max(...intervals)),
      };
    }, level);
    console.log(level, result);
    if (process.argv[2]) await page.screenshot({ path: join(process.argv[2], 'shadow-' + level + '.png') });
    if (level === 'off') assert.equal(result.strength, 0);
    else assert(result.size > 0 && result.strength > 0 && result.casters > 0, 'No detail shadows at ' + level);
  }
} finally {
  await browser.close();
}
