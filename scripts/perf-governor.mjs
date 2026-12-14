// Governor trace: quality level/fps every 3 s for 48 s at SF and Santa Cruz (vsync on). 's' = loads settled.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
for (const at of ['37.7946,-122.3999', '36.9547,-122.0251']) {
const p = await b.newPage({ viewport: { width: 1200, height: 750 } });
await p.goto((process.env.BASE ?? 'http://localhost:3000') + '/explore/' + at + '?debug');
await p.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 120000 });
const tr = [];
for (let i = 0; i < 16; i++) { await p.waitForTimeout(3000); tr.push(await p.evaluate(() => { const e = window.__tideline; return e.qualityLevel + '/' + Math.round(e.fps) + (window.__tlStats.settled() ? 's' : ''); })); }
console.log(at, tr.join(' '));
await p.close(); }
await b.close();