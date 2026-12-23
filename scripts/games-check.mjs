// Plays the games (★ Play) in a real browser with an autopilot on the stick, and
// takes pictures on the way. Fails on page errors or a game that doesn't run.
//   BASE=http://localhost:3000 node scripts/games-check.mjs <outDir> [lat,lon] [rush|kraken] [little|big|ace] [ride]
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3000', [OUT = '.', AT = '36.9517,-122.0263', ONLY = '', LEVEL = 'big', RIDE = 'dragon'] = process.argv.slice(2);
const SECS = Number(process.env.SECS ?? 45), [width, height] = (process.env.SIZE ?? '1280x760').split('x').map(Number);
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width, height } });
const errors = [];
let failed = false;
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => { if (m.type() === 'error' && /shader|WebGL|THREE/i.test(m.text())) errors.push(m.text().slice(0, 600)); });
await p.addInitScript(([level, craft]) => { if (!localStorage.getItem('tl-play')) localStorage.setItem('tl-play', JSON.stringify({ pilot: '🦊', pilots: { '🦊': { level, craft, stickers: [], best: {} } } })); }, [LEVEL, RIDE]);
await p.goto(`${BASE}/explore/${AT}?debug`, { waitUntil: 'domcontentloaded' });
await p.waitForSelector('.modes button:has-text("Play"):not([disabled])', { timeout: 120000 }).catch(async (e) => { await p.screenshot({ path: `${OUT}/no-start.jpg`, type: 'jpeg' }); console.log('never ready', errors); await b.close(); throw e; });
await p.waitForTimeout(5000);
const shot = (n) => p.screenshot({ path: `${OUT}/${n}.jpg`, type: 'jpeg', quality: 82 });
await p.click('.modes button:has-text("Play")');
await p.waitForSelector('.gp-menu');
await shot('menu');
for (const game of ['rush', 'kraken'].filter((g) => !ONLY || g === ONLY)) {
  await p.click(`.gp-menu .${game}`);
  await p.waitForSelector('.gp-go');
  await shot(`${game}-ready`);
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => window.__game && document.querySelector('.gp-top'), null, { timeout: 15000 });
  await p.evaluate(() => {
    const clamp = (v) => Math.max(-1, Math.min(1, v)), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const w = window, plane = w.__plane, times = (w.__times = []);
    let away = false, last = performance.now();
    w.__auto = true;
    const step = () => {
      const g = w.__game, now = performance.now();
      times.push(now - last);
      last = now;
      if (!w.__auto) return;
      requestAnimationFrame(step);
      if (!g || g.over || plane.easy || !plane.active) return;
      const q = plane.where();
      let x, y, z;
      if (g.rings) { const [ox, oz] = g.origin(), r = g.rings[0]; x = ox + r.x; y = r.y; z = oz + r.z; }
      else {
        const o = g.lair(), d = Math.hypot(q.x - o.x, q.z - o.z), t = g.targets()[0], v = q && { x: 0, y: 90, z: 0 };
        if (t) { const at = g.targetAt(t, g.mark.position.clone()); Object.assign(v, { x: at.x, y: at.y, z: at.z }); }
        if (d < 230) away = true; else if (d > 520) away = false;
        if (away) { x = q.x + (q.x - o.x); y = o.y + 170; z = q.z + (q.z - o.z); } else { x = o.x + v.x; y = o.y + v.y; z = o.z + v.z; }
        g.firing = true;
      }
      const turn = wrap(Math.atan2(q.x - x, q.z - z) - q.heading), climb = Math.atan2(y - q.y, Math.max(20, Math.hypot(x - q.x, z - q.z)));
      plane.stick = { roll: clamp(-turn * 2.2), pitch: clamp(climb * 2), yaw: 0 };
      if (plane.boost) plane.boost.on = g.clock < 20;
    };
    requestAnimationFrame(step);
  });
  for (let t = 0, n = 1; t < SECS; t += 3, n++) {
    await p.waitForTimeout(3000);
    await shot(`${game}-${n}`);
    if (await p.evaluate(() => window.__game.over)) break;
  }
  const r = await p.evaluate(() => {
    const g = window.__game, t = window.__times.slice(60).sort((a, b) => a - b), at = (f) => +t[Math.floor(t.length * f)].toFixed(1);
    return { score: Math.round(g.score), t: Math.round(g.t), got: g.got, wave: g.wave, hearts: g.hearts, sea: g.sea, best: g.best, frames: { n: t.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), over50: t.filter((x) => x > 50).length } };
  });
  console.log(game, JSON.stringify(r));
  if (!(r.t > 5) || !(r.score > 0)) failed = true;
  // To the end, the quick way, and back out.
  await p.evaluate(() => { const g = window.__game; if (!g.over) { if (g.rings) g.clock = 0.01; else g.finish(false); } });
  await p.waitForSelector('.gp-result', { timeout: 10000 }).catch(async () => { failed = true; await shot(`${game}-stuck`); console.log('no result:', await p.evaluate(() => JSON.stringify({ over: window.__game.over, clock: window.__game.clock, active: window.__plane.active, away: !!document.querySelector('.away-pause, .away-warning') })), errors); });
  await p.waitForTimeout(700);
  await shot(`${game}-over`);
  if (game === 'rush' && r.got) {
    // Again, against the ghost of that run.
    await p.keyboard.press('Enter');
    await p.waitForTimeout(6000);
    await shot('rush-ghost');
    const ghost = await p.evaluate(() => { const g = window.__game; return { racing: !!g.ghost, seen: !!g.ghostMesh?.visible, t: Math.round(g.t) }; });
    console.log('ghost', JSON.stringify(ghost));
    if (!ghost.racing || !ghost.seen) failed = true;
    await p.evaluate(() => { window.__game.clock = 0.01; window.__game.started = true; });
    await p.waitForSelector('.gp-result', { timeout: 30000 });
  }
  await p.evaluate(() => { window.__auto = false; });
  await p.click('.gp-card footer button:has-text("All games")');
  await p.waitForSelector('.gp-menu');
}
await p.click('button:has-text("Back to the map")');
await p.waitForTimeout(1500);
console.log('back on the map, flying:', await p.evaluate(() => window.__plane.active), 'rules cleared:', await p.evaluate(() => { const a = window.__plane; return !a.tune && !a.boost && !a.respawn && !a.easy; }));
console.log('errors', errors.length, errors.slice(0, 4));
await b.close();
process.exit(failed || errors.length ? 1 : 0);
