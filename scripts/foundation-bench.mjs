// node scripts/foundation-bench.mjs OUT [BASE] [default|quad|stream]
// One live session. Reset the approach between passes, let the flight model fly each leg.
import { mkdir, writeFile } from 'node:fs/promises';
import { openBenchPage } from './bench-browser.mjs';

const [dir, base = 'http://127.0.0.1:3287', mode = 'default'] = process.argv.slice(2);
// SETTLED=1 isolates the Wharf pan from engine updates, with idle rAF controls.
const settled = process.env.SETTLED === '1';
const query = { default: '', quad: '&terrain=quad', stream: '&runtime=stream' }[mode];
if (!dir || typeof query !== 'string' || process.env.CDP) throw Error('Use local Chrome, OUT [BASE] [default|quad|stream]');
const route = settled ? [] : [
  // name, latitude, longitude, metres above datum, compass degrees, m/s
  ['west', 36.9517, -122.0368, 52, 110, 40],
  ['point', 36.9497, -122.0304, 38, 113, 55],
  ['ocean', 36.947, -122.023, 13, 54, 80],
  ['wharf', 36.9549, -122.0169, 36, 346, 40],
  ['downtown', 36.9702, -122.0258, 84, 345, 55],
  ['forest', 36.9968, -122.057, 355, 330, 80],
  ['return', 36.9517, -122.0368, 52, 110, 40],
];
await mkdir(dir, { recursive: true });
// Repeat the larger desktop attempt without changing world settings.
const viewport = process.env.DESKTOP === '1' ? { width: 960, height: 600 } : { width: 680, height: 480 };
const { page, version, close } = await openBenchPage(viewport, 1);
const log = { mode, version, viewport, route, errors: [], failures: {}, samples: [] };
function failure(key) { log.failures[key] = (log.failures[key] ?? 0) + 1; }
page.on('requestfailed', r => failure(new URL(r.url()).hostname + ' ' + r.failure()?.errorText));
page.on('response', r => { if (r.status() >= 400) failure(new URL(r.url()).hostname + ' ' + r.status()); });
page.on('pageerror', e => log.errors.push(e.message));
page.on('console', m => { if (/Shader Error|GL_INVALID|CONTEXT_LOST/.test(m.text())) log.errors.push(m.text().slice(0, 200)); });
try {
  await page.addInitScript(() => {
    localStorage.setItem('tl-craft', 'skylark');
    localStorage.setItem('tl-fly-coach', '1');
  });
  const origin = settled ? '36.958,-122.017' : '36.9517,-122.0368';
  await page.goto(base + '/explore/' + origin + '?debug&rung=4' + query, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.farField && window.__plane, null, { timeout: 90000 });
  log.startup = await page.evaluate(() => {
    const e = window.__tideline;
    const noon = new Date();
    noon.setUTCHours(20, 0, 0, 0);
    e.setTime(+noon / 1000);
    return { readyMs: performance.now(), time: new Date(e.t * 1000).toISOString() };
  });
  // Optional inclusive wall times. Nested calls overlap. Track absolute page
  // timestamps so work between animation callbacks can be matched to gaps.
  const trace = settled || process.env.STREAM_TIMINGS === '1';
  if (trace) await page.evaluate(() => {
    const e = window.__tideline, s = e.scene;
    window.streamTimings = [];
    const passName = cam => cam === s.viewCamera ? 'main' : cam === s.shadow?.cam ? 'shadow'
      : cam === s.farShadow?.cam ? 'farShadow' : cam === s.reflection?.cam ? 'reflection'
      : cam === s.post?.cam ? 'post' : cam === s.groundMap?.cam ? 'groundMap'
      : cam === s.ringMap?.cam ? 'ringMap' : 'otherPass';
    for (const [obj, methods] of [
      [window.__world, ['shift', 'rebuild', 'sampleWindow', 'levelWindowLakes']],
      [e, ['shiftWorld', 'terrainChanged', 'refreshLand', 'refreshExposure', 'imageryChanged']],
      [s, ['render', 'elevChanged', 'sendChanged', 'setMask', 'updateElevGrad', 'updateSoftElev']],
      [window.__detail, ['commit']],
      [s.renderer, ['render']],
    ]) {
      for (const method of methods) {
        const original = obj[method];
        if (typeof original !== 'function') throw Error('Missing probe target ' + method);
        obj[method] = function (...args) {
          const start = performance.now();
          try { return original.apply(this, args); }
          finally {
            const ms = performance.now() - start;
            if (ms >= 3) window.streamTimings.push([obj === s.renderer ? passName(args[1]) : method, +start.toFixed(1), +ms.toFixed(1)]);
          }
        };
      }
    }
  });
  const pass = async (name, leg, control) => {
    const sample = await page.evaluate(async ({ leg, control }) => {
      const e = window.__tideline, s = e.scene, a = window.__plane, w = window.__world;
      const info = s.renderer.info, q = s.quadTerrain;
      const frame = () => new Promise(requestAnimationFrame);
      const tiles = () => ({
        loaded: w.loadedCount(), refining: w.refining, detail: window.__detail.tiles.size,
        solidTiles: [...window.__detail.tiles.values()].filter(t => t.solids).length,
        quad: q && [q.drawnCount, q.tileCount, q.pending, q.timings.failed], rung: e.qualityRung,
      });
      if (window.streamTimings) window.streamTimings.length = 0;
      const start = tiles();
      let t = await frame();
      if (leg) {
        const [, lat, lon, h, bearing, speed] = leg;
        a.place({ lat, lon, y: h * s.exag, heading: -bearing * Math.PI / 180 });
        a.fm.speed = a.fm.speedT = speed;
      }
      const begin = t, ms = [], calls = [], tris = [], stalls = [];
      const shown = () => window.__tlStats.tiles.reduce((n, tile) => n + (tile.shown ? 1 : 0), 0);
      let lastShown = shown();
      const reset = info.autoReset;
      info.autoReset = false;
      let crashed = false;
      try {
        while (t - begin < 6000) {
          info.reset();
          if (control === 'pan' || control === 'noReflection') {
            s.camera.yaw = 0.24 + (t - begin) * 0.00004;
            s.render(e.waveClock);
          }
          const next = await frame();
          const count = shown();
          if (next - t > 50) stalls.push({
            at: Math.round(next - begin), ms: Math.round(next - t), cpu: control ? null : +e.cpuMs.toFixed(1),
            detailCommits: count - lastShown, triangles: info.render.triangles,
          });
          lastShown = count;
          ms.push(next - t);
          t = next;
          calls.push(info.render.calls);
          tris.push(info.render.triangles);
          if (leg && a.state().crashed) crashed = true;
        }
      } finally { info.autoReset = reset; }
      const percentile = (arr, p) => arr.sort((x, y) => x - y)[Math.ceil(arr.length * p) - 1];
      return {
        ...(window.streamTimings && { begin, timings: window.streamTimings }),
        start, end: tiles(), slowFrames: stalls, blank: calls.filter(v => !v).length,
        lost: s.renderer.getContext().isContextLost(), elapsed: t - begin,
        cappedMs: Math.round(ms.reduce((sum, x) => sum + Math.max(0, x - 100), 0)),
        n: ms.length, ms: [0.5, 0.95, 0.99, 1].map(p => +percentile(ms, p).toFixed(2)),
        stalls: [50, 100].map(limit => ms.filter(x => x > limit).length),
        calls: percentile(calls, 0.5), tris: percentile(tris, 0.5), ...info.memory,
        heapMB: performance.memory?.usedJSHeapSize / 1e6, exag: s.exag,
        flight: leg && a.state(), crashed,
      };
    }, { leg, control });
    console.log(name, sample.ms, sample.calls, sample.end, sample.crashed);
    log.samples.push({ name, ...sample });
    await page.screenshot({ path: dir + '/' + name + '.jpg', quality: 88 });
    await writeFile(dir + '/run.json', JSON.stringify(log, null, 2));
    const invalid = control === 'idle' ? sample.blank !== sample.n
      : !sample.calls || ((leg || control) && sample.blank);
    if (sample.lost || invalid || sample.crashed || log.errors.length) throw Error('Invalid render sample ' + name);
  };
  if (settled) {
    await page.evaluate(() => {
      const e = window.__tideline;
      e.weatherLocal = null;
      e.setSim({ weather: { cloud: 0, rainMm: 0, visKm: 30 } });
      Object.assign(e.scene.camera, { distance: 220, pitch: 0.45, yaw: 0.24 });
    });
    await page.waitForFunction(() => window.__world.loadedCount() === 9 && !window.__world.refining &&
      window.__detail.tiles.size >= 20, null, { timeout: 90000 });
    await page.waitForTimeout(7000);
    const scale = await page.evaluate(() => {
      const e = window.__tideline;
      e.pause();
      return e.scene.reflScale;
    });
    if (!(scale > 0)) throw Error('Settled comparison requires active reflections');
    log.settled = { origin, scale };
    // Reverse the order for the second pair to expose warmup and load drift.
    for (const control of ['idle', 'pan', 'noReflection', 'noReflection', 'pan', 'idle']) {
      await page.evaluate(value => { window.__tideline.scene.reflScale = value; }, control === 'noReflection' ? 0 : scale);
      await pass(control + log.samples.length, null, control);
    }
  } else {
    await pass('explore');
    await page.getByRole('button', { name: /Fly/ }).click({ timeout: 30000 });
    await page.waitForFunction(() => window.__plane.active);
    for (const leg of route) await pass(leg[0], leg);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__plane.active);
    await pass('exit');
  }
} finally { await close(); }
