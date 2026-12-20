// Local visual check for #75 even without an AIS key. Supply a moving fix
// through the regular traffic feed and capture the water and boat together.
import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1050, height: 700 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|WebGL: INVALID|VALIDATE_STATUS|Boat models unavailable/.test(m.text())) {
    errors.push(m.text());
    console.error(m.text());
  } });
  await page.route('**/api/traffic/sea*', r => r.fulfill({ json: { ships: [] } }));
  await page.goto((process.env.BASE ?? 'http://localhost:3000') + '/explore/36.94,-122.019?debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__boats?.underway && window.__tideline?.scene.tileProg[4] > .99, null, { timeout: 90000 });
  await page.evaluate(() => {
    const e = window.__tideline, s = e.scene;
    e.setTime(new Date().setUTCHours(20, 0, 0, 0) / 1000);
    e.setSim({ tide: 1, waves: { h: 1.6, period: 11, from: 235 }, weather: { rainMm: 0, windMs: 4, windFrom: 285, cloud: .15 } });
    s.rig.takeOver();
    const [x, z] = s.farField.toLocal(-122.019, 36.94);
    Object.assign(s.camera, { target: [x, 1, z], yaw: 0, pitch: .7, distance: 120 });
    window.__traffic.seaNote = 'no_key';
  });
  await page.waitForFunction(() => !window.__tideline.bakePending && window.__tideline.scene.fade === 1);
  for (const speed of [8, 1.6, 0]) {
    await page.evaluate(sogMs => window.__traffic.takeShips([{ id: 'test', t: Date.now() / 1000, lat: 36.94, lon: -122.019, sogMs, heading: 40, cog: 40, lenM: 18, kind: 37 }]), speed);
    await page.waitForTimeout(1200);
    const shot = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const s = window.__tideline.scene;
      return { drawn: window.__boats.underway.stats.drawn, wakes: s.shared.uWakeCount.value,
        data: s.canvas.toDataURL('image/jpeg', .94).split(',')[1] };
    });
    assert.equal(shot.drawn, 1);
    assert.equal(shot.wakes, speed ? 1 : 0);
    await writeFile('/tmp/tideline-boat-' + speed + '.jpg', Buffer.from(shot.data, 'base64'));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
