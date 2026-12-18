// Streamed Lake Tahoe, fixed forecast and camera. Capture the final water
// surface and compare MSAA at the same drawing-buffer size.
// BASE=http://127.0.0.1:3197 node scripts/lake-bench.mjs check-out/tahoe [--gpu]
import { profileHdr } from './lake-gpu.mjs';
import { openBenchPage } from './bench-browser.mjs';
import { mkdir, writeFile } from 'node:fs/promises';

const gpu = process.argv.includes('--gpu');
const dir = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'check-out/tahoe';
const base = process.env.BASE ?? 'http://127.0.0.1:3000';
const frames = Number(process.env.FRAMES ?? (gpu ? 40 : 60));
const cover = Number(process.env.COVER ?? 22);
if (!Number.isInteger(frames) || frames < 1 || !(cover >= 0 && cover <= 100)) throw Error('Expected positive FRAMES and COVER from 0 to 100');
const viewport = { width: 640, height: 360 };
const location = { lat: 38.966, lon: -120.07 };
await mkdir(dir, { recursive: true });
const browser = await openBenchPage(viewport);
try {
  const { page } = browser;
  page.on('crash', () => console.log('Browser tab crashed'));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(m.text())) errors.push(m.text()); });
  await page.route('**/v1/forecast?**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.get('latitude')?.includes(',')) return route.continue();
    const hourly = { time: [0], cloud_cover_low: [cover], cloud_cover_mid: [0], cloud_cover_high: [0], precipitation: [0] };
    return route.fulfill({ json: Array(25).fill({ hourly }), headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.goto(base + '/explore/' + location.lat + ',' + location.lon + '?debug&runtime=stream', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tlDeck?.grid && window.__tideline.scene.firstViewReady, null, { timeout: 45000 }).catch(async error => {
    console.log(await page.evaluate(() => ({
      engine: !!window.__tideline, grid: !!window.__tlDeck?.grid, enabled: window.__tlDeck?.enabled,
      ready: window.__tideline?.scene.firstViewReady, lost: window.__tideline?.scene.renderer.getContext().isContextLost(),
      text: document.body.innerText.slice(0, 280),
    })));
    throw error;
  });
  const setup = await page.evaluate(async ({ lon, lat, cover }) => {
    const readyMs = performance.now();
    const e = window.__tideline, s = e.scene;
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setExag(1);
    e.setWaveSpeed(0);
    e.waveClock = 0;
    e.phaseAcc.fill(0);
    e.setSim({ weather: { cloud: cover / 100, rainMm: 0, windMs: 4, windFrom: 270, visKm: 30 } });
    const day = Math.floor((e.tides.start + e.tides.end) / 172800) * 86400;
    e.setTime(day + 21 * 3600);
    window.__tlDeck.setVolumetric(true);
    const [x, z] = s.farField.toLocal(lon, lat);
    s.rig.apply = () => {
      s.pose = { target: [x, 1898, z], yaw: 1.06, pitch: 0.065, distance: 650 };
      Object.assign(s.camera, s.pose);
    };
    const start = performance.now();
    do {
      await new Promise(resolve => setTimeout(resolve, 500));
    } while (performance.now() - start < 30000 && (performance.now() - start < 5000 || !window.__tlStats.settled()));
    const gl = s.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { readyMs, cover, gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL), buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      ground: s.groundWithSource(x, z), mirror: s.reflLast, time: e.t, settled: window.__tlStats.settled(),
      samples: s.post?.samples, eye: s.eye(), cloud: window.__tlDeck.mesh.visible };
  }, { ...location, cover });
  if (errors.length) throw Error(errors[0]);
  console.log(setup);
  const report = { setup, location, viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    device: browser.device, chrome: browser.version, runs: [] };
  if (gpu) {
    report.gpuTiming = await page.evaluate(profileHdr, { pairs: frames });
    if (errors.length) throw Error(errors[0]);
    const { wallMs, elapsedMs, samples, mirror, summary } = report.gpuTiming;
    console.log({ wallMs, elapsedMs, samples, mirror });
    console.table(summary);
    await writeFile(dir + '/gpu.json', JSON.stringify(report, null, 2));
  }
  for (const aa of gpu ? [] : [true, false, false, true]) {
    const run = await page.evaluate(async ({ aa, frames }) => {
      const s = window.__tideline.scene, stats = window.__tlStats;
      const tick = () => new Promise(requestAnimationFrame);
      s.setPost(aa, true);
      for (let i = 0; i < 15; i++) await tick();
      const ms = [], startSeq = stats.seq;
      let prev = await tick();
      for (let i = 0; i < frames; i++) {
        const now = await tick();
        ms.push(+(now - prev).toFixed(2));
        prev = now;
      }
      const sorted = ms.slice().sort((a, b) => a - b);
      return { samples: s.post.samples, mirror: s.reflLast, changes: stats.seq - startSeq,
        buffer: [s.canvas.width, s.canvas.height], p50: sorted[Math.ceil(frames / 2) - 1],
        p95: sorted[Math.ceil(frames * 0.95) - 1], stalls: ms.filter(t => t > 50).length, ms };
    }, { aa, frames });
    report.runs.push(run);
    const { ms, ...summary } = run;
    console.log(summary);
    await writeFile(dir + '/results.json', JSON.stringify(report, null, 2));
  }
  // Read back after timing. Compare the rippled surface with the sky fallback.
  for (const mode of ['msaa', 'single', 'sky']) {
    const png = await page.evaluate(async mode => {
      const s = window.__tideline.scene;
      s.setPost(mode === 'msaa', true);
      if (mode === 'sky') s.reflScale = 0;
      await new Promise(requestAnimationFrame);
      return new Promise(resolve => {
        const render = s.render;
        s.render = function (...args) {
          s.render = render;
          render.apply(this, args);
          resolve(s.canvas.toDataURL().split(',')[1]);
        };
      });
    }, mode);
    await writeFile(dir + '/' + mode + '.png', Buffer.from(png, 'base64'));
  }
  if (errors.length) throw Error(errors[0]);
  const review = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lake Tahoe · Tideline</title>
<style>
body{margin:3vw auto;max-width:1280px;padding:0 3vw;background:#10191e;color:#edf4f4;font:16px/1.5 system-ui}
h1{font:normal clamp(26px,4vw,50px) Georgia;margin:.2em 0}small{color:#9cd9d3;letter-spacing:.12em}
figure{position:relative;margin:16px 0;--cut:50%}img{width:100%;display:block}
#left{position:absolute;inset:0;clip-path:inset(0 calc(100% - var(--cut)) 0 0)}
figure:after{content:"";position:absolute;left:var(--cut);inset-block:0;border-left:2px solid white}
footer{display:flex;align-items:center;gap:1em}input{flex:1;min-width:40px;accent-color:#9cd9d3}
select{font:inherit;color:inherit;background:#233842;padding:.4em;border:0;border-radius:5px}
</style>
<small>TIDELINE &nbsp; / &nbsp; ${cover}% CLOUD COVER &nbsp; / &nbsp; ${setup.buffer.join(' × ')}</small>
<h1>Lake Tahoe</h1>
<figure><img src="single.png" alt="Planar reflection with MSAA off"><img id="left" src="sky.png" alt="Comparison"></figure>
<footer><select aria-label="Compare with"><option value="sky">Sky only</option><option value="msaa">MSAA on</option></select>
<input type="range" aria-label="Comparison split"><span>Reflection · MSAA off</span></footer>
<script>
document.querySelector('select').onchange = e => document.querySelector('#left').src = e.target.value + '.png';
document.querySelector('input').oninput = e => document.querySelector('figure').style.setProperty('--cut', e.target.value + '%');
</script></html>`;
  await writeFile(dir + '/index.html', review);
} finally { await browser.close(); }
