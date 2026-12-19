// BASE=http://localhost:3140 node scripts/flight-cliffs.mjs [output directory]
// Follow Emerald Bay toward the west shore. Use real elevation, imagery,
// canopy and tile scheduling. Frame captures are for inspection, not timing.
import { mkdir, writeFile } from 'node:fs/promises';
import { openBenchPage } from './bench-browser.mjs';

const dir = process.argv[2] ?? 'check-out/flight-cliffs';
const base = process.env.BASE ?? 'http://localhost:3000';
const seconds = Number(process.env.SECONDS_FLIGHT ?? 20);
if (!(seconds >= 5 && seconds <= 90)) throw Error('Expected SECONDS_FLIGHT from 5 to 90');
const start = [-120.082, 38.966];
const finish = [-120.106, 38.955];
await mkdir(dir, { recursive: true });
const browser = await openBenchPage({ width: 640, height: 360 });
const { page } = browser;
try {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(m.text())) errors.push(m.text()); });
  await page.goto(base + '/explore/' + start[1] + ',' + start[0] + '?runtime=stream&debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.quadTerrain?.firstViewReady && window.__detail, null, { timeout: 45000 });
  const report = await page.evaluate(async ({ start, finish, seconds }) => {
    const e = window.__tideline, s = e.scene, q = s.quadTerrain;
    const detail = window.__detail, gl = s.renderer.getContext();
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setExag(1);
    e.setWaveSpeed(0);
    e.setSim({ weather: { cloud: 0.1, rainMm: 0, windMs: 4, windFrom: 270, visKm: 40 } });
    e.setTime(Math.floor((e.tides.start + e.tides.end) / 172800) * 86400 + 21 * 3600);
    const line = t => start.map((a, i) => a + (finish[i] - a) * t);
    // Probe the same geographic positions on successive frames. Camera
    // motion alone would otherwise look like a sudden change in elevation.
    const probes = [];
    for (let i = 0; i <= 20; i++) {
      const [lon, lat] = line(i / 20);
      for (let j = -3; j <= 4; j++) probes.push([lon, lat + j * 0.0015]);
    }
    const prev = [], frames = [], jumps = [];
    const tick = () => new Promise(requestAnimationFrame);
    let fraction = 0;
    s.rig.apply = () => {
      const [x, z] = s.farField.toLocal(...line(fraction));
      const yaw = 1.91, pitch = 0.24, distance = 780;
      const r = distance * Math.cos(pitch);
      s.pose = { target: [x - r * Math.sin(yaw), 2150 - distance * Math.sin(pitch), z - r * Math.cos(yaw)], yaw, pitch, distance };
      Object.assign(s.camera, s.pose);
    };
    const warmup = performance.now();
    while (performance.now() - warmup < 10000 &&
      (performance.now() - warmup < 2000 || ![...detail.tiles.values()].some(t => t.treeMats.length))) await tick();
    const began = performance.now();
    let lastImage = -Infinity;
    const render = s.render;
    s.render = function (...args) {
      render.apply(this, args);
      const ms = Math.round(performance.now() - began);
      const splits = [], photos = [], growing = [];
      for (const t of q.drawn) {
        const u = t.mat.uniforms;
        if (t.appear === 1) splits.push(t.key);
        if (u.uHasPImg.value && u.uImgFade.value > 0 && u.uImgFade.value < 1) photos.push(t.key);
      }
      let instances = 0;
      for (const [key, t] of detail.tiles) {
        if (!t.group.visible || !t.treeMats.length) continue;
        for (const mesh of t.group.children) {
          if (!mesh.visible || !t.treeMats.includes(mesh.material)) continue;
          instances += mesh.geometry.instanceCount;
          if (t.treeFade > 0 && t.treeFade < 1 && !growing.includes(key)) growing.push(key);
        }
      }
      for (const [i, point] of probes.entries()) {
        const now = q.ground(...point), old = prev[i];
        if (now && old && now.z > old.z) {
          jumps.push({ frame: frames.length, point, from: old.z, to: now.z, height: now.h, step: Math.abs(now.h - old.h) });
        }
        prev[i] = now;
      }
      const frame = { ms, fraction, splits, photos, growing, instances };
      if (ms - lastImage > 160 || splits.length || fraction === 1) {
        frame.image = s.canvas.toDataURL('image/jpeg', 0.88).split(',')[1];
        lastImage = ms;
      }
      frames.push(frame);
    };
    do {
      fraction = Math.min(1, (performance.now() - began) / (seconds * 1000));
      await tick();
      if (gl.isContextLost()) throw Error('Context lost');
    } while (fraction < 1);
    s.render = render;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { start, finish, seconds, frames, jumps, buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) };
  }, { start, finish, seconds });
  const { frames, jumps } = report;
  for (const [i, frame] of frames.entries()) {
    if (!frame.image) continue;
    frame.file = String(i).padStart(4, '0') + '.jpg';
    await writeFile(dir + '/' + frame.file, Buffer.from(frame.image, 'base64'));
    delete frame.image;
  }
  const count = key => new Set(frames.flatMap(f => f[key])).size;
  const summary = { frames: frames.length, splits: count('splits'), photos: count('photos'), growing: count('growing'),
    peakInstances: Math.max(...frames.map(f => f.instances)), refinements: jumps.length,
    maxStep: Math.max(0, ...jumps.map(j => j.step)) };
  console.log({ ...summary, gpu: report.gpu, buffer: report.buffer, errors });
  await writeFile(dir + '/report.json', JSON.stringify({ ...report, summary, errors, device: browser.device }, null, 2));
  const captures = frames.filter(f => f.file).map(f => ({
    file: f.file, ms: f.ms, splits: f.splits.length, photos: f.photos.length, growing: f.growing.length,
  }));
  await writeFile(dir + '/index.html', `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Emerald Bay · Tile transitions</title>
<style>
body{max-width:1280px;margin:3vw auto;padding:0 3vw;background:#10191e;color:#edf4f4;font:16px/1.5 system-ui}
img,input{width:100%;accent-color:#9cd9d3} button{padding:6px 12px;margin:12px 0}
</style>
<h1>Emerald Bay</h1>
<img alt="Streamed cliff flight">
<input type="range" min="0" value="0" max="${captures.length - 1}" aria-label="Flight frame">
<output></output> <button>Next split</button>
<script>
const frames = ${JSON.stringify(captures)};
const slider = document.querySelector('input');
function show() {
  const f = frames[slider.value];
  document.querySelector('img').src = f.file;
  document.querySelector('output').textContent = f.file + ' · ' + f.ms + ' ms · ' + f.splits +
    ' splits · ' + f.photos + ' photo blends · ' + f.growing + ' growing tree tiles';
}
slider.oninput = show;
document.querySelector('button').onclick = () => {
  const index = frames.findIndex((f, i) => i > Number(slider.value) && f.splits);
  slider.value = index < 0 ? 0 : index;
  show();
};
show();
</script></html>`);
  if (errors.length) throw Error(errors[0]);
  if (!summary.splits || !summary.refinements || !summary.photos || !summary.growing || !summary.peakInstances)
    throw Error('Incomplete coverage, need terrain splits, probe refinements, photo blends and growing trees');
} finally { await browser.close(); }
