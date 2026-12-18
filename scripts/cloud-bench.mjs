// Full viewer, fixed forecast, identical camera samples, AB then BA.
// BASE=http://127.0.0.1:3000 node scripts/cloud-bench.mjs check-out/cloud [--proxy]
import { openBenchPage } from './bench-browser.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const proxy = process.argv.includes('--proxy');
assert.ok(!(proxy && process.env.CDP), 'Use --proxy only with local Chrome');
const dir = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? (proxy ? 'check-out/proxy' : 'check-out/cloud');
const base = process.env.BASE ?? 'http://127.0.0.1:3000';
const viewport = proxy ? { width: 390, height: 844 } : { width: 1280, height: 720 };
const frames = Number(process.env.FRAMES ?? 60);
assert.ok(Number.isInteger(frames) && frames > 0, 'Expected positive FRAMES');
await mkdir(dir, { recursive: true });
const browser = await openBenchPage(viewport, proxy ? 2 : 1);
const { page } = browser;
try {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(m.text())) errors.push(m.text()); });
  if (proxy) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  // No live forecast dependence. CloudDeck.fetch creates the real texture.
  await page.route('**/v1/forecast?**', async route => {
    const p = new URL(route.request().url()).searchParams;
    if (!p.get('latitude')?.includes(',')) return route.continue();
    const hourly = { time: [0], cloud_cover_low: [58], cloud_cover_mid: [0], cloud_cover_high: [0], precipitation: [0] };
    await route.fulfill({ json: Array(25).fill({ hourly }), headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.goto(base + '/explore/36.9547,-122.0251?debug&runtime=stream', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tlDeck?.grid && window.__tideline.scene.firstViewReady, null, { timeout: 90000 });
  const setup = await page.evaluate(async () => {
    const e = window.__tideline, s = e.scene, stats = window.__tlStats;
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setExag(1);
    e.setWaveSpeed(0);
    e.waveClock = 0;
    e.phaseAcc.fill(0);
    e.setSim({ tide: 0, waves: { h: 1, period: 12, from: 220 } });
    const day = Math.floor((e.tides.start + e.tides.end) / 172800) * 86400;
    e.setTime(day + 22 * 3600);
    const start = performance.now();
    while ((!stats.tiles.some(t => !t.lite && t.shown) || stats.busy.detail()) && performance.now() - start < 30000)
      await new Promise(r => setTimeout(r, 200));
    // Count tiles waiting for the five ground probes separately from network
    // work. A streamed camera can cull the terrain behind it indefinitely.
    const detail = window.__detail;
    const blocked = [...detail.wantRing].filter(([key, ring]) =>
      ring <= detail.ringR && !detail.tiles.has(key) && detail.groundSig(...key.split('/').map(Number)).includes('-'));
    const town = stats.tiles.filter(t => !t.lite && !t.replace);
    const gl = s.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
      buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], time: e.t,
      viewport: { width: innerWidth, height: innerHeight },
      observedMs: Math.round(performance.now()),
      firstTownMs: town.filter(t => t.shown).map(t => t.shown).sort((a, b) => a - b)[0] ?? null,
      town: { ...stats.detailParts?.(), waitingForGround: blocked.length, asked: town.length, shown: town.filter(t => t.shown).length,
        failed: town.filter(t => t.end === 'failed').length },
      townSettledByMs: stats.tiles.some(t => !t.lite && t.shown) && !stats.busy.detail() ? performance.now() : null,
    };
  });
  console.log(setup);
  const report = { proxy, cdp: Boolean(process.env.CDP), device: browser.device, chrome: browser.version, ...setup, results: [], errors };
  for (const name of ['clear', 'storm', 'flight', 'reflection']) {
    const samples = { layer: [], volume: [] };
    for (const mode of ['layer', 'volume', 'volume', 'layer']) {
      const capture = !samples[mode].length;
      const run = await page.evaluate(async ({ name, mode, frames, capture }) => {
        const e = window.__tideline, s = e.scene, deck = window.__tlDeck;
        const cloud = name === 'clear' ? 0 : name === 'storm' ? 0.96 : 0.58;
        const rainMm = name === 'storm' ? 6 : 0;
        deck.grid.data[0] = Array(25).fill([cloud * 100, 0, 0, rainMm * 10]).flat();
        deck.frameT = NaN;
        deck.setVolumetric(mode === 'volume');
        e.setSim({ weather: { cloud, rainMm, windMs: 5, windFrom: 270, visKm: 30 } });
        const flight = name === 'flight', mirror = name === 'reflection';
        // Face south over Monterey Bay. Override orbit easing and ground following.
        const [x, z] = s.farField.toLocal(-122.0251, 36.9547);
        const pose = t => {
          const pitch = mirror ? 0.08 : flight ? 0.02 : -0.22;
          const y = flight ? 1000 + 2000 * t : 30;
          return { target: [x, y - 500 * Math.sin(pitch), z + (flight ? 1500 * t : 0)],
            distance: 500, yaw: Math.PI, pitch };
        };
        let t = 0;
        s.rig.apply = () => { s.pose = pose(t); };
        Object.assign(s.camera, pose(0));
        const tick = () => new Promise(requestAnimationFrame);
        for (let i = 0; i < 15; i++) await tick();
        const stamps = [await tick()];
        for (let i = 1; i <= frames; i++) {
          t = i / frames;
          stamps.push(await tick());
        }
        const images = {};
        if (capture) {
          const render = s.render;
          try {
            for (const at of flight ? [0, 0.45, 1] : [0]) {
              t = at;
              s.render = function (...args) {
                render.apply(this, args);
                images[at] = s.canvas.toDataURL().split(',')[1];
                s.render = render;
              };
              await tick();
            }
          } finally { s.render = render; }
        }
        return { images, visible: deck.mesh.visible, reflected: s.reflLast !== null,
          ms: stamps.slice(1).map((v, i) => +(v - stamps[i]).toFixed(2)) };
      }, { name, mode, frames, capture });
      assert.equal(run.visible, name !== 'clear');
      if (name === 'reflection') assert.ok(run.reflected);
      samples[mode].push(...run.ms);
      for (const [at, png] of Object.entries(run.images))
        await writeFile(`${dir}/${name}-${mode}-${at}.png`, Buffer.from(png, 'base64'));
    }
    for (const [mode, ms] of Object.entries(samples)) {
      const sorted = [...ms].sort((a, b) => a - b);
      const row = { name, mode, fps: +(ms.length * 1000 / ms.reduce((sum, v) => sum + v, 0)).toFixed(1), p50: sorted[Math.ceil(ms.length / 2) - 1],
        p95: sorted[Math.ceil(ms.length * 0.95) - 1], stalls: ms.filter(v => v > 50).length };
      console.log(row);
      report.results.push({ ...row, ms });
    }
    await writeFile(dir + '/results.json', JSON.stringify(report, null, 2));
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
