// Local visual check for #75 even without an AIS key. Supply a moving vessel
// to the fleet and capture the water and boat together.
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
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setTime(new Date().setUTCHours(20, 0, 0, 0) / 1000);
    e.setSim({ tide: 1, waves: { h: 1.6, period: 11, from: 235 }, weather: { rainMm: 0, windMs: 4, windFrom: 285, cloud: .15 } });
    s.rig.takeOver();
    const [x, z] = s.farField.toLocal(-122.019, 36.94);
    Object.assign(s.camera, { target: [x, 1, z], yaw: -1.2, pitch: .8, distance: 95 });
    const layer = window.__boats, render = layer.update.bind(layer);
    layer.update = rung => {
      const speed = window.testSpeed ?? 0, heading = 40 * Math.PI / 180;
      const d = speed * (performance.now() - window.startedAt) / 1000 || 0;
      if (window.marina) return render(rung, window.marina);
      render(rung, [{ x: x + d * Math.sin(heading), z: z - d * Math.cos(heading),
        heading, length: 18, speed, seed: 7, type: 'motor' }]);
    };
  });
  // A new survey can start another bake immediately after the previous
  // one completes. An active field is enough even during the crossfade.
  await page.waitForFunction(() => window.__tideline.fields.some(Boolean) && window.__tideline.scene.fade > 0, null, { timeout: 90000 });
  for (const speed of [8, 1.6, 0]) {
    await page.evaluate(v => { window.testSpeed = v; window.startedAt = performance.now(); }, speed);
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
  // Freeze all uniforms and render only the receiver for both reads. The
  // hull cannot explain any pixel difference when it is hidden in both.
  const result = await page.evaluate(() => {
    const s = window.__tideline.scene, fleet = window.__boats.underway;
    const r = s.renderer, gl = r.getContext(), shadow = s.shadow;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const sample = cast => {
      fleet.visible = cast;
      shadow.invalidate();
      shadow.render(r, s.layers, 0);
      fleet.visible = false;
      s.post?.begin();
      r.render(s.scene, s.viewCamera);
      s.post?.end();
      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    const before = sample(false), count = shadow.drawn, after = sample(true);
    fleet.visible = true;
    let darker = 0;
    for (let i = 0; i < before.length; i += 4) {
      if (before[i+1] - after[i+1] > 5) darker++;
    }
    return { extraDraws: shadow.drawn - count, darker };
  });
  console.log('Boat shadow', result);
  assert.equal(result.extraDraws, 1);
  assert.ok(result.darker > 50, 'the boat must darken water pixels');

  // BENCH=1 compares casting off/on/on/off with identical visible hulls.
  if (process.env.BENCH) {
    await page.evaluate(() => {
      const boat = window.__boats.underway.instances[0];
      window.marina = Array.from({ length: 48 }, (_, i) => ({
        ...boat, x: boat.x + (i % 8 - 3.5) * 12, z: boat.z + (Math.floor(i / 8) - 2.5) * 23,
        seed: i, heading: 0, length: 10, type: i % 2 ? 'sail' : 'motor',
      }));
      Object.assign(window.__tideline.scene.camera, { yaw: 0, distance: 220 });
    });
    await page.waitForTimeout(4000);
    for (const enabled of [false, true, true, false]) {
      console.log(await page.evaluate(async cast => {
        const fleet = window.__boats.underway, shadow = window.__tideline.scene.shadow;
        for (const mesh of fleet.children) mesh.userData.caster = cast && 'boat';
        const tick = () => new Promise(requestAnimationFrame);
        const frames = [];
        let last = await tick();
        const start = last, draws = shadow.draws;
        while (last - start < 3000) {
          const next = await tick();
          frames.push(next - last);
          last = next;
        }
        frames.sort((a, b) => a - b);
        return { cast, boats: fleet.stats.drawn, maps: shadow.draws - draws,
          fps: +(frames.length * 1000 / (last - start)).toFixed(1),
          p95: +frames[Math.floor(frames.length * .95)].toFixed(1),
          over50: frames.filter(x => x > 50).length };
      }, enabled));
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
