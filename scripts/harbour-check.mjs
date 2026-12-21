// Local check for the typical harbour traffic (#76): SF Bay on a Saturday
// morning (ferries, boats heading out, ships), a weekday small hours, and a
// storm; Puget Sound, LA/Long Beach and San Diego (#95); a marina's slips
// emptying as its boats go out (#94); frame times on each. Needs a running dev server:
//   BASE=http://localhost:3006 node scripts/harbour-check.mjs [--phone]
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const phone = process.argv.includes('--phone');
/** --off: the same views with the layer off (the baseline its cost is judged against). */
const off = process.argv.includes('--off');
const OUT = 'check-out';
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const failures = [];
try {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
    : { viewport: { width: 1100, height: 700 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (/Shader Error|GL_INVALID|harbour traffic:/.test(m.text())) failures.push(m.text()); });
  await page.goto(BASE + '/explore/37.8,-122.42?debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__harbour && window.__tideline?.scene.farField, null, { timeout: 120000 });
  await page.waitForTimeout(8000);
  // Next Saturday, local times (PST = UTC-8 in winter; the engine clamps to its window).
  const sat = new Date(); sat.setUTCDate(sat.getUTCDate() + ((6 - sat.getUTCDay() + 7) % 7 || 7)); sat.setUTCHours(0, 0, 0, 0);
  const at = (h, dayShift = 0) => sat.getTime() / 1000 + (h + 8) * 3600 + dayShift * 86400;
  const calm = { tide: 1, waves: { h: 1.2, period: 12, from: 285 }, weather: { cloud: 0.2, rainMm: 0, windMs: 4, windFrom: 290, visKm: 30 } };
  const storm = { tide: 1, waves: { h: 5, period: 14, from: 270 }, weather: { cloud: 1, rainMm: 8, windMs: 19, windFrom: 200, visKm: 4 } };
  const cases = [
    { name: 'sat-0930', t: at(9.5), sim: calm, view: [-122.44, 37.815, 9000, 0.75] },
    { name: 'sat-0930-close', t: at(9.5), sim: calm, view: [-122.395, 37.797, 1500, 0.55] },
    { name: 'sat-0300', t: at(3), sim: calm, view: [-122.44, 37.815, 9000, 0.75] },
    { name: 'sat-storm', t: at(9.5), sim: storm, view: [-122.44, 37.815, 9000, 0.75] },
    { name: 'santa-cruz-sat', t: at(9), sim: calm, view: [-122.0, 36.955, 3000, 0.7] },
    { name: 'seattle-sat', t: at(9.5), sim: calm, view: [-122.42, 47.61, 9000, 0.75] },
    { name: 'lalb-sat', t: at(9.5), sim: calm, view: [-118.22, 33.73, 9000, 0.75] },
    { name: 'sandiego-sat', t: at(9.5), sim: calm, view: [-117.2, 32.71, 7000, 0.75] },
  ];
  const rows = [];
  for (const c of cases) {
    const r = await page.evaluate(async (c) => {
      const off = c.off;
      const e = window.__tideline, s = e.scene;
      e.setTime(c.t);
      e.setSim(c.sim);
      s.rig.takeOver?.();
      const [x, z] = s.farField.toLocal(c.view[0], c.view[1]);
      Object.assign(s.camera, { target: [x, 1, z], yaw: 0.3, pitch: c.view[3], distance: c.view[2] });
      await new Promise((r) => setTimeout(r, 6000));
      // The layer's own cost per frame (its update), alongside the whole frame's.
      const h = window.__harbour, own = [];
      const upd = h.__upd ??= h.update;
      h.update = function () { const t0 = performance.now(); if (off) { if (this.fleet) this.fleet.visible = false; } else upd.call(this); own.push(performance.now() - t0); };
      // Frame times over 4 s.
      const ft = [];
      let last = performance.now();
      await new Promise((done) => {
        const end = last + 4000;
        const step = (now) => { ft.push(now - last); last = now; if (now < end) requestAnimationFrame(step); else done(); };
        requestAnimationFrame(step);
      });
      ft.shift();
      const sorted = [...ft].sort((a, b) => a - b);
      return {
        t: e.t, stats: { ...window.__harbour.stats }, rung: e.qualityRung,
        // Slips whose boat is out, and the moored boats round the view: all of them, and those drawn in their slips.
        away: h.away.length, slips: window.__boats.slips.length, inSlips: window.__boats.berthed?.instances.length ?? 0,
        fps: 1000 / (ft.reduce((a, b) => a + b, 0) / ft.length), p95: sorted[Math.floor(sorted.length * 0.95)], max: sorted[sorted.length - 1],
        over50: ft.filter((f) => f > 50).length,
        ownMean: own.reduce((a, b) => a + b, 0) / Math.max(1, own.length), ownMax: Math.max(0, ...own),
        shot: s.canvas.toDataURL('image/jpeg', 0.85).split(',')[1],
      };
    }, { ...c, off });
    await writeFile(OUT + '/harbour-' + c.name + (phone ? '-phone' : '') + (off ? '-off' : '') + '.jpg', Buffer.from(r.shot, 'base64'));
    delete r.shot;
    rows.push({ name: c.name, ...r, fps: Math.round(r.fps), p95: Math.round(r.p95), max: Math.round(r.max), ownMean: +r.ownMean.toFixed(3), ownMax: +r.ownMax.toFixed(2) });
    console.log(c.name, JSON.stringify(rows[rows.length - 1]));
  }
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  if (!off && !(by['sat-0930'].stats.boats > by['sat-0300'].stats.boats)) failures.push('Saturday morning should have more boats out than at 3 am');
  if (!off && by['sat-0930'].stats.ferries < 1) failures.push('no ferries running Saturday 9:30');
  if (!off && by['sat-storm'].stats.boats !== 0) failures.push('the storm should empty the water of leisure boats');
  // Slips stand empty while their boats are out (#94): the moored boats round SF's waterfront.
  const s3 = by['sat-0300'], s9 = by['sat-0930-close'];
  if (!off && s9.slips && !(s9.away > 0 && s9.inSlips < s9.slips)) failures.push('Saturday 9:30 should leave slips empty (' + s9.away + ' out, ' + s9.inSlips + ' of ' + s9.slips + ' in their slips)');
  if (!off && s3.away) failures.push('at 3 am every leisure boat should be in its slip');
  for (const k of ['seattle-sat', 'lalb-sat', 'sandiego-sat']) if (!off && !(by[k].stats.ferries + by[k].stats.boats > 0)) failures.push(k + ': no harbour traffic');
} finally {
  await browser.close();
}
if (failures.length) { console.log('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
console.log('ok');
