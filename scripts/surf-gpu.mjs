// BASE=http://localhost:3000 node scripts/surf-gpu.mjs [out-dir]
// Same Santa Cruz beach camera and swell as trough-check.mjs, at 2× High.
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { profileHdr } from './lake-gpu.mjs';
import { surveyReplay } from './santa-cruz-survey.mjs';

const dir = process.argv[2] ?? 'check-out/surf';
const { BASE = 'http://localhost:3000', MODE, FRAMES = '36' } = process.env;
const pairs = Number(FRAMES);
if (!Number.isInteger(pairs) || pairs <= 0) throw Error('Expected positive FRAMES');
const viewport = { width: 1024, height: 640 };
const path = '/explore/36.9593,-122.0190?debug' + (MODE === 'stream' ? '&runtime=stream' : '');
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (/Shader Error|GL_INVALID|WebGL: INVALID|VALIDATE_STATUS/.test(m.text())) errors.push(m.text()); });
  await page.context().route(/DEM_all/, surveyReplay());
  await page.goto(BASE + path, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 45000 });
  await page.evaluate(() => {
    const e = window.__tideline, s = e.scene;
    e.qualityMode = 'fixed';
    e.applyQuality(0);
    e.setWaveSpeed(0);
    e.waveClock = 0;
    e.phaseAcc.fill(0);
    const day = Math.floor((e.tides.start + e.tides.end) / 172800) * 86400;
    e.setTime(day + 20 * 3600);
    e.setSim({ tide: 1.2, surge: 0, waves: { h: 6, period: 18, from: 200 },
      weather: { cloud: 0.1, rainMm: 0, windMs: 3, windFrom: 300, visKm: 30 } });
    const [x, z] = s.farField.toLocal(-122.012, 36.9625);
    s.rig.apply = () => {
      s.pose = { target: [x, 0, z], yaw: 0.1, pitch: 0.2, distance: 260 };
      Object.assign(s.camera, s.pose);
    };
  });
  await page.waitForFunction(() => {
    const e = window.__tideline, s = e.scene;
    return !window.__world.refining && s.tilesComplete && s.waveFade === 1 && s.meshes.water.visible &&
      !e.bakePending && e.fields[0] && e.sim.waves?.h === 6 && s.shared.uSwell.value[0].x > 0;
  }, null, { timeout: 60000 });
  // Let tile and wave cross-fades complete before replay.
  await page.waitForTimeout(4500);
  const setup = await page.evaluate(() => {
    const e = window.__tideline, s = e.scene, gl = s.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
      buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], samples: s.post?.samples,
      eye: s.eye(), time: e.t, swell: s.shared.uSwell.value.map(v => v.x), sources: [...window.__world.sources] };
  });
  console.log(setup);
  if (!setup.sources.some(s => s.includes('NOAA'))) throw Error('Missing Santa Cruz survey');
  if (errors.length) throw Error(errors[0]);
  await page.screenshot({ path: dir + '/scene.jpg', quality: 90 });
  const timing = await page.evaluate(profileHdr, { surf: true, pairs });
  if (errors.length) throw Error(errors[0]);
  console.log({ samples: timing.samples, wallMs: timing.wallMs, elapsedMs: timing.elapsedMs });
  console.table(timing.summary);
  await writeFile(dir + '/gpu.json', JSON.stringify({ path, setup, viewport, chrome: browser.version(), timing }, null, 2));
} finally { await browser.close(); }
