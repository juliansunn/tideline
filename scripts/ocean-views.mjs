// #48/#49. BASE=http://localhost:3000 OUT=/tmp/ocean node scripts/ocean-views.mjs
// Rungs 0/3/6 are High/Medium/Low. Use RUNGS=0,1,2,3,4,5,6,7,8,9 for all.
// MIXED=1 adds a second swell and wind sea. MOTION=1 orbits the frozen sunset scene.
// MOTION=live repeats that camera path while waves run at normal speed.
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { compareWater } from './water-comparison.mjs';
import { nextSunEvent } from '../src/sim/sky.ts';

const compare = process.argv.find(a => a.startsWith('--compare-water='));
const out = process.env.OUT ?? '/tmp/ocean';
const rungs = (process.env.RUNGS ?? '0,3,6,9').split(',').map(Number);
const winds = (process.env.WINDS ?? '0,7,15').split(',').map(Number);
const skies = (process.env.SKIES ?? 'sunset,noon,overcast').split(',');
const heights = (process.env.HEIGHTS ?? '20,300,2000').split(',').map(Number);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
  page.on('pageerror', e => { console.error(e.message); process.exitCode = 1; });
  page.on('console', m => {
    if (/Shader Error|GL_INVALID|WebGL: INVALID|VALIDATE_STATUS/.test(m.text())) {
      console.error(m.text());
      process.exitCode = 1;
    }
  });
  await page.goto((process.env.BASE ?? 'http://localhost:3000') + '/explore/36.94,-122.019?debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => {
    const s = window.__tideline?.scene;
    return s?.farField?.underReady && s.tileProg[4] > .99 && !s.rig.moving;
  }, null, { timeout: 120000 });
  const noon = await page.evaluate(mixed => {
    const e = window.__tideline;
    e.qualityMode = 'fixed';
    e.setExag(1);
    e.weatherLocal = null;
    e.waveSpeed = 0;
    e.waveClock = 30;
    e.phaseAcc.fill(0);
    const swell = { h: 1.5, period: 12, from: 235 };
    if (mixed) {
      e.liveSlots = () => [swell, { h: .8, period: 9, from: 272 }, { h: .5, period: 5, from: 285 }];
      e.reach = () => 1;
    }
    e.setSim({ tide: 0, waves: mixed ? null : swell });
    e.scene.rig.takeOver();
    e.nav.settle = () => {}; // Keep ground clearance from moving the test camera.
    Object.assign(e.scene.camera, { pitch: .16, distance: 125, yaw: Math.PI });
    return new Date(e.t * 1000).setUTCHours(20, 0, 0, 0) / 1000;
  }, !!process.env.MIXED);
  // Pause ten to fifteen minutes before sunset, with the disc above the horizon.
  const sunset = nextSunEvent(noon - 86400, 36.94, -122.019).at - 13 * 60;
  await page.waitForFunction(() => {
    const e = window.__tideline;
    return e.scene.tilesComplete && !e.bakePending && e.bakedKey === e.bakeKey() && e.scene.fade === 1;
  }, null, { timeout: 120000 });
  for (const rung of rungs) {
    await page.evaluate(r => window.__tideline.applyQuality(r), rung);
    for (const sky of skies) for (const wind of winds) for (const height of heights) {
      const name = 'q' + rung + '-' + sky + '-' + wind + '-' + height;
      const state = await page.evaluate(async ({ sky, wind, height, time }) => {
        const e = window.__tideline, s = e.scene;
        e.setTime(time);
        e.setSimWeather({ humidityPct: 60, cloud: sky === 'overcast' ? 1 : 0, visKm: 30, rainMm: 0, windMs: wind, windFrom: 285 });
        e.updateSky();
        const [sx, sy, sz] = s.sky.sunDir;
        const yaw = sky === 'sunset' ? Math.atan2(-sx, -sz) : Math.PI;
        const pitch = height === 20 ? .16 : .23;
        const [x, z] = s.farField.toLocal(-122.019, 36.94);
        // Keep the look-at point in this window even from 2 km up.
        const d = Math.min(1200, height / Math.tan(pitch));
        Object.assign(s.camera, { distance: d / Math.cos(pitch), pitch, yaw,
          target: [x - Math.sin(yaw) * d, height - d * Math.tan(pitch), z - Math.cos(yaw) * d] });
        for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
        return { y: s.eye()[1], sun: sy, wind: s.uniforms.uWind.value.length(), q: e.qualityLevel,
          fade: s.waveFade, time: new Date(e.t * 1000).toISOString() };
      }, { sky, wind, height, time: sky === 'sunset' ? sunset : noon });
      console.log(name, JSON.stringify(state));
      if (Math.abs(state.y - height) > 1 || Math.abs(state.wind - wind) > .01 || state.q !== rung ||
          (sky === 'sunset' && !(state.sun > 0 && state.sun < .06)))
        throw new Error('Incorrect test conditions');
      const moving = process.env.MOTION && sky === 'sunset' && wind === 7 && height === 20;
      if (moving && process.env.MOTION === 'live') await page.evaluate(() => { window.__tideline.waveSpeed = 1; });
      for (let frame = 0; frame < (moving ? 48 : 1); frame++) {
        const data = await page.evaluate(async frame => {
          const e = window.__tideline, s = e.scene;
          if (frame) s.camera.yaw += .001;
          await new Promise(requestAnimationFrame);
          return s.renderer.domElement.toDataURL('image/jpeg', .96);
        }, frame);
        await writeFile(out + '/' + name + (frame ? '-' + frame : '') + '.jpg', Buffer.from(data.split(',')[1], 'base64'));
      }
      if (compare) {
        await page.evaluate(() => { window.__tideline.waveSpeed = 1; });
        await page.waitForTimeout(8500);
        console.log('Water ABBA', await compareWater(page, compare.slice('--compare-water='.length)));
      }
      if (compare || (moving && process.env.MOTION === 'live')) await page.evaluate(() => {
        const e = window.__tideline;
        e.waveSpeed = 0;
        e.waveClock = 30;
        e.phaseAcc.fill(0);
      });
    }
  }
} finally { await browser.close(); }
