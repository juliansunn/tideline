// Flies into a road bridge (a freeway deck) in a real browser.
//   BASE=http://localhost:3000 node scripts/overpass-check.mjs <outDir>
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000', OUT = process.argv[2] ?? '.';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
await p.addInitScript(() => { localStorage.setItem('tl-craft', 'skylark'); localStorage.setItem('tl-fly-coach', '1'); });
await p.goto(`${BASE}/explore/37.7705,-122.4190?debug`);
await p.waitForFunction(() => window.__tideline?.scene?.farField && window.__plane, null, { timeout: 240000 });
await p.waitForTimeout(5000);
await p.getByRole('button', { name: /Fly/ }).click();
await p.evaluate(() => { const a = window.__plane, s = window.__tideline.scene; a.setCraft('chopper'); a.fm.reset(0); a.lat = 37.7705; a.lon = -122.419; a.y = 250 * s.exag; a.fm.speed = a.fm.speedT = 0; });
await p.waitForFunction(() => [...window.__detail.tiles.values()].filter((t) => t.solids && t.fade >= 1).length >= 6, null, { timeout: 120000 }).catch(() => console.log('few tiles'));
await p.waitForTimeout(3000);
// The longest road deck piece near here, highest off the ground.
const t = await p.evaluate(() => {
  const s = window.__tideline.scene, far = s.farField, d = window.__detail, [x0, z0] = far.toLocal(-122.419, 37.7705);
  let best = null, n = 0;
  for (const [k, t] of d.tiles) {
    const so = t.solids; if (!so) continue;
    const [tx, ty] = k.split('/').map(Number), lonOf = (x) => (x / 2 ** 14) * 360 - 180, latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** 14))) * 180 / Math.PI;
    const [ox, oz] = far.toLocal(lonOf(tx), latOf(ty)), kx = far.scale.x / t.scale[0], kz = far.scale.y / t.scale[1];
    for (let i = 0; i < so.rec.length / 8; i++) {
      const o = i * 8; if (so.rec[o + 5] !== 5 || so.rec[o] < -2) continue; n++;
      const f = so.rec[o + 6], cx = ox + (so.pts[f * 2] + so.pts[f * 2 + 4]) / 2 * kx, cz = oz + (so.pts[f * 2 + 1] + so.pts[f * 2 + 5]) / 2 * kz;
      const clear = so.rec[o + 2] - (s.groundAt(cx, cz) ?? 0), dist = Math.hypot(cx - x0, cz - z0);
      if (clear > 3 && dist < 3000 && (!best || clear > best.clear)) best = { cx, cz, deck: so.rec[o + 2], clear };
    }
  }
  return best ? { ...best, n, exag: s.exag } : { n, tiles: d.tiles.size, max: null };
});
console.log('deck', t);
if (t?.cx) {
  for (const [name, lift] of [['into', 0], ['over', 4]]) {
    const r = await p.evaluate(async ([t, lift]) => {
      const a = window.__plane, s = window.__tideline.scene, far = s.farField;
      a.setCraft('skylark'); a.crashT = -1; a.fm.reset(0); a.onGround = a.onRoof = false;
      // 250 m to the south-west, flying at it, level with the deck (or just over its parapet).
      const hd = Math.PI * 0.75, sx = t.cx + Math.sin(hd) * 250, sz = t.cz + Math.cos(hd) * 250;
      [a.lon, a.lat] = far.lonLat(sx, sz); a.fm.heading = hd; a.camYaw = hd; a.y = t.deck * s.exag + lift + (lift ? 1 : 0); a.fm.attitude(a.q);
      const t0 = performance.now();
      while (performance.now() - t0 < 9000) { const f = a.state(); if (f.crashed) return 'crashed into ' + f.struck; await new Promise(requestAnimationFrame); }
      return 'still flying';
    }, [t, lift]);
    console.log(name, r);
    await p.screenshot({ path: `${OUT}/o-${name}.jpg`, type: 'jpeg', quality: 80 });
  }
}
await b.close();
