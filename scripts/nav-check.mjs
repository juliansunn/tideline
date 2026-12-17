// Map movement check: drags and scrolls with a real mouse over hilly ground and
// measures how far the grabbed spot slips from the pointer (px), how far the
// eye moves in one frame, and whether its altitude changes.
//   BASE=http://localhost:3000 node scripts/nav-check.mjs [lat,lon]
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000';
const AT = process.argv[2] ?? '37.9100,-122.5800'; // Mount Tamalpais: sea level to 780 m
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1200, height: 750 } });
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
await p.goto(`${BASE}/explore/${AT}?debug${process.env.RUNTIME ? `&runtime=${process.env.RUNTIME}` : ''}`);
await p.waitForFunction(() => window.__tideline?.scene?.farField, null, { timeout: 240000 });
await p.waitForTimeout(12000);
await p.evaluate(() => {
  const s = window.__tideline.scene;
  const ray = (x, y) => {
    const v = s.view, r = s.canvas.getBoundingClientRect();
    const q = v.position.clone().set(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2, 0.5).unproject(v).sub(v.position).normalize();
    return [v.position.clone(), q];
  };
  window.__nav = {
    // the ground under a screen point, as lon/lat/height (survives re-centring)
    grab(x, y) {
      const [o, d] = ray(x, y);
      for (let t = 10; t < 200000; t *= 1.004) {
        const px = o.x + d.x * t, pz = o.z + d.z * t, g = Math.max(s.groundAt(px, pz) ?? 0, s.level) * s.exag;
        if (o.y + d.y * t <= g) return [...s.farField.lonLat(px, pz), g];
      }
      return null;
    },
    start(P) {
      this.P = P; this.rows = []; this.on = true;
      let last = null;
      const f = () => {
        if (!this.on) return;
        const e = s.eye(), ll = s.farField.lonLat(e[0], e[2]);
        let px = null;
        if (this.P) { const [x, z] = s.farField.toLocal(this.P[0], this.P[1]); px = s.project(x, this.P[2], z); }
        const step = last ? Math.hypot((ll[0] - last[0]) * 87800, (ll[1] - last[1]) * 111300) : 0;
        last = ll;
        this.rows.push({ step, y: e[1], px, at: window.__mouse });
        requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    },
    stop() { this.on = false; return this.rows; },
  };
  addEventListener('pointermove', (e) => { window.__mouse = [e.clientX, e.clientY]; }, true);
});
const set = async (distance, pitch, yaw = 0.4) => {
  await p.evaluate(([distance, pitch, yaw]) => { if (window.__tideline.nav) window.__tideline.nav.placing = true; Object.assign(window.__tideline.scene.camera, { distance, pitch, yaw }); }, [distance, pitch, yaw]);
  await p.waitForTimeout(2500);
};
const report = (name, rows, pin) => {
  const slips = rows.filter((r) => r.px && r.at).map((r) => Math.hypot(r.px[0] - r.at[0], r.px[1] - r.at[1]));
  const ys = rows.map((r) => r.y), steps = rows.map((r) => r.step);
  console.log(name.padEnd(34), 'slip px max', (pin && slips.length ? Math.max(...slips).toFixed(0) : '-').padStart(6),
    '| biggest frame step m', Math.max(...steps).toFixed(0).padStart(7), '| moved m', steps.reduce((a, c) => a + c, 0).toFixed(0).padStart(7), '| eye height', Math.min(...ys).toFixed(0), '-', Math.max(...ys).toFixed(0), '| frames', rows.length);
};
async function drag(name, from, to, { pauseAt = -1, steps = 60, pin = true } = {}) {
  await p.mouse.move(...from);
  const P = await p.evaluate(([x, y]) => window.__nav.grab(x, y), from);
  await p.mouse.down();
  await p.evaluate((P) => window.__nav.start(P), P);
  for (let i = 1; i <= steps; i++) {
    await p.mouse.move(from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps);
    await p.waitForTimeout(16);
    if (i === pauseAt) await p.waitForTimeout(900);
  }
  await p.waitForTimeout(200);
  const rows = await p.evaluate(() => window.__nav.stop());
  await p.evaluate(() => window.__nav.start(null));
  await p.mouse.up();
  await p.waitForTimeout(1500);
  const after = await p.evaluate(() => window.__nav.stop());
  report(name, rows, pin);
  report('   after letting go', after, false);
}
async function wheel(name, at, n, delta) {
  await p.mouse.move(...at);
  const P = await p.evaluate(([x, y]) => window.__nav.grab(x, y), at);
  await p.evaluate((P) => window.__nav.start(P), P);
  for (let i = 0; i < n; i++) { await p.mouse.wheel(0, delta); await p.waitForTimeout(16); }
  await p.waitForTimeout(900);
  report(name, await p.evaluate(() => window.__nav.stop()), true);
}
await set(3500, 0.5);
await drag('drag', [600, 300], [300, 600]);
await set(3500, 0.5);
await drag('drag, pausing halfway', [600, 300], [300, 650], { pauseAt: 30 });
await set(3500, 0.5);
for (let i = 0; i < 4; i++) await drag(`long drag ${i + 1} (window re-centres)`, [200, 300], [1000, 650], { pauseAt: 30 });
await set(3500, 0.5);
const label = await p.evaluate(() => {
  for (const e of document.querySelectorAll('.wl')) {
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (e.style.display !== 'none' && x > 200 && x < 1000 && y > 150 && y < 450 && document.elementFromPoint(x, y) === e) return [x, y];
  }
  return null;
});
if (label) await drag('drag starting on a label', label, [label[0] - 150, label[1] + 150]);
await set(3500, 0.12);
await drag('low view, grab far ground', [600, 330], [600, 600], { pin: false });
await set(3500, 0.12);
await drag('low view, drag up to the sky', [600, 600], [600, 40], { pin: false });
await set(5000, 0.5);
await wheel('wheel in, 8 notches', [420, 260], 8, -100);
await wheel('wheel out, 8 notches', [420, 260], 8, 100);
await wheel('trackpad flick in', [700, 420], 30, -200);
// A tap on a label still flies there.
await set(5000, 0.6);
const hit = await p.evaluate(() => {
  for (const e of document.querySelectorAll('.wl')) {
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (e.style.display !== 'none' && x > 100 && x < 1100 && y > 100 && y < 550 && document.elementFromPoint(x, y) === e) return [x, y];
  }
  return null;
});
if (hit) { await p.mouse.click(...hit); console.log('tap on a label flies there:', await p.evaluate(() => window.__tideline.scene.rig.moving)); }
console.log('page errors', errors.length, errors.slice(0, 3));
await b.close();
