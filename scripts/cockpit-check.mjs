// Cockpit check in a real browser: the first-flight guide, the Skylark's dash, frame times with and without it.
//   BASE=http://localhost:3000 node scripts/cockpit-check.mjs <outDir>
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000', OUT = process.argv[2] ?? '.';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.addInitScript(() => localStorage.setItem('tl-craft', 'skylark'));
await p.goto(`${BASE}/explore/37.9100,-122.5800?debug`);
await p.waitForFunction(() => window.__tideline?.scene?.farField, null, { timeout: 240000 });
await p.waitForTimeout(10000);
const coach = () => p.evaluate(() => document.querySelector('.flight-coach p')?.innerText ?? '-');
const shot = async (n) => { await p.screenshot({ path: `${OUT}/${n}.jpg`, type: 'jpeg', quality: 80 }); console.log(n.padEnd(14), await coach()); };
const frames = (ms) => p.evaluate((ms) => new Promise((ok) => {
  const d = []; let was = performance.now(); const t0 = was;
  const f = (t) => { d.push(t - was); was = t; if (t - t0 < ms) requestAnimationFrame(f); else { d.sort((a, b) => a - b); ok(`median ${d[d.length >> 1].toFixed(1)} ms, p95 ${d[Math.floor(d.length * 0.95)].toFixed(1)}, worst ${d.at(-1).toFixed(0)}`); } };
  requestAnimationFrame(f);
}), ms);
const hold = async (keys, ms, name) => { for (const k of keys) await p.keyboard.down(k); await p.waitForTimeout(ms); if (name) await shot(name); for (const k of keys) await p.keyboard.up(k); await p.waitForTimeout(900); };
await p.getByRole('button', { name: /Fly/ }).click();
await p.waitForTimeout(2500); await shot('c1-chase');
await p.keyboard.press('KeyC'); await p.waitForTimeout(1200); await shot('c2-cockpit');
await hold(['KeyD'], 1300, 'c3-turn');
await hold(['KeyS'], 1300, 'c4-climb');
await hold(['KeyW'], 900, 'c5-down');
await hold(['KeyD', 'KeyS'], 1500, 'c6-tight');
await shot('c7-done');
await p.mouse.move(500, 300); await p.mouse.down(); await p.mouse.move(690, 320, { steps: 8 }); await p.waitForTimeout(200); await shot('c8-look'); await p.mouse.up();
await p.waitForTimeout(6000); await shot('c9-after');
// Frame times with the cabin drawn and not, by turns, over the same flight.
await p.waitForTimeout(15000);
for (let i = 0; i < 6; i++) {
  await p.evaluate((on) => window.__tideline.scene.layers.traverse((o) => { if (o.name === 'cockpit') for (const c of o.children) c.visible = on; }), i % 2 === 0);
  console.log(i % 2 ? 'cabin off' : 'cabin on ', await frames(4000));
}
console.log('errors', errors.length, errors.slice(0, 4));
await b.close();
