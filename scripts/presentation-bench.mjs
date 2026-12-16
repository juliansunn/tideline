// Compare CDP compositor output with DOM wheel timestamps, without disabling vsync.
// Fixture mode replays only the first-view XYZ requests in memory, fails other
// providers, and excludes the full simulation. Live mode runs the whole app.
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const [mode = 'fixture', base = 'http://127.0.0.1:3174'] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
const dir = 'docs/bench/stream/' + mode;
const results = [];
const fixture = new Map();
const fixtureMode = mode === 'fixture';
const next = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  if (fixtureMode) {
    for (let z = 11; z <= 16; z++) {
      const x = Math.floor(329.84746666666666 * 2 ** (z - 11)),
        y = Math.floor(797.4330228199277 * 2 ** (z - 11));
      const urls = [
        `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`,
      ];
      if (z === 11) urls.push('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/11/329/797.png');
      for (const url of urls) {
        const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (
          !res.ok ||
          !res.headers.get('content-type')?.startsWith('image/') ||
          /no-store/i.test(res.headers.get('cache-control') || '')
        )
          throw Error('fixture unavailable ' + res.status);
        fixture.set(url, { contentType: res.headers.get('content-type'), body: Buffer.from(await res.arrayBuffer()) });
      }
    }
  }
  for (let run = 0; run < (fixtureMode ? 3 : 2); run++) {
    const ctx = await browser.newContext({
      viewport: { width: 1024, height: 640 },
      deviceScaleFactor: 1,
      serviceWorkers: fixtureMode ? 'block' : 'allow',
    });
    let warm = false;
    if (fixtureMode)
      await ctx.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith(base + '/')) return route.continue();
        const tile = fixture.get(url);
        if (!tile || (run === 2 && url.includes('/tile/16/'))) return route.abort('failed');
        await next(warm ? 1 : 40 + tile.body.length / 2500);
        await route
          .fulfill({ ...tile, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
          .catch(() => {});
      });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.addEventListener('wheel', (e) => (window.wheelAt = e.timeStamp), { capture: true, once: true });
    });
    for (warm of [false, true]) {
      const row = { run, warm, frames: [], errors: [] };
      const onError = (e) => row.errors.push(e.message);
      page.on('pageerror', onError);
      const shaderCheck = (message) => {
        if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(message.text()))
          row.errors.push(message.text().slice(0, 500));
      };
      page.on('console', shaderCheck);
      const session = await ctx.newCDPSession(page);
      let origin = Infinity,
        wheel = false,
        previous;
      let chain = Promise.resolve();
      session.on('Page.screencastFrame', (event) => {
        void session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
        const t = event.metadata.timestamp * 1000;
        const src = Buffer.from(event.data, 'base64');
        chain = chain.then(async () => {
          if (t < origin) return;
          const a = await sharp(src).resize(96, 60).removeAlpha().greyscale().raw().toBuffer();
          let sum = 0,
            sum2 = 0,
            diff = 0;
          for (let i = 960; i < 4800; i++) {
            sum += a[i];
            sum2 += a[i] ** 2;
            if (previous) diff += Math.abs(a[i] - previous[i]);
          }
          const sd = Math.sqrt(sum2 / 3840 - (sum / 3840) ** 2);
          row.frames.push([Math.round(t - origin), Math.round(sd), Math.round(diff / 3840)]);
          if (sd < 15) return;
          previous = a;

          if (!wheel) {
            wheel = true;
            row.present = t - origin;
            await writeFile(dir + '-' + run + '-' + Number(warm) + '.jpg', src);
            await session
              .send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 512, y: 320, deltaX: 0, deltaY: -220 })
              .catch(() => {});
          } else if (diff / 3840 > 5 && !row.changed) {
            row.changed = t - origin;
            await writeFile(dir + '-' + run + '-' + Number(warm) + '-wheel.jpg', src);
          }
        });
      });
      await page.goto(
        base + '/explore/36.9593,-122.0190?debug&' + (mode === 'legacy' ? 'terrain=window' : 'runtime=stream'),
        { waitUntil: 'commit' },
      );
      origin = await page.evaluate(() => performance.timeOrigin);
      await session.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
      for (let i = 0; i < (mode === 'legacy' ? 360 : 200) && !row.changed; i++) await next(25);
      await session.send('Page.stopScreencast');
      await chain;
      Object.assign(row, await page.evaluate(() => ({ marks: window.__first, wheelAt: window.wheelAt })));
      if (row.wheelAt && row.changed > row.wheelAt) row.latency = row.changed - row.wheelAt;
      results.push(row);
      console.log(JSON.stringify(row));
      await session.detach();
      page.off('pageerror', onError);
      page.off('console', shaderCheck);
      await page.goto('about:blank');
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await writeFile(
    dir + '.json',
    JSON.stringify(
      {
        results,
        fixture: [...fixture.values()].map((t) => [t.body.length, createHash('sha256').update(t.body).digest('hex')]),
      },
      null,
      2,
    ),
  );
}
