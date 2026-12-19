// Loading progress check (issue #62): cold-load a place several times and
// compare the loading bar with the real wait. Each run is a fresh browser
// context (empty HTTP cache). Reports the time the loading screen fades
// (from navigation) and, for each run, the bar's value at 25/50/75 % of
// that wait, the largest jump and the longest stretch without movement.
//   node scripts/load-progress.mjs [runs] [--fast4g] [--shots]   (BASE=http://localhost:3000)
import { chromium } from 'playwright-core';
const runs = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 3);
const fast4g = process.argv.includes('--fast4g');
const shots = process.argv.includes('--shots');
const at = process.env.AT ?? '36.9547,-122.0251'; // Santa Cruz
const base = process.env.BASE ?? 'http://localhost:3000';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const out = [];
try {
  for (let i = 0; i < runs; i++) {
    const ctx = await b.newContext({ viewport: { width: 1400, height: 800 } });
    const p = await ctx.newPage();
    if (fast4g) {
      // DevTools' "Fast 4G" preset.
      const cdp = await ctx.newCDPSession(p);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 165, downloadThroughput: (9e6 / 8) * 0.9, uploadThroughput: (1.5e6 / 8) * 0.9 });
    }
    await p.addInitScript(() => {
      const r = (window.__lp = { samples: [], done: null, ready: null });
      const tick = () => {
        // What is drawn: the fill's scale (the CSS creep before the scripts, then LoadProgress).
        const fill = document.querySelector('.overlay [role="progressbar"] > span');
        if (fill) { const tf = getComputedStyle(fill).transform; r.samples.push([performance.now(), Math.round(100 * (tf && tf !== 'none' ? new DOMMatrixReadOnly(tf).a : 0))]); }
        const o = document.querySelector('.overlay');
        if (r.done === null && o?.classList.contains('done')) r.done = performance.now();
        if (r.ready === null && window.__tideline?.scene?.firstViewReady) r.ready = performance.now();
        if (r.done === null) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await p.goto(base + '/explore/' + at + '?debug', { timeout: 120000, waitUntil: 'commit' });
    if (shots) for (const ms of [800, 1600]) { await p.waitForTimeout(800); await p.screenshot({ path: `${process.env.SHOTS ?? '.'}/lp-${i}-${ms}.png` }).catch(() => {}); }
    const ok = await p.waitForFunction(() => window.__lp.done !== null, null, { timeout: 60000 }).then(() => true, () => false);
    if (!ok) {
      // Report what it was stuck on instead of failing the whole run.
      out.push({ stuck: await p.evaluate(() => ({ text: document.querySelector('.overlay')?.textContent, steps: (window.__tlProgress?.trace ?? []).filter((e) => e[1] !== 'net').slice(-4), ready: window.__tideline?.scene?.firstViewReady ?? null })) });
      await ctx.close();
      continue;
    }
    const r = await p.evaluate(() => ({ ...window.__lp, trace: window.__tlProgress?.trace ?? null }));
    const s = r.samples;
    const at50 = (f) => { const t = r.done * f; let v = null; for (const [ts, x] of s) if (ts <= t) v = x; return v; };
    let jump = 0, still = 0, lastT = s[0]?.[0] ?? 0, back = 0;
    for (let k = 1; k < s.length; k++) {
      const d = s[k][1] - s[k - 1][1];
      if (d < 0) back++;
      jump = Math.max(jump, d);
      if (d > 0) { still = Math.max(still, s[k][0] - lastT); lastT = s[k][0]; }
    }
    out.push({ doneMs: Math.round(r.done), readyMs: r.ready && Math.round(r.ready), bar: s.length ? { at25: at50(0.25), at50: at50(0.5), at75: at50(0.75), last: s.at(-1)[1], maxJump: jump, maxStillMs: Math.round(still), backwards: back } : null, trace: r.trace });
    await ctx.close();
  }
} finally { await b.close(); }
console.log(JSON.stringify(out, null, 1));
const d = out.filter((o) => o.doneMs).map((o) => o.doneMs).sort((a, b) => a - b);
console.log('overlay fade ms: median', d[d.length >> 1], 'all', d.join(' '));
