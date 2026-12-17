// One renderer, fixed quality. Repeat camera jumps under failed networking
// without sending requests for a trail of new coastal DEMs.
import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';
const base = process.argv[2] ?? 'http://127.0.0.1:3174';
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--enable-precise-memory-info'] });
const log = { errors: [], samples: [] },
  prefix = 'docs/bench/stream/travel';
try {
  const page = await b.newPage({ viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log.errors.push(e.message));
  await page.goto(base + '/?runtime=stream', { waitUntil: 'commit' });
  await page.waitForFunction(() => location.pathname.startsWith('/explore/'));
  // / eventually drops the debug switch, so open the resolved coordinates.
  await page.goto(page.url() + '&debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.quadTerrain?.drawnCount, null, { timeout: 60000 });
  await page.evaluate(() => {
    const e = window.__tideline;
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setTime(Date.parse('2026-12-16T20:00Z') / 1000);
    window.timings = [];
    let prev;
    const tick = (t) => {
      if (prev) timings.push(t - prev);
      prev = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.waitForTimeout(9000);
  const record = async (label) => {
    const s = await page.evaluate(() => {
      const e = window.__tideline,
        s = e.scene,
        q = s.quadTerrain;
      const a = timings.splice(0).sort((x, y) => x - y);
      return {
        t: performance.now(),
        n: a.length,
        stalls: a.filter((x) => x > 50).length,
        ms: [0.5, 0.95, 0.99].map((p) => a[Math.floor(a.length * p)]),
        heap: performance.memory.usedJSHeapSize,
        gl: s.renderer.info.memory,
        estimated: q.usage,
        pending: q.pending,
        drawn: q.drawnCount,
        tiles: q.tileCount,
        dropped: window.__tlLoads.dropped,
        failed: q.timings.failed,
        target: s.farField.lonLat(s.camera.target[0], s.camera.target[2]),
        center: q.photoAt(...s.farField.lonLat(s.camera.target[0], s.camera.target[2])),
      };
    });
    log.samples.push({ label, ...s });
    console.log(label, s.n, s.ms, s.tiles, s.center);
    await writeFile(prefix + '.json', JSON.stringify(log, null, 2));
  };
  await record('start');
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const s = window.__tideline.scene,
          start = performance.now();
        const step = (now) => {
          const f = Math.min(1, (now - start) / 6500);
          const [x, z] = s.farField.toLocal(-122.0251 + 0.007 * f, 36.9547 + 0.003 * f);
          Object.assign(s.camera, { target: [x, 0, z], yaw: 0.56, pitch: 0.3, distance: 2300 - 1800 * f });
          if (f < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      }),
  );
  await record('low');
  await page.screenshot({ path: prefix + '-low.jpg' });
  await page.context().setOffline(true);
  for (let i = 0; i < 12; i++) {
    const sf = i % 2 === 0;
    await page.evaluate((sf) => {
      const s = window.__tideline.scene,
        [x, z] = s.farField.toLocal(...(sf ? [-122.3999, 37.7946] : [-122.019, 36.9593]));
      Object.assign(s.camera, { target: [x, 0, z], pitch: 0.42, distance: 2300, yaw: 0 });
    }, sf);
    await page.waitForTimeout(i < 6 ? 550 : 1800);
    await record(sf ? 'sf offline' : 'sc offline');
  }
  await page.waitForTimeout(8500);
  await record('offline hold');
  await page.screenshot({ path: prefix + '-offline.jpg' });
  await page.context().setOffline(false);
  await page.waitForTimeout(6500);
  await record('reconnect');
  await page.screenshot({ path: prefix + '-reconnect.jpg' });
} finally {
  await b.close();
}
