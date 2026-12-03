// Flight capture: takes off in explore mode and records frames (plus contact
// sheets) and load events, to see how distant detail arrives while flying.
//   node scripts/fly-capture.mjs <power 0-4> <seconds> <outDir/>   (against next dev on :3000)
//   YAW=-0.6 heading (orbit yaw before take-off); SLOW=1 delays window tiles like a cold prod CDN
import { chromium } from 'playwright-core';
const [POWER, SECS, OUT, PITCH] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4], process.argv[5] ?? ''];
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const p = await b.newPage({ viewport: { width: 1200, height: 750 } });
if (process.env.SLOW) await p.route(/\/api\/scene\/(terrain|imagery)/, async (route) => { const img = route.request().url().includes('imagery'); await new Promise((r) => setTimeout(r, img ? 6000 : 3000)); await route.continue(); });
await p.goto('http://localhost:3000/explore/36.9547,-122.0251');
await p.waitForFunction(() => window.__tideline?.scene?.farField && window.__tlStats, null, { timeout: 180000 });
await p.waitForTimeout(6000);
// face along the coast to the north-west, then take off
await p.evaluate((yaw) => { const c = window.__tideline.scene.camera; c.yaw = yaw; c.distance = 1500; c.pitch = 0.3; }, Number(process.env.YAW ?? -0.6));
await p.waitForTimeout(1500);
await p.getByRole('button', { name: /Fly/ }).click();
for (let i = 0; i < POWER; i++) { await p.keyboard.press(']'); }
// hide panels for clean frames
await p.addStyleTag({ content: '.hud, .panel, .chart-wrap, .sim, header, nav, [class*=panel], [class*=chart] { opacity: 0 !important; }' });
const t0 = Date.now();
const ev0 = await p.evaluate(() => window.__tlStats.events.length);
let k = 0;
const log = [];
while (Date.now() - t0 < SECS * 1000) {
  await p.waitForTimeout(700);
  const s = await p.evaluate(() => { const s = window.__tideline.scene; const e = s.eyePos(); return { y: Math.round(e.y), q: window.__tideline.qualityLevel, prog: s.tileProg.map((v) => +v.toFixed(2)).join(','), rings: s.farField.rings.map((r) => r.z + ':' + r.morph.toFixed(1)).join(' '), dt: window.__world ? window.__world.ci + ',' + window.__world.cj : '' }; });
  await p.screenshot({ path: OUT + 'fly-' + String(k).padStart(3, '0') + '.jpg', quality: 60, type: 'jpeg' });
  log.push([k, ((Date.now() - t0) / 1000).toFixed(1), s.prog, s.rings, s.dt]);
  k++;
}
const evs = await p.evaluate((ev0) => window.__tlStats.events.slice(ev0).map((e) => [(e.t / 1000).toFixed(1), e.kind, e.size == null ? '' : Math.round(e.size)]), ev0);
// contact sheet: frames in a grid
const files = Array.from({ length: k }, (_, i) => 'fly-' + String(i).padStart(3, '0') + '.jpg');
const sheet = await b.newPage({ viewport: { width: 1800, height: 1200 } });
for (let s = 0; s * 16 < files.length; s++) {
  const part = files.slice(s * 16, s * 16 + 16);
  const imgs = await Promise.all(part.map(async (f) => 'data:image/jpeg;base64,' + (await import('node:fs')).readFileSync(OUT + f).toString('base64')));
  await sheet.setContent('<body style="margin:0;display:grid;grid-template-columns:repeat(4,450px);background:#000">' + imgs.map((src, i) => '<div style="position:relative"><img src="' + src + '" style="width:450px;display:block"><span style="position:absolute;top:2px;left:4px;color:#ff0;font:bold 16px sans-serif">' + (s * 16 + i) + '</span></div>').join('') + '</body>');
  await sheet.screenshot({ path: OUT + 'sheet-' + s + '.jpg', type: 'jpeg', quality: 70, fullPage: true });
}
console.log(JSON.stringify({ log, evs: evs.filter((e) => e[1] !== 'detail-new').slice(0, 80), detailNew: evs.filter((e) => e[1] === 'detail-new').length }));
await b.close();