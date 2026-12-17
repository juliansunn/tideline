// Crash check in a real browser: flies into a real building, tree and bridge tower, under the bridge's deck, and lands on a roof.
//   BASE=http://localhost:3000 node scripts/crash-check.mjs <outDir>
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000', OUT = process.argv[2] ?? '.';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
await p.addInitScript(() => { localStorage.setItem('tl-craft', 'skylark'); localStorage.setItem('tl-fly-coach', '1'); });
const shot = (n) => p.screenshot({ path: `${OUT}/${n}.jpg`, type: 'jpeg', quality: 80 });
const open = async (at) => {
  await p.goto(`${BASE}/explore/${at}?debug`);
  await p.waitForFunction(() => window.__tideline?.scene?.farField && window.__plane, null, { timeout: 240000 });
  await p.waitForTimeout(6000);
  await p.getByRole('button', { name: /Fly/ }).click();
  // Until the tiles round the craft are in.
  await p.waitForFunction(() => { const t = [...window.__detail.tiles.values()].filter((t) => t.solids && t.trees && t.fade >= 1); return t.length >= 4; }, null, { timeout: 120000 }).catch(() => console.log('few tiles in'));
  await p.waitForTimeout(4000);
};
/** Put the craft at a place (m above the sea), heading so (rad, anticlockwise from north). */
const put = (lat, lon, y, heading) => p.evaluate(([lat, lon, y, heading]) => {
  const a = window.__plane, s = window.__tideline.scene;
  a.crashT = -1; a.fm.reset(heading); a.lat = lat; a.lon = lon; a.y = y * s.exag; a.onGround = a.onRoof = false; a.camYaw = heading; a.fm.attitude(a.q);
}, [lat, lon, y, heading]);
/** Fly until it crashes or the time is up. */
const until = (s) => p.evaluate(async (s) => {
  const a = window.__plane, t0 = performance.now();
  while (performance.now() - t0 < s * 1000) { const f = a.state(); if (f.crashed) return 'crashed into: ' + (f.struck ?? 'ground'); await new Promise(requestAnimationFrame); }
  const f = a.state(); return `still flying, ${Math.round(f.altFt)} ft`;
}, s);
/** The first thing of a kind along a line from a place, at a height over the sea or the ground. */
const find = (kind, lat, lon, up, agl) => p.evaluate(([kind, lat, lon, up, agl]) => {
  const s = window.__tideline.scene, far = s.farField, [x, z] = far.toLocal(lon, lat);
  for (let h = 0; h < 16; h++) for (let d = 250; d < 1500; d += 2) {
    const a = h * Math.PI / 8, px = x - Math.sin(a) * d, pz = z - Math.cos(a) * d, y = (agl ? (s.groundAt(px, pz) ?? 0) * s.exag : 0) + up;
    if (!agl && (s.groundAt(px, pz) ?? 0) * s.exag > y - 10) break; // a hill first
    const hit = window.__detail.hitAt(px, y, pz);
    if (hit !== kind) { if (hit) break; continue; }
    const back = far.lonLat(x - Math.sin(a) * (d - 220), z - Math.cos(a) * (d - 220));
    return { lat: back[1], lon: back[0], y: y / s.exag, heading: a };
  }
  return null;
}, [kind, lat, lon, up, agl]);

