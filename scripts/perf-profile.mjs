// Steady-state main-thread CPU profile (10 s) after 35 s of loading, forced High quality.
//   node scripts/perf-profile.mjs <lat,lon> [fly]
import { chromium } from 'playwright-core';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal'] });
const at = process.argv[2], fly = process.argv[3] === 'fly';
const p = await b.newPage({ viewport: { width: 1200, height: 750 } });
await p.goto((process.env.BASE ?? 'http://localhost:3000') + '/explore/' + at + '?debug');
await p.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 120000 });
await p.evaluate(() => { const e = window.__tideline; e.qualityMode = 'fixed'; e.applyQuality(0); e.scene.camera.distance = 900; e.scene.camera.pitch = 0.45; });
await p.waitForTimeout(35000);
if (fly) { await p.getByRole('button', { name: /Fly/ }).click(); await p.waitForTimeout(2000); }
const cdp = await p.context().newCDPSession(p);
await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start');
const fr = await p.evaluate(async () => { const f = []; let l = performance.now(); const T = l; await new Promise(d => { const s = () => { const n = performance.now(); f.push(n - l); l = n; if (n - T < 10000) requestAnimationFrame(s); else d(); }; requestAnimationFrame(s); }); f.sort((a, b) => a - b); return { n: f.length, p50: f[f.length >> 1].toFixed(1), p95: f[Math.floor(f.length * .95)].toFixed(1), long: f.filter(x => x > 50).length, settled: window.__tlStats.settled(), busy: Object.fromEntries(Object.entries(window.__tlStats.busy).map(([k, f]) => [k, f()]).filter(([, v]) => v)) }; });
const { profile } = await cdp.send('Profiler.stop');
const byId = new Map(profile.nodes.map(n => [n.id, n])); const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const nm = n => (n.callFrame.functionName || '(anon)') + ' ' + n.callFrame.url.replace(/^.*\//, '').slice(0, 30) + ':' + (n.callFrame.lineNumber + 1);
const self = new Map(), incl = new Map(); let total = 0;
profile.samples.forEach((id, i) => { const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000; total += dt; const n = byId.get(id); self.set(nm(n), (self.get(nm(n)) ?? 0) + dt); const seen = new Set(); for (let x = id; x != null; x = parent.get(x)) { const k = nm(byId.get(x)); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt); } } });
const top = m => [...m].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.TOP ?? 70)).map(([k, v]) => Math.round(v) + ' ' + k).join('\n');
console.log(JSON.stringify(fr), '\ntotal ms', Math.round(total), '\nSELF\n' + top(self) + '\nINCL\n' + top(incl));
await b.close();