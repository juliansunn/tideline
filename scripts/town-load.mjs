// Town load timeline: cold-load a place, wait until the detail layer settles
// (or a cap), and summarise where tile time went (stats.tiles, detail.ts).
//   node scripts/town-load.mjs [lat,lon] [capSeconds]
import { chromium } from 'playwright-core';
const at = process.argv[2] ?? '37.7946,-122.3999';
const cap = Number(process.argv[3] ?? 60);
const base = process.env.BASE ?? 'http://localhost:3000';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
try {
  const ctx = await b.newContext({ viewport: { width: 1400, height: 800 } });
  const p = await ctx.newPage();
  const longs = [];
  if (process.env.TEXTRACE) await p.addInitScript(() => {
    // Every texture upload: time and size, by the app function behind it (three's frames skipped).
    window.__tex = {};
    const P = WebGL2RenderingContext.prototype;
    for (const name of ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'generateMipmap']) {
      const f = P[name];
      P[name] = function (...a) {
        const t = performance.now();
        const r = f.apply(this, a);
        const dt = performance.now() - t;
        const st = new Error().stack.split('\n').slice(2).map((l) => l.trim()).filter((l) => !l.includes('three') && !l.includes('node_modules'));
        const who = name + ' ' + (st[0] ?? '?').replace(/\(?(http[^)]*\/)?([^/)]+?)(\?[^:)]*)?:(\d+):\d+\)?/, '$2:$4');
        // texSubImage2D(target, level, x, y, w, h, format, type, data) or (…, x, y, format, type, source)
        const src = a[a.length - 1];
        const w = name === 'texSubImage2D' && a.length >= 9 ? a[4] : src?.width ?? a[3], h = name === 'texSubImage2D' && a.length >= 9 ? a[5] : src?.height ?? a[4];
        const px = (w | 0) * (h | 0);
        const kind = (src?.constructor?.name ?? typeof src) + ' ' + w + 'x' + h + ' L' + a[1];
        const e = (window.__tex[who + ' | ' + kind] ??= { n: 0, ms: 0, mpx: 0, maxMs: 0 });
        e.n++; e.ms += dt; e.mpx += px / 1e6; e.maxMs = Math.max(e.maxMs, dt);
        return r;
      };
    }
  });
  await p.addInitScript(() => {
    window.__long = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  });
  const t0 = Date.now();
  await p.goto(base + '/explore/' + at + '?debug');
  await p.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 120000 });
  const ready = (Date.now() - t0) / 1000;
  // PROFILE=1: a main-thread CPU profile from here until settled; top self time printed.
  const cdp = process.env.PROFILE ? await ctx.newCDPSession(p) : null;
  const nowAtStart = cdp ? await p.evaluate(() => performance.now()) : 0;
  if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
  const r = await p.evaluate(async (cap) => {
    const s = window.__tlStats, start = performance.now();
    // Settled: the detail layer had work and has none left (stats.tiles may be absent on older builds).
    let settledAt = null, seen = false;
    const trace = [];
    while (performance.now() - start < cap * 1000) {
      await new Promise((r) => setTimeout(r, 250));
      const busy = s.busy.detail?.() ?? 0;
      trace.push(s.detailParts?.() ?? busy);
      if (busy > 0) seen = true;
      if (seen && busy === 0 && performance.now() - start > 3000) { settledAt = (performance.now() - start) / 1000; break; }
    }
    if (!s.tiles) return { settleS: settledAt };
    const busyTrace = trace.map((t) => (typeof t === 'object' ? Object.values(t).join('.') : t)).join(' ');
    const T = s.tiles.filter((t) => !t.replace);
    const med = (a) => { a = a.filter((v) => v != null && !isNaN(v)).sort((x, y) => x - y); return a.length ? Math.round(a[Math.floor(a.length / 2)]) : null; };
    const p90 = (a) => { a = a.filter((v) => v != null && !isNaN(v)).sort((x, y) => x - y); return a.length ? Math.round(a[Math.floor(a.length * 0.9)]) : null; };
    const near = T.filter((t) => !t.lite);
    const firstAsk = Math.min(...near.map((t) => t.asked));
    const lastShown = Math.max(...near.filter((t) => t.shown).map((t) => t.shown));
    const longs = window.__long.filter(([st]) => st >= firstAsk);
    return {
      settleS: settledAt, busyTrace: busyTrace.slice(-400), stuck: s.tiles.filter((t) => !t.end && !t.shown).map((t) => ({ k: t.k, at: +((t.asked - firstAsk) / 1000).toFixed(1), data: t.data ? +((t.data - t.asked) / 1000).toFixed(1) : null, photos: !!t.photos, built: !!t.built, kinds: t.kinds })).slice(0, 12), nearTiles: near.length, shown: near.filter((t) => t.shown).length, rebuilds: s.tiles.filter((t) => t.replace).length,
      firstAskToLastShownS: +((lastShown - firstAsk) / 1000).toFixed(1),
      dataMs: { med: med(near.map((t) => t.data - t.asked)), p90: p90(near.map((t) => t.data - t.asked)) },
      photoWaitMs: { med: med(near.map((t) => t.photos - t.data)) },
      workerMs: { med: med(near.map((t) => t.buildMs)), p90: p90(near.map((t) => t.buildMs)), sum: Math.round(near.reduce((a, t) => a + (t.buildMs ?? 0), 0)) },
      queueMs: { med: med(near.map((t) => t.built - t.photos - (t.buildMs ?? 0))), p90: p90(near.map((t) => t.built - t.photos - (t.buildMs ?? 0))) },
      commitWaitMs: { med: med(near.map((t) => t.shown - t.built)), p90: p90(near.map((t) => t.shown - t.built)) },
      stagesSum: (() => { const o = {}; for (const t of near) for (const [k, v] of Object.entries(t.stages ?? {})) o[k] = (o[k] ?? 0) + v; for (const k in o) o[k] = Math.round(o[k]); return o; })(),
      builds: near.filter((t) => t.buildMs != null).length,
      shownAtS: (() => { const a = near.filter((t) => t.shown).map((t) => (t.shown - firstAsk) / 1000).sort((x, y) => x - y); return { n: a.length, p50: +(a[Math.floor(a.length * 0.5)] ?? 0).toFixed(1), p90: +(a[Math.floor(a.length * 0.9)] ?? 0).toFixed(1), last: +(a[a.length - 1] ?? 0).toFixed(1) }; })(),
      rebuildAtS: s.tiles.filter((t) => t.replace).map((t) => +((t.asked - firstAsk) / 1000).toFixed(1)).slice(0, 30),
      ends: (() => { const o = {}; for (const t of s.tiles) { const e = t.end ?? (t.shown ? 'shown' : t.built ? 'built' : 'open'); o[e] = (o[e] ?? 0) + 1; } return o; })(),
      endsByS: (() => { const o = {}; for (const t of s.tiles) if (t.end) { const b = Math.floor((t.asked - firstAsk) / 5000) * 5; o[t.end + '@' + b] = (o[t.end + '@' + b] ?? 0) + 1; } return o; })(),
      timeline: near.filter((t) => t.shown).sort((a, b) => a.asked - b.asked).map((t) => [+((t.asked - firstAsk) / 1000).toFixed(1), Math.round(t.data - t.asked), Math.round(t.photos - t.data), Math.round(t.buildMs ?? -1), Math.round(t.built - t.photos - (t.buildMs ?? 0)), Math.round(t.shown - t.built)].join('/')).join(' '),
      kindsP90: (() => { const o = {}; for (const t of near) for (const [k, v] of Object.entries(t.kinds ?? {})) (o[k] ??= []).push(v); for (const k in o) { const a = o[k].sort((x, y) => x - y); o[k] = { n: a.length, med: a[Math.floor(a.length / 2)], p90: a[Math.floor(a.length * 0.9)] }; } return o; })(),
      loads: window.__tlLoads?.stats?.() ?? null,
      lastNoGroundS: +((Math.max(...s.tiles.filter((t) => t.end === 'noGround').map((t) => t.asked)) - firstAsk) / 1000).toFixed(1),
      uploadKB: (() => { const o = {}; let max = 0; for (const t of s.tiles) if (t.bytes) { let sum = 0; for (const [k, v] of Object.entries(t.bytes)) { o[k] = (o[k] ?? 0) + v / 1024; sum += v; } max = Math.max(max, sum / 1024); } for (const k in o) o[k] = Math.round(o[k]); return { ...o, maxTile: Math.round(max) }; })(),
      patched: s.tiles.filter((t) => t.patched).length,
      longList: longs.filter(([, d]) => d >= 80),
      tex: window.__tex ? Object.fromEntries(Object.entries(window.__tex).sort((a, b) => b[1].ms - a[1].ms).slice(0, 15).map(([k, v]) => [k, { n: v.n, ms: Math.round(v.ms), maxMs: Math.round(v.maxMs), mpx: +v.mpx.toFixed(1) }])) : undefined,
      // Each long task (≥80 ms), with the tiles that went on screen in the frame before it (MB to upload).
      longWhy: longs.filter(([, d]) => d >= 80).map(([st, d]) => Math.round(d) + 'ms:' + s.tiles.filter((t) => t.shown && t.shown <= st + d && t.shown >= st - 40).map((t) => { let b = 0; for (const v of Object.values(t.bytes ?? {})) b += v; return (t.lite ? 'L' : t.replace ? (t.patched ? 'P' : 'R') : 'N') + (b / 1048576).toFixed(0); }).join(',')),
      liteBuilt: s.tiles.filter((t) => t.lite && t.shown).length,
      // When the last of each kind went on screen (s after the first ask): far (lite) tiles, rebuilds (photos in), near tiles.
      lastShownS: (() => { const L = (f) => { const a = s.tiles.filter((t) => f(t) && t.shown).map((t) => t.shown); return a.length ? +((Math.max(...a) - firstAsk) / 1000).toFixed(1) : null; }; return { near: L((t) => !t.lite && !t.replace), rebuild: L((t) => t.replace && !t.lite), lite: L((t) => t.lite) }; })(),
      busyEnd: Object.fromEntries(Object.entries(s.busy).map(([k, f]) => [k, f()])),
      longTasks: { n: longs.length, sumMs: Math.round(longs.reduce((a, [, d]) => a + d, 0)), max: Math.round(Math.max(0, ...longs.map(([, d]) => d))) },
    };
  }, cap);
  console.log(JSON.stringify({ at, ready, ...r }));
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const acc = new Map();
    profile.samples.forEach((id, i) => { const n = byId.get(id), f = n.callFrame; const k = (f.functionName || '(anon)') + ' ' + f.url.split('/').pop().split('?')[0] + ':' + (f.lineNumber + 1); acc.set(k, (acc.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0)); });
    const top = [...acc.entries()].filter(([k]) => !k.startsWith('(idle)')).sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.TOP ?? 30));
    for (const [k, v] of top) console.log((v / 1000).toFixed(0).padStart(6) + 'ms ' + k);
    // The same, only inside long tasks (≥ 80 ms): what the stalls are made of.
    const longs = r.longList ?? [];
    if (longs.length) {
      const inLong = new Map();
      let t = 0;
      profile.samples.forEach((id, i) => {
        t += profile.timeDeltas[i] ?? 0;
        const ms = nowAtStart + t / 1000;
        if (!longs.some(([st, d]) => ms >= st && ms <= st + d)) return;
        const f = byId.get(id).callFrame; const k = (f.functionName || '(anon)') + ' ' + f.url.split('/').pop().split('?')[0] + ':' + (f.lineNumber + 1);
        inLong.set(k, (inLong.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0));
      });
      console.log('--- inside long tasks (' + longs.length + ', ' + Math.round(longs.reduce((a, [, d]) => a + d, 0)) + ' ms)');
      for (const [k, v] of [...inLong.entries()].filter(([k]) => !k.startsWith('(idle)')).sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log((v / 1000).toFixed(0).padStart(6) + 'ms ' + k);
    }
  }
} finally { await b.close(); }
