// Flight check in a real browser: take off, turn, let go, dive into the ground,
// and come back. Screenshots go to the folder given.
//   BASE=http://localhost:3000 node scripts/flight-check.mjs <outDir>
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000', OUT = process.argv[2] ?? '.';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1200, height: 750 } });
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.addInitScript(() => localStorage.setItem('tl-craft', 'skylark'));
await p.goto(`${BASE}/explore/37.9100,-122.5800?debug${process.env.RUNTIME ? `&runtime=${process.env.RUNTIME}` : ''}`);
await p.waitForFunction(() => window.__tideline?.scene?.farField, null, { timeout: 240000 });
await p.waitForTimeout(10000);
const hud = () => p.evaluate(() => [document.querySelector('.flight-inst')?.innerText.replace(/\s+/g, ' '), document.querySelector('.flight-status')?.innerText ?? '-', 'yaw ' + window.__tideline.scene.camera.yaw.toFixed(2)].join(' | '));
const shot = async (n) => { await p.screenshot({ path: `${OUT}/${n}.jpg`, type: 'jpeg', quality: 70 }); console.log(n.padEnd(12), await hud()); };
await p.getByRole('button', { name: /Fly/ }).click();
await p.waitForTimeout(3000); await shot('1-level');
await p.keyboard.down('KeyD'); await p.waitForTimeout(1500); await shot('2-turning');
await p.keyboard.down('KeyS'); await p.waitForTimeout(1500); await shot('2b-tighter');
await p.keyboard.press('KeyC'); await p.waitForTimeout(300); await shot('2c-rider'); await p.keyboard.press('KeyC');
await p.keyboard.up('KeyS'); await p.keyboard.up('KeyD');
await p.waitForTimeout(2000); await shot('3-let-go');
await p.keyboard.down('KeyS'); await p.waitForTimeout(2000); await shot('4-climbing'); await p.keyboard.up('KeyS');
await p.waitForTimeout(2000); await shot('5-level');
await p.mouse.move(500, 350); await p.mouse.down(); await p.mouse.move(750, 400, { steps: 8 }); await p.waitForTimeout(200); await shot('6-look'); await p.mouse.up();
await p.waitForTimeout(2500); await shot('7-look-back');
await p.keyboard.down('KeyW');
await p.waitForFunction(() => document.querySelector('.flight-status')?.innerText === 'CRASHED', null, { timeout: 90000 });
await p.waitForTimeout(300); await shot('8-crash'); await p.keyboard.up('KeyW');
await p.waitForFunction(() => !document.querySelector('.flight-status'), null, { timeout: 20000 });
await p.waitForTimeout(1500); await shot('9-again');
await p.keyboard.press('Escape'); await p.waitForTimeout(2500);
await p.screenshot({ path: `${OUT}/10-map.jpg`, type: 'jpeg', quality: 70 });
console.log('errors', errors.length, errors.slice(0, 4));
await b.close();
