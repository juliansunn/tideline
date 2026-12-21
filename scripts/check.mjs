// End-to-end guard: loads the world at a few places in real Chrome (GPU), fails on page
// errors, blank canvases, low frame rate or a 3D view that drifts far from its
// baseline screenshot. Usage:
//   npm run check                 # starts next dev on :3123 and checks it
//   npm run check -- --base URL   # check a running dev server
//   npm run check -- --base URL --production   # check a next start build
//   npm run check -- --update     # rewrite the baselines in tests/visual/
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';

const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const UPDATE = flag('--update');
const MIN_FPS = Number(opt('--min-fps', 30));
const MAX_DIFF = Number(opt('--max-diff', 14)); // mean abs RGB difference, 0-255
const OUT = 'check-out';
const BASE_DIR = 'tests/visual';
const VIEW = { width: 1100, height: 700 };

// Fixed conditions so 3D screenshots are comparable run to run. The engine
// clamps time to the forecast window, so use the next 20:00 UTC (midday on the
// West Coast); the sun angle drifts with the season, so refresh baselines
// with --update every few months.
const nextNoon = new Date();
nextNoon.setUTCHours(20, 0, 0, 0);
if (nextNoon.getTime() < Date.now()) nextNoon.setUTCDate(nextNoon.getUTCDate() + 1);
const FIXED = {
  t: nextNoon.getTime() / 1000,
  sim: { tide: 1.2, surge: 0, waves: { h: 2, period: 13, from: 285 }, weather: { cloud: 0.1, rainMm: 0, windMs: 3, windFrom: 300, visKm: 30 } },
};

const PAGES = [
  { name: 'home', path: '/', three: true, noBaseline: true }, // redirects into explore
  { name: 'huntington', path: '/explore/33.6553,-118.0050', three: true, noBaseline: true },
  // Streams tiles, so no pixel baseline: errors, contrast and frame rate only.
  { name: 'explore', path: '/explore/36.9600,-122.0200', three: true, noBaseline: true },
  // Inland, no tide station: the world must open all the same.
  { name: 'inland', path: '/explore/39.7392,-104.9903', three: true, noBaseline: true },
];

let server;
let base = opt('--base');
if (!base) {
  base = 'http://localhost:3123';
  server = spawn('npx', ['next', 'dev', '-p', '3123'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('next dev did not start')), 90000);
    server.stdout.on('data', (d) => /Ready|ready/.test(String(d)) && (clearTimeout(to), res()));
    server.on('exit', (c) => rej(new Error('next dev exited ' + c)));
  });
}

const failures = [];
const fail = (page, msg) => { failures.push(page + ': ' + msg); console.log('  FAIL', msg); };

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
await mkdir(OUT, { recursive: true });
if (UPDATE) await mkdir(BASE_DIR, { recursive: true });

// Image maths runs in a blank page: decode JPEG/PNG bytes with the browser.
const lab = await browser.newPage();
async function pixels(buf) {
  return lab.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/jpeg;base64,' + b64;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, img.width, img.height).data;
    const sample = data.filter((_, i) => i % 16 < 4);
    return new Uint8Array(sample.buffer);
  }, buf.toString('base64'));
}
function spread(px) {
  let s = 0, s2 = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) { const l = (px[i] + px[i + 1] + px[i + 2]) / 3; s += l; s2 += l * l; n++; }
  const m = s / n;
  return Math.sqrt(Math.max(s2 / n - m * m, 0));
}
function diff(a, b) {
  if (a.length !== b.length) return Infinity;
  let d = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) { d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); n += 3; }
  return d / n;
}
const exists = (p) => access(p).then(() => true, () => false);

for (const p of PAGES) {
  console.log(p.name, p.path);
  const page = await browser.newPage({ viewport: VIEW });
  // Home redirects to the last spot and drops query parameters. Enable
  // the production debug hooks on the final URL before the viewer mounts.
  if (flag('--production')) await page.addInitScript(() => {
    if (!location.pathname.startsWith('/explore/')) return;
    const url = new URL(location.href);
    url.searchParams.set('debug', '1');
    history.replaceState(history.state, '', url);
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/GPU stall|favicon|Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 300)));
  const t0 = Date.now();
  try {
    await page.goto(base + p.path, { timeout: 90000 });
    if (p.three) {
      await page.waitForSelector('.overlay.done', { timeout: 120000 });
      console.log('  loaded in', ((Date.now() - t0) / 1000).toFixed(1), 's');
      await page.addStyleTag({ content: '.panels,.hud,header,footer,.timeline{visibility:hidden!important}' });
      const { fps, p95, worst, over50, rung, settled } = await page.evaluate(async () => {
        await new Promise((r) => setTimeout(r, 2500));
        const tick = () => new Promise(requestAnimationFrame);
        const times = [], start = await tick();
        let last = start;
        while (last - start < 3000) {
          const now = await tick();
          times.push(now - last);
          last = now;
        }
        times.sort((a, b) => a - b);
        return {
          fps: times.length * 1000 / (last - start),
          p95: times[Math.floor(times.length * .95)], worst: times.at(-1),
          over50: times.filter(t => t > 50).length,
          rung: window.__tideline?.qualityLevel, settled: window.__tlStats?.settled(),
        };
      });
      console.log('  fps', fps.toFixed(1), 'p95', p95.toFixed(1), 'max', worst.toFixed(1),
        'ms, >50 ms', over50, 'rung', rung, settled ? 'settled' : 'streaming');
      if (fps < MIN_FPS) fail(p.name, 'fps ' + fps.toFixed(1) + ' < ' + MIN_FPS);
      const ok = await page.evaluate((f) => {
        const e = window.__tideline;
        if (!e) return false;
        e.mode = 'paused';
        e.t = f.t;
        e.qualityMode = 'fixed';
        e.applyQuality(0);
        e.setSim(f.sim);
        e.setWaveSpeed(0);
        return true;
      }, FIXED);
      if (!ok) fail(p.name, 'window.__tideline missing (use --production for next start)');
      await page.waitForTimeout(4000);
    } else {
      await page.waitForSelector(p.ready, { timeout: 60000 });
      await page.waitForTimeout(3000);
    }
    const shot = await page.screenshot({ type: 'jpeg', quality: 80 });
    await writeFile(OUT + '/' + p.name + '.jpg', shot);
    const px = await pixels(shot);
    const sd = spread(px);
    console.log('  contrast', sd.toFixed(1));
    if (sd < 8) fail(p.name, 'looks blank (contrast ' + sd.toFixed(1) + ')');
    if (p.three && !p.noBaseline) {
      const bp = BASE_DIR + '/' + p.name + '.jpg';
      if (UPDATE) await writeFile(bp, shot);
      else if (await exists(bp)) {
        const d = diff(px, await pixels(await readFile(bp)));
        console.log('  diff vs baseline', d.toFixed(1));
        if (d > MAX_DIFF) fail(p.name, 'differs from baseline by ' + d.toFixed(1) + ' (see ' + OUT + '/' + p.name + '.jpg)');
      } else console.log('  no baseline (run with --update)');
    }
  } catch (e) {
    fail(p.name, e.message.split('\n')[0]);
  }
  for (const e of errors) fail(p.name, 'page error: ' + e);
  await page.close();
}

await browser.close();
if (server) process.kill(-server.pid);
console.log(failures.length ? '\n' + failures.length + ' failure(s)' : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