const only = process.argv[3]; // 'gate': just the bridge
if (only !== 'gate') {
await open('37.7925,-122.3995');
const t = await find('building', 37.7925, -122.3995, 130, false);
console.log('building at', t);
if (t) {
  await put(t.lat, t.lon, t.y, t.heading);
  await p.waitForTimeout(1500); await shot('x1-building-before');
  console.log('building:', await until(8)); await shot('x2-building-hit');
}
console.log('hitAt cost:', await p.evaluate(() => {
  const s = window.__tideline.scene, [x, z] = s.farField.toLocal(-122.3995, 37.7925), n = 20000, t0 = performance.now();
  for (let i = 0; i < n; i++) window.__detail.hitAt(x + (i % 141) * 4 - 280, 60, z + Math.floor(i / 141) * 4 - 280);
  return ((performance.now() - t0) / n * 1000).toFixed(1) + ' µs each';
}));
console.log('tiles:', await p.evaluate(() => { let n = 0, b = 0; for (const t of window.__detail.tiles.values()) if (t.solids) { n++; for (const v of Object.values(t.solids)) b += v.byteLength ?? 0; } return `${n} with solids, ${(b / 1e6).toFixed(1)} MB`; }));
// Down onto a big flat roof, in the helicopter.
await p.evaluate(() => window.__plane.setCraft('chopper'));
const roof = await p.evaluate(() => {
  const s = window.__tideline.scene, far = s.farField, d = window.__detail, [x, z] = far.toLocal(-122.3995, 37.7925);
  for (let r = 0; r < 600; r += 8) for (let a = 0; a < 24; a++) {
    const px = x + Math.cos(a / 24 * 6.28) * r, pz = z + Math.sin(a / 24 * 6.28) * r, h = d.roofAt(px, pz, 1e4);
    if (h == null || h < 40 * s.exag) continue;
    if ([[12, 0], [-12, 0], [0, 12], [0, -12]].every(([i, j]) => d.roofAt(px + i, pz + j, 1e4) === h)) { const [lon, lat] = far.lonLat(px, pz); return { lat, lon, y: h / s.exag, h }; }
  }
  return null;
});
console.log('roof', roof);
if (roof) {
  await put(roof.lat, roof.lon, roof.y + 25, 0.8);
  await p.evaluate(() => { const a = window.__plane; a.fm.speed = a.fm.speedT = 0; a.stick = { pitch: -0.5, roll: 0, yaw: 0 }; });
  await p.waitForFunction(() => window.__plane.state().onGround || window.__plane.state().crashed, null, { timeout: 60000 }).catch(() => {});
  console.log('on the roof:', await p.evaluate(() => { const f = window.__plane.state(); window.__plane.stick = { pitch: 0, roll: 0, yaw: 0 }; return JSON.stringify({ onGround: f.onGround, crashed: f.crashed, struck: f.struck, aglFt: f.aglFt }); }));
  await shot('x3-roof');
}
await p.evaluate(() => window.__plane.setCraft('skylark'));
await open('37.9100,-122.5800');
const tr = await find('tree', 37.91, -122.58, 8, true);
console.log('tree at', tr);
if (tr) { await put(tr.lat, tr.lon, tr.y + 1, tr.heading); console.log('tree:', await until(8)); await shot('x4-tree-hit'); }
// Hold course: a turn kept with the keys let go.
await put(37.91, -122.58, 900, 0);
await p.keyboard.down('KeyD'); await p.waitForTimeout(900); await p.keyboard.press('KeyT'); await p.waitForTimeout(200); await p.keyboard.up('KeyD');
await p.waitForTimeout(3000); await shot('x5-hold');
console.log('held:', await p.evaluate(() => { const a = window.__plane; return JSON.stringify({ holding: a.state().holding, bank: a.fm.bank }); }));
await p.keyboard.down('KeyA'); await p.waitForTimeout(200); await p.keyboard.up('KeyA');
console.log('after steering:', await p.evaluate(() => window.__plane.state().holding));
}
await open('37.8199,-122.4783');
// Wait by the bridge, hovering, for its tiles.
await p.evaluate(() => window.__plane.setCraft('chopper'));
await put(37.8199, -122.484, 300, -Math.PI / 2);
await p.evaluate(() => { const a = window.__plane; a.fm.speed = a.fm.speedT = 0; });
await p.waitForFunction(() => ['2617/6329', '2617/6330'].every((k) => window.__detail.tiles.get(k)?.fade >= 1), null, { timeout: 120000 }).catch(() => console.log('bridge tiles not in'));
await p.evaluate(() => window.__plane.setCraft('skylark'));
console.log('gate tiles', await p.evaluate(() => { const s = window.__tideline.scene; return JSON.stringify([...window.__detail.tiles.entries()].map(([k, t]) => [k, t.fade, t.solids ? t.solids.rec.length / 8 : null, t.solids ? Array.from({ length: t.solids.rec.length / 8 }, (_, i) => t.solids.rec[i * 8 + 5] & 4).filter(Boolean).length : 0]).filter((r) => /^2617\//.test(r[0]))); }));
// South tower of the Golden Gate, from the west along the strait; then mid-span, under the deck.
const gg = await p.evaluate(() => {
  const s = window.__tideline.scene, far = s.farField, d = window.__detail, out = [];
  for (let i = 0; i < 400; i++) { const lat = 37.809 + i * 0.00006; for (let j = 0; j < 60; j++) { const lon = -122.4805 + j * 0.00008, [x, z] = far.toLocal(lon, lat); if (d.hitAt(x, 150 * s.exag, z) === 'bridge') out.push([lat, lon]); } }
  return out.length ? { n: out.length, first: out[0], last: out.at(-1) } : null;
});
console.log('golden gate at 150 m', gg);
console.log('probe', await p.evaluate(() => {
  const s = window.__tideline.scene, far = s.farField, [x, z] = far.toLocal(-122.477852, 37.814014), out = { exag: s.exag, enabled: window.__detail.enabled };
  for (const y of [20, 100, 150, 300, 440]) { let n = 0; for (let dz = -30; dz <= 30; dz += 3) for (let dx = -30; dx <= 30; dx += 3) if (window.__detail.hitAt(x + dx, y, z + dz)) n++; out['y' + y] = n; }
  return JSON.stringify(out);
}));
if (gg) {
  await put(gg.first[0], gg.first[1] - 0.003, 150, -Math.PI / 2); console.log('tower:', await until(9)); await shot('x6-tower');
  const mid = (gg.first[0] + gg.last[0]) / 2;
  await put(mid, -122.4825, 35, -Math.PI / 2); console.log('under the deck:', await until(9)); await shot('x7-under');
  await put(mid, -122.4825, 64, -Math.PI / 2); console.log('into the deck:', await until(9)); await shot('x8-deck');
}
console.log('errors', errors.length, errors.slice(0, 4));
await b.close();
