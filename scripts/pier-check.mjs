// Flies into a pier deck, and lands a helicopter on one, in a real browser.
//   BASE=http://localhost:3000 node scripts/pier-check.mjs <outDir>
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000', OUT = process.argv[2] ?? '.';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
await p.addInitScript(() => { localStorage.setItem('tl-craft', 'skylark'); localStorage.setItem('tl-fly-coach', '1'); });
await p.goto(`${BASE}/explore/37.8060,-122.4050?debug`);
await p.waitForFunction(() => window.__tideline?.scene?.farField && window.__plane, null, { timeout: 240000 });
await p.waitForTimeout(5000);
await p.getByRole('button', { name: /Fly/ }).click();
await p.evaluate(() => { const a = window.__plane, s = window.__tideline.scene; a.setCraft('chopper'); a.fm.reset(0); a.lat = 37.8060; a.lon = -122.405; a.y = 250 * s.exag; a.fm.speed = a.fm.speedT = 0; });
await p.waitForFunction(() => [...window.__detail.tiles.values()].filter((t) => t.solids && t.fade >= 1).length >= 6, null, { timeout: 120000 }).catch(() => console.log('few tiles'));
await p.waitForTimeout(3000);
// The longest road deck piece near here, highest off the ground.
const t = await p.evaluate(() => {
  const s = window.__tideline.scene, far = s.farField, d = window.__detail, [x0, z0] = far.toLocal(-122.405, 37.8060);
  let best = null, n = 0;
  for (const [k, t] of d.tiles) {
    const so = t.solids; if (!so) continue;
    const [tx, ty] = k.split('/').map(Number), lonOf = (x) => (x / 2 ** 14) * 360 - 180, latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** 14))) * 180 / Math.PI;
    const [ox, oz] = far.toLocal(lonOf(tx), latOf(ty)), kx = far.scale.x / t.scale[0], kz = far.scale.y / t.scale[1];
    for (let i = 0; i < so.rec.length / 8; i++) {
      const o = i * 8, f0 = so.rec[o + 6]; if (!(so.rec[o + 5] & 16)) continue; n++;
      let ax = 0, az = 0; const c = so.rec[o + 7]; for (let q = 0; q < c; q++) { ax += so.pts[(f0 + q) * 2]; az += so.pts[(f0 + q) * 2 + 1]; }
      const cx = ox + ax / c * kx, cz = oz + az / c * kz;
      // the biggest, so the middle is on it
      let x0b = Infinity, x1b = -Infinity; for (let q = 0; q < c; q++) { x0b = Math.min(x0b, so.pts[(f0 + q) * 2]); x1b = Math.max(x1b, so.pts[(f0 + q) * 2]); }
      const size = x1b - x0b, dist = Math.hypot(cx - x0, cz - z0), inside = d.hitAt(cx, so.rec[o + 2] * s.exag - 0.5, cz) === 'pier';
      if (inside && dist < 3000 && (!best || size > best.size)) best = { cx, cz, deck: so.rec[o + 2], size };
    }
  }
  return best ? { ...best, n, exag: s.exag } : { n, tiles: d.tiles.size, max: null };
});
console.log('deck', t);
if (t?.cx) {
  for (const [name, lift] of [['into', -0.5]]) {
    const r = await p.evaluate(async ([t, lift]) => {
      const a = window.__plane, s = window.__tideline.scene, far = s.farField;
      a.setCraft('skylark'); a.crashT = -1; a.fm.reset(0); a.onGround = a.onRoof = false;
      // 250 m to the south-west, flying at it, level with the deck (or just over its parapet).
      const hd = Math.PI * 0.75, sx = t.cx + Math.sin(hd) * 250, sz = t.cz + Math.cos(hd) * 250;
      [a.lon, a.lat] = far.lonLat(sx, sz); a.fm.heading = hd; a.camYaw = hd; a.y = t.deck * s.exag + lift; a.fm.attitude(a.q);
      const t0 = performance.now();
      while (performance.now() - t0 < 9000) { const f = a.state(); if (f.crashed) return 'crashed into ' + f.struck; await new Promise(requestAnimationFrame); }
      return 'still flying';
    }, [t, lift]);
    console.log(name, r);
    await p.screenshot({ path: `${OUT}/o-${name}.jpg`, type: 'jpeg', quality: 80 });
  }
}
if (t?.cx) {
  console.log('landing', await p.evaluate(async (t) => {
    const a = window.__plane, s = window.__tideline.scene, far = s.farField;
    a.setCraft('chopper'); a.crashT = -1; a.fm.reset(0); a.onGround = a.onRoof = false;
    [a.lon, a.lat] = far.lonLat(t.cx, t.cz); a.y = t.deck * s.exag + 25; a.fm.speed = a.fm.speedT = 0; a.fm.attitude(a.q);
    a.stick = { pitch: -0.5, roll: 0, yaw: 0 };
    const t0 = performance.now();
    while (performance.now() - t0 < 30000) { const f = a.state(); if (f.onGround || f.crashed) break; await new Promise(requestAnimationFrame); }
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    const f = a.state(); return JSON.stringify({ onGround: f.onGround, crashed: f.crashed, struck: f.struck, altFt: Math.round(f.altFt), deckFt: Math.round(t.deck * 3.281) });
  }, t));
  await p.waitForTimeout(1500);
  await p.screenshot({ path: `${OUT}/o-land.jpg`, type: 'jpeg', quality: 80 });
}
await b.close();
