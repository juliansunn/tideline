// "Copy diagnostics": a plain-text report of a Summary plus the browser's
// context. No coordinates, place names, URLs or credentials: requests appear
// only by provider.

import type { Summary } from './index';

const s1 = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const ms = (v: number | null | undefined, d = 1) => (v == null ? '–' : `${v.toFixed(d)} ms`);

export type BrowserInfo = { ua: string; screen: string; cores?: number; memoryGb?: number; network?: string; runtime: string };

export function browserInfo(): BrowserInfo {
  const n = navigator as Navigator & { deviceMemory?: number; connection?: { effectiveType?: string; saveData?: boolean } };
  return {
    ua: n.userAgent,
    screen: `${innerWidth}×${innerHeight} CSS px @${devicePixelRatio}x`,
    cores: n.hardwareConcurrency,
    memoryGb: n.deviceMemory,
    network: n.connection?.effectiveType ? n.connection.effectiveType + (n.connection.saveData ? ' (save-data)' : '') : undefined,
    runtime: new URLSearchParams(location.search).get('runtime') === 'stream' ? 'stream' : 'classic',
  };
}

export function report(s: Summary, b: BrowserInfo, capturedAt = new Date()): string {
  const L: string[] = [];
  L.push('Tideline diagnostics');
  L.push(`Build: ${s.build} · runtime: ${b.runtime}`);
  L.push(`Captured: ${capturedAt.toISOString()}, ${s1(s.now)} after navigation`);
  L.push(`Browser: ${b.ua}`);
  L.push(`Screen: ${b.screen}${b.cores ? ` · ${b.cores} cores` : ''}${b.memoryGb ? ` · ${b.memoryGb} GB` : ''}${b.network ? ` · network ${b.network}` : ''}`);
  const r = s.render;
  if (r) L.push(`Renderer: ${r.api} · ${r.gpu} · ${r.width}×${r.height} px (dpr ${r.dpr}) · quality ${r.quality} · WebGPU ${r.webgpu === null ? 'unknown' : r.webgpu ? 'yes' : 'no'}`);
  L.push('');
  L.push('Startup');
  if (s.nav.response) L.push(`  ${'Page response'.padEnd(22)} ${s1(s.nav.response)}`);
  for (const st of s.steps) L.push(`  ${st.name.padEnd(22)} ${s1(st.t)}`);
  L.push(s.firstView !== null ? `  time to first view: ${s1(s.firstView)}` : `  no first view yet (${s1(s.now)} so far, step: ${s.current})`);
  for (const w of s.waiting) L.push(`  waiting on ${w.p}: ${w.n} pending, oldest ${s1(w.oldest)}`);
  if (s.terrain) L.push(`  ${s.terrain}`);
  if (s.tiles) L.push(`  tiles: ${s.tiles}`);
  L.push('');
  L.push('Requests by provider (pending · oldest · p50 · p95 · ok · failed · timeouts · aborted · fallbacks)');
  for (const p of s.providers)
    L.push(`  ${p.provider.padEnd(10)} ${p.pending} · ${p.pending ? s1(p.oldestMs) : '–'} · ${ms(p.p50, 0)} · ${ms(p.p95, 0)} · ${p.ok} · ${p.failed} · ${p.timeouts} · ${p.aborted} · ${p.fallbacks}${p.lastFailure ? `  (last failure: ${p.lastFailure}, ${s1(p.lastFailureAgoMs ?? 0)} ago)` : ''}`);
  if (!s.providers.length) L.push('  none yet');
  L.push('');
  L.push('Frames (last 5 s)');
  const f = s.frames;
  L.push(`  ${f.fps == null ? '–' : f.fps.toFixed(0)} fps · frame interval median ${ms(f.interval?.p50)} p95 ${ms(f.interval?.p95)} · main-thread work median ${ms(f.cpu?.p50)} p95 ${ms(f.cpu?.p95)}`);
  L.push(`  GPU time: ${s.gpu.state === 'unavailable' ? 'unavailable (no GPU timer queries in this browser)' : s.gpu.state === 'off' ? 'not measured (panel closed)' : s.gpu.stat ? `median ${ms(s.gpu.stat.p50)} p95 ${ms(s.gpu.stat.p95)} (${s.gpu.stat.n} frames)` : 'measuring…'}`);
  const work = Object.entries(s.work).filter(([, v]) => v > 0);
  L.push(`  outstanding work: ${work.length ? work.map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}`);
  L.push('');
  L.push('Recent requests (newest first)');
  for (const q of s.recent) L.push(`  ${q.p.padEnd(10)} ${q.o === 'http' ? `HTTP ${q.s}` : q.o} ${ms(q.ms, 0)}, ${s1(q.ago)} ago`);
  if (!s.recent.length) L.push('  none yet');
  return L.join('\n');
}
