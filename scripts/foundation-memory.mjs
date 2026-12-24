// node scripts/foundation-memory.mjs [BASE]
// Is a tree mesh keeping its entire worker response alive after upload?
// Collect only in this separate probe. Forced GC would distort frame timings.
import { openBenchPage } from './bench-browser.mjs';

if (process.env.CDP) throw Error('Use an isolated local Chrome');
const base = process.argv[2] ?? 'http://127.0.0.1:3287';
const { page, close, version } = await openBenchPage({ width: 960, height: 600 }, 1);
try {
  const cdp = await page.context().newCDPSession(page);
  await page.addInitScript(() => {
    const results = [];
    window.detailResults = results;
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          const out = data?.out;
          if (!out?.buildings || !out.trees.some(Boolean)) return;
          // Track only the envelope. Mesh attributes can legitimately stay
          // live until first draw, and collision data stays for the tile.
          const arrays = [...Object.values(out.buildings), out.roofAtlas?.data];
          const bytes = arrays.reduce((n, a) => n + (a?.byteLength ?? 0), 0);
          results.push({ ref: new WeakRef(out), bytes });
        });
      }
    };
  });
  await page.goto(base + '/explore/36.9517,-122.0368?debug&rung=4', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 90000 });
  await page.waitForTimeout(12000);
  const count = await page.evaluate(() => window.detailResults.length);
  if (!count) throw Error('No mixed building/tree worker results to test');
  await page.waitForTimeout(2000);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const result = await page.evaluate(count => {
    const engine = window.__tideline;
    if (!engine || engine.scene.renderer.getContext().isContextLost()) throw Error('Lost renderer');
    const retained = window.detailResults.slice(0, count).filter(r => r.ref.deref());
    const trees = [...window.__detail.tiles.values()].filter(t => t.treeMats.length).length;
    return { trees, retained: retained.length, referencedBytes: retained.reduce((n, r) => n + r.bytes, 0) };
  }, count);
  console.log(JSON.stringify({ version, count, ...result, backingStorageSize: heap.backingStorageSize }));
  if (!result.trees) throw Error('No resident tree tiles');
  if (result.retained) throw Error('Worker results still reachable after GC');
} finally { await close(); }
