// BASE=http://localhost:3032 MODE=stream NOAA=delay node scripts/terrain-bench.mjs
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const sites = {
  SantaCruz: '36.962,-122.02', Tokyo: '35.68,139.76', CapeTown: '-33.925,18.424',
  Rio: '-22.9068,-43.1729', Alps: '46.58,12.01', Tahoe: '38.966,-120.07',
};
const { BASE = 'http://localhost:3000', MODE, NOAA, SITE } = process.env;
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  for (const [site, coords] of Object.entries(sites)) {
    if (SITE && SITE !== site) continue;
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    page.on('pageerror', e => console.warn(e.message.slice(0, 160)));
    let requests = 0;
    page.context().on('request', r => { if (r.url().includes('DEM_all')) requests++; });
    const fixture = NOAA === 'fixture' && new Float32Array(readFileSync('tests/fixtures/santa-cruz/terrain.f32').buffer);
    if (NOAA) await page.context().route(/DEM_all/, async r => {
      if (NOAA === 'delay') await new Promise(resolve => setTimeout(resolve, 90000).unref());
      if (NOAA === 'empty' || fixture) {
        const [w,h] = new URL(r.request().url()).searchParams.get('size').split(',').map(Number);
        const grid = new Float32Array(w*h).fill(-99999);
        const params = new URL(r.request().url()).searchParams;
        if (fixture && params.get('bboxSR') === '4326') {
          const [west,south,east,north] = params.get('bbox').split(',').map(Number);
          for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
            const i = Math.floor((west+(east-west)*(x+.5)/w+122.07)/.08*1280);
            const j = Math.floor((36.976-north+(north-south)*(y+.5)/h)/.03*601);
            if (i>=0 && i<1280 && j>=0 && j<601) grid[y*w+x] = fixture[j*1280+i]+.042672;
          }
        }
        return r.fulfill({body: Buffer.from(grid.buffer), headers:{'Access-Control-Allow-Origin':'*'}});
      }
      return r.abort();
    });
    if (process.env.NO_IMAGE) await page.context().route('https://*.nationalmap.gov/**', r => r.abort());
    await page.goto(BASE + '/explore/' + coords + '?debug' + (MODE === 'stream' ? '&runtime=stream' : ''), {waitUntil:'commit'});
    const time = async predicate => page.waitForFunction(predicate, null, {timeout: 90000, polling: 100})
      .then(h => h.jsonValue()).catch(() => null);
    const first = await time(() => Math.round(window.__first?.submit || (window.__tideline?.scene.firstViewReady && performance.now())));
    const globalMs = first && await time(() => window.__world?.loadedCount() === 9 && Math.round(performance.now()));
    const full = NOAA === 'delay' ? null : globalMs && await time(() => window.__world?.loadedCount() === 9 && !window.__world.refining && Math.round(performance.now()));
    console.log(site, { first, globalMs, full, requests }, await page.evaluate(() => ({
      previewMs: window.__first?.submit, loaded: window.__world?.loadedCount(), sources: [...(window.__world?.sources ?? [])],
      decisions: [...new Set(window.__tlStats?.events.map(e => e.kind).filter(k => /^(noaa|terrarium)/.test(k)))],
    })));
    const refined = await page.evaluate(() => [...(window.__world?.sources ?? [])].some(s => s.includes('NOAA')));
    if (!globalMs || !first || (NOAA && site === 'SantaCruz' && !requests) ||
        (NOAA === 'fixture' && site === 'SantaCruz' && !refined) ||
        (NOAA && NOAA !== 'fixture' && refined) || (site !== 'SantaCruz' && requests)) process.exitCode = 1;
    if (process.env.PANEL) {
      await page.getByRole('button', { name: 'World settings' }).click();
      const toggle = page.locator('summary', { hasText: 'Performance' });
      if (!await toggle.evaluate(el => el.parentElement.open)) await toggle.click();
      const terrain = page.locator('.perf-startup').getByText(/Terrarium sketch/);
      await terrain.waitFor({ state: 'visible' });
      console.log(await terrain.innerText());
    }
    await page.close();
  }
} finally { await browser.close(); }
