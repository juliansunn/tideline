// The page's diagnostics (issue #31): what's loading from where, how the
// startup is going, and what frames cost. Starts recording when first
// imported (the viewer's modules), so a panel opened later still has the
// startup. Everything stays in this tab; nothing is sent anywhere.

import { DiagStore, type ProviderSummary, type Stat, type TapEvent } from './store';
import { tapFetch } from './tap';
import { GpuTimer } from './gpuTimer';
import type { Provider } from './providers';

export type RenderInfo = { api: string; gpu: string; width: number; height: number; dpr: number; quality: string; webgpu: boolean | null };
export type GpuState = 'off' | 'unavailable' | 'measuring';

export type Summary = {
  build: string;
  /** ms since navigation */
  now: number;
  steps: Array<{ name: string; t: number }>;
  current: string;
  firstView: number | null;
  /** Before first view: what the startup is waiting on, oldest first. */
  waiting: Array<{ p: Provider; n: number; oldest: number }>;
  tiles: string;
  terrain?: string;
  providers: ProviderSummary[];
  frames: { fps: number | null; interval: Stat; cpu: Stat };
  gpu: { state: GpuState; stat: Stat };
  render: RenderInfo | null;
  work: Record<string, number>;
  recent: Array<{ p: Provider; ms: number; o: string; s?: number; ago: number }>;
  nav: { response?: number; dom?: number };
};

const epoch = () => performance.timeOrigin + performance.now();

class Diagnostics {
  readonly store = new DiagStore();
  /** Set by the panel while it is open: GPU timer queries run only then. */
  gpuWanted = false;
  private timer: GpuTimer | null = null;
  private timerGl: WebGL2RenderingContext | null = null;
  private gpuMissing = false;
  /** Probes the viewer registers; read only when a summary is asked for. */
  render: (() => RenderInfo) | null = null;
  work: (() => Record<string, number>) | null = null;
  tiles = '';
  private sketchMs: number | null = null;
  private surveys = { applied: 0, skipped: 0, empty: 0, failed: 0 };

  terrainStart() {
    this.sketchMs = null;
    this.surveys = { applied: 0, skipped: 0, empty: 0, failed: 0 };
  }
  terrainSketch(ms: number) { this.sketchMs = Math.round(ms); }
  survey(outcome: keyof typeof this.surveys) {
    this.surveys[outcome]++;
    if (outcome === 'empty' || outcome === 'failed') this.fallback('NOAA');
  }
  private terrainSummary() {
    const { applied, skipped, empty, failed } = this.surveys;
    if (this.sketchMs === null && !(applied + skipped + empty + failed)) return;
    const base = this.sketchMs === null ? 'Terrarium sketch unavailable' : `Terrarium sketch in ${this.sketchMs} ms`;
    return `${base} · NOAA tiles ${applied} applied, ${skipped} skipped, ${empty} empty, ${failed} failed`;
  }

  ingest = (e: TapEvent) => { this.store.ingest(e); if (e.k === 'end') this.emit('net'); };
  /** Startup events for the loading bar (loadProgress.ts): each step's name,
   *  'frame' for the engine's first frame, 'net' for each finished request. */
  private listeners = new Set<(event: string, t: number) => void>();
  private framed = false;
  on(fn: (event: string, t: number) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(event: string) { if (this.listeners.size) { const t = performance.now(); for (const fn of this.listeners) fn(event, t); } }
  /** A startup step began (shown with its time since navigation). */
  step(name: string) { this.store.step(name, performance.now()); this.emit(name); }
  firstView() {
    if (this.store.firstView !== null) return;
    this.store.firstView = performance.now();
    this.step('First view');
  }
  fallback(from: Provider) { this.store.fallback(from); }
  frame(dtMs: number, cpuMs: number) {
    this.store.frame(dtMs, cpuMs, performance.now());
    if (!this.framed) { this.framed = true; this.emit('frame'); }
  }

  /** Around the frame's draw calls. Costs nothing unless the panel is open. */
  gpuBegin(gl: WebGL2RenderingContext) {
    if (!this.gpuWanted) { if (this.timer) this.gpuStop(); return; }
    if (this.timerGl !== gl) { this.gpuStop(); this.timerGl = gl; this.timer = GpuTimer.create(gl); this.gpuMissing = !this.timer; }
    const t = this.timer;
    if (!t) return;
    for (const ms of t.poll()) this.store.gpu(ms);
    t.begin();
  }
  gpuEnd() { this.timer?.end(); }
  private gpuStop() {
    this.timer?.dispose();
    this.timer = null;
    this.timerGl = null;
    this.store.clearGpu();
  }

  summary(): Summary {
    const nowE = epoch(), now = performance.now(), s = this.store;
    const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
    const f = s.frames(now);
    const waiting = s.waiting(nowE);
    let work: Record<string, number> = {};
    try { work = this.work?.() ?? {}; } catch {}
    let render: RenderInfo | null = null;
    try { render = this.render?.() ?? null; } catch {}
    return {
      build: BUILD,
      now,
      steps: s.steps.slice(),
      current: s.steps.at(-1)?.name ?? 'Starting',
      firstView: s.firstView,
      waiting: s.firstView === null ? waiting : [],
      tiles: this.tiles,
      terrain: this.terrainSummary(),
      providers: s.providers(nowE),
      frames: { fps: f.fps, interval: f.interval, cpu: f.cpu },
      gpu: { state: !this.gpuWanted ? 'off' : this.gpuMissing ? 'unavailable' : 'measuring', stat: s.gpuStat() },
      render,
      work,
      recent: s.recent.slice(-15).reverse().map((r) => ({ p: r.p, ms: r.ms, o: r.o, s: r.s, ago: nowE - r.end })),
      nav: { response: nav?.responseEnd || undefined, dom: nav?.domContentLoadedEventEnd || undefined },
    };
  }
}

/** Version and commit (next.config.ts), and which build. */
export const BUILD = `${process.env.TL_BUILD || 'dev'} (${process.env.NODE_ENV})`;

export const diag = new Diagnostics();

if (typeof window !== 'undefined') {
  tapFetch(diag.ingest);
  diag.step('Scripts loaded');
}
