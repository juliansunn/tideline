// Exercise both sea controls at the Golden Gate. Save comparable stills of
// the channel, exposed shelf, complete drain and a positive rise.
import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|WebGL: INVALID|VALIDATE_STATUS/.test(m.text())) {
    errors.push(m.text());
    console.error(m.text());
  } });
  await page.goto((process.env.BASE ?? 'http://localhost:3000') + '/explore/37.808,-122.492?debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene.tileProg[4] > .99, null, { timeout: 90000 });
  await page.evaluate(() => {
    const e = window.__tideline, s = e.scene;
    // Keep the actual forecast cloud deck out of the comparison.
    Object.defineProperty(window.__tlDeck, 'enabled', { get: () => false, set() {} });
    e.weatherLocal = null;
    e.setTime(new Date().setUTCHours(20, 0, 0, 0) / 1000);
    e.setSim({ tide: 1, weather: { rainMm: 0, cloud: 0, humidityPct: 35, visKm: 80 } });
    s.rig.takeOver();
    const [x, z] = s.farField.toLocal(-122.492, 37.808);
    Object.assign(s.camera, { target: [x, 0, z], yaw: 1.57, pitch: .63, distance: 4600 });
  });
  // Require the surveyed deep channel in the view. Unrelated surveys at
  // the edge of the window may still be queued.
  await page.waitForFunction(() => window.__tideline.scene.minElev < -80 && window.__tideline.scene.tilesComplete, null, { timeout: 90000 });
  const wet = [];
  for (const feet of [0, -40, -400, -36100, 50]) {
    await page.getByRole('button', { name: 'World settings' }).click();
    const input = page.getByLabel('Sea level change in feet');
    if (!(await input.isVisible())) await page.getByText('Sea', { exact: true }).click();
    if (feet === -400) await page.locator('#sim-rise').press('Home');
    else await input.fill(String(feet));
    await page.waitForFunction(ft => {
      const e = window.__tideline;
      return Math.abs(e.floodedLevel - (ft * .3048 + 1)) < .01;
    }, feet);
    await page.locator('.drawer-toggle').click();
    await page.waitForTimeout(850);
    const shot = await page.evaluate(async () => {
      const e = window.__tideline, s = e.scene;
      let n = 0;
      for (let i = 0; i < e.mask.length; i += 2) if (e.mask[i] === 255) n++;
      await new Promise(requestAnimationFrame);
      return { level: s.level, n, data: s.canvas.toDataURL('image/jpeg', .94).split(',')[1] };
    });
    console.log(feet, shot.level, shot.n);
    wet.push(shot.n);
    await writeFile('/tmp/tideline-drain-' + feet + '.jpg', Buffer.from(shot.data, 'base64'));
  }
  assert(wet[0] > wet[1] && wet[1] > wet[2] && wet[3] === 0 && wet[4] > wet[0]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
