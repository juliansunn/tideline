// Force a checkerboard of loaded tiles over real horizon rings. Compare
// identical cameras with zero, five and nine detailed tiles visible.
// BASE=http://127.0.0.1:3197 node scripts/water-tiles.mjs check-out/water
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';

const dir = process.argv[2] ?? 'check-out/water';
const base = process.env.BASE ?? 'http://127.0.0.1:3000';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  for (const [site, lat, lon] of [['lake', 39.184, -120.078], ['sea', 36.913, -122.025]]) {
    const page = await browser.newPage({ viewport: { width: 1152, height: 656 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', m => { if (/GL_INVALID|Shader Error|VALIDATE_STATUS/.test(m.text())) errors.push(m.text()); });
    // Exercise the same Terrarium fallback on both coasts and inland.
    await page.context().route('https://gis.ngdc.noaa.gov/**', route => route.abort());
    await page.goto(base + '/explore/' + lat + ',' + lon + '?terrain=window&debug', { waitUntil: 'commit' });
    await page.waitForFunction(() => window.__tideline?.scene.firstViewReady, null, { timeout: 120000 });
    await page.evaluate(() => {
      const e = window.__tideline;
      window.__tlDeck.enabled = false;
      e.qualityMode = 'fixed';
      e.applyQuality(0);
      e.setExag(1);
      e.setWaveSpeed(0);
      e.waveClock = 0;
      e.phaseAcc.fill(0);
      e.setSim({ weather: { cloud: 0.05, rainMm: 0, windMs: 5, windFrom: 270, visKm: 75 }, tide: 0.8 });
      e.setTime(Math.floor((e.tides.start + e.tides.end) / 172800) * 86400 + 22 * 3600);
    });
    const views = site === 'lake' ? [['aerial', 7200, 0.32]] : [['aerial', 8600, 0.41], ['low', 4000, 0.06], ['mid', 5500, 0.12]];
    for (const [view, distance, pitch] of views) {
      await page.evaluate(({ lat, lon, site, distance, pitch }) => {
        const s = window.__tideline.scene;
        const [x, z] = s.farField.toLocal(lon, lat);
        s.rig.apply = () => {
          s.pose = { target: [x, site === 'lake' ? 1898 : 1, z], yaw: -3.054, pitch, distance };
          Object.assign(s.camera, s.pose);
        };
      }, { lat, lon, site, distance, pitch });
      await page.waitForFunction(() => window.__tideline.scene.farField.underReady &&
        window.__world.tileReady().every(Boolean) && Number.isFinite(window.__tideline.floodedLevel),
        null, { polling: 250, timeout: 120000 });
      // Let the viewer flush the last batch of arrivals and update the flood map.
      await page.waitForTimeout(2000);
      for (const mode of ['rings', 'split', 'full']) {
        const png = await page.evaluate(async mode => {
          const s = window.__tideline.scene;
          const target = Array.from({ length: 9 }, (_, i) => Number(mode === 'full' || (mode === 'split' && i % 2 === 0)));
          s.setTileReady(target, true);
          await new Promise(requestAnimationFrame);
          // Read immediately after draw, before Chrome clears the drawing buffer.
          return new Promise((resolve, reject) => {
            const render = s.render;
            s.render = function (...args) {
              s.render = render;
              render.apply(this, args);
              if (s.shared.uTileFade.value.some((v, i) => v !== target[i])) return reject(Error('Tile mask changed during capture'));
              resolve(s.canvas.toDataURL().split(',')[1]);
            };
          });
        }, mode);
        if (errors.length) throw Error(errors[0]);
        const file = dir + '/' + site + '-' + view + '-' + mode + '.png';
        await writeFile(file, Buffer.from(png, 'base64'));
        console.log(file);
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}
