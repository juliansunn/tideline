// Bounded, local-only measurements for the Performance panel: requests by
// provider, startup steps, frame intervals and GPU times. Recording is cheap
// (a few writes); everything is summarised only when the panel asks.

import type { Provider } from './providers';

export type Outcome = 'ok' | 'http' | 'timeout' | 'error' | 'aborted';
/** Times are epoch ms (performance.timeOrigin + performance.now()), so a worker's and the page's line up. */
export type TapEvent =
  | { k: 'start'; id: string; p: Provider; t: number }
  | { k: 'end'; id: string; t: number; o: Outcome; s?: number };

/** Kept per provider. */
const LATENCIES = 64;
const RECENT = 40;
const FRAMES = 300;
const GPU = 120;
const STEPS = 40;
/** A request that never reports back (its worker was terminated) stops counting as pending. */
export const LOST_MS = 180_000;
const MAX_PENDING = 2000;

type Agg = {
  total: number; ok: number; failed: number; timeouts: number; aborted: number; fallbacks: number;
  lat: number[]; lastFailure?: string; lastFailureAt?: number;
};
export type ProviderSummary = {
  provider: Provider; pending: number; oldestMs: number; total: number; ok: number; failed: number; timeouts: number;
  aborted: number; fallbacks: number; p50: number | null; p95: number | null; lastFailure?: string; lastFailureAgoMs?: number;
};
export type Stat = { n: number; p50: number; p95: number } | null;

export function pct(sorted: ArrayLike<number>, p: number) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
function stat(values: number[]): Stat {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  return { n: s.length, p50: pct(s, 0.5), p95: pct(s, 0.95) };
}

export class DiagStore {
  private pending = new Map<string, { p: Provider; t: number }>();
  private aggs = new Map<Provider, Agg>();
  recent: Array<{ p: Provider; ms: number; o: Outcome; s?: number; end: number }> = [];
  steps: Array<{ name: string; t: number }> = [];
  firstView: number | null = null;
  private frameDt = new Float32Array(FRAMES);
  private frameCpu = new Float32Array(FRAMES);
  private frameAt = new Float64Array(FRAMES);
  private frameN = 0;
  private gpuMs = new Float32Array(GPU);
  private gpuN = 0;

  private agg(p: Provider) {
    let a = this.aggs.get(p);
    if (!a) this.aggs.set(p, (a = { total: 0, ok: 0, failed: 0, timeouts: 0, aborted: 0, fallbacks: 0, lat: [] }));
    return a;
  }

  ingest(e: TapEvent) {
    if (e.k === 'start') {
      if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
      this.pending.set(e.id, { p: e.p, t: e.t });
      return;
    }
    const st = this.pending.get(e.id);
    if (!st) return;
    this.pending.delete(e.id);
    const a = this.agg(st.p), ms = Math.max(0, e.t - st.t);
    a.total++;
    if (e.o === 'ok') a.ok++;
    else if (e.o === 'aborted') a.aborted++;
    else {
      if (e.o === 'timeout') a.timeouts++; else a.failed++;
      a.lastFailure = e.o === 'http' ? `HTTP ${e.s}` : e.o === 'timeout' ? 'timed out' : 'network error';
      a.lastFailureAt = e.t;
    }
    if (e.o !== 'aborted') { a.lat.push(ms); if (a.lat.length > LATENCIES) a.lat.shift(); }
    this.recent.push({ p: st.p, ms, o: e.o, s: e.s, end: e.t });
    if (this.recent.length > RECENT) this.recent.shift();
  }

  /** A source didn't answer (or had nothing) and another stood in. */
  fallback(from: Provider) { this.agg(from).fallbacks++; }

  step(name: string, t: number) {
    if (this.steps.at(-1)?.name === name) return;
    this.steps.push({ name, t });
    if (this.steps.length > STEPS) this.steps.splice(1, 1); // keep the first
  }

  frame(dtMs: number, cpuMs: number, at: number) {
    const i = this.frameN++ % FRAMES;
    this.frameDt[i] = dtMs;
    this.frameCpu[i] = cpuMs;
    this.frameAt[i] = at;
  }
  gpu(ms: number) { this.gpuMs[this.gpuN++ % GPU] = ms; }
  clearGpu() { this.gpuN = 0; }

  /** Pending requests by provider, oldest first. */
  waiting(now: number) {
    const by = new Map<Provider, { n: number; oldest: number }>();
    for (const [id, r] of this.pending) {
      if (now - r.t > LOST_MS) { this.pending.delete(id); continue; }
      const w = by.get(r.p);
      if (w) { w.n++; w.oldest = Math.max(w.oldest, now - r.t); } else by.set(r.p, { n: 1, oldest: now - r.t });
    }
    return [...by].map(([p, w]) => ({ p, ...w })).sort((a, b) => b.oldest - a.oldest);
  }

  providers(now: number): ProviderSummary[] {
    const waiting = new Map(this.waiting(now).map((w) => [w.p, w]));
    const names = new Set<Provider>([...this.aggs.keys(), ...waiting.keys()]);
    return [...names].map((p) => {
      const a = this.aggs.get(p), w = waiting.get(p), l = stat(a?.lat ?? []);
      return {
        provider: p, pending: w?.n ?? 0, oldestMs: w?.oldest ?? 0, total: a?.total ?? 0, ok: a?.ok ?? 0, failed: a?.failed ?? 0,
        timeouts: a?.timeouts ?? 0, aborted: a?.aborted ?? 0, fallbacks: a?.fallbacks ?? 0, p50: l?.p50 ?? null, p95: l?.p95 ?? null,
        lastFailure: a?.lastFailure, lastFailureAgoMs: a?.lastFailureAt ? now - a.lastFailureAt : undefined,
      };
    }).sort((a, b) => b.pending - a.pending || b.oldestMs - a.oldestMs || b.total - a.total);
  }

  /** Frames in the last windowMs: rate, interval and main-thread work per frame. */
  frames(now: number, windowMs = 5000) {
    const n = Math.min(this.frameN, FRAMES), dts: number[] = [], cpus: number[] = [];
    let first = Infinity;
    for (let k = 0; k < n; k++) {
      if (now - this.frameAt[k] > windowMs) continue;
      first = Math.min(first, this.frameAt[k]);
      if (this.frameDt[k] > 0) dts.push(this.frameDt[k]);
      cpus.push(this.frameCpu[k]);
    }
    const span = dts.reduce((s, d) => s + d, 0);
    return { fps: span > 0 ? (dts.length * 1000) / span : null, interval: stat(dts), cpu: stat(cpus), since: first };
  }

  gpuStat() { return stat(Array.from(this.gpuMs.subarray(0, Math.min(this.gpuN, GPU)))); }
}
