// The loading bar's model (issue #62): how far a place has got towards its
// first view, from the startup events diagnostics already records (diag.step,
// the engine's first frame, finished requests). Each stage that gates the
// first view has a weight (its typical share of the wait) and a typical
// duration, both from measured cold loads (scripts/load-progress.mjs).
// Within a stage the bar moves with time, steadily up to the typical
// duration and then slowing, and never past 95 % of the stage, so it neither
// jumps nor freezes; where a stage is mostly requests, finished ones against
// the typical count can move it faster. The display
// value only ever rises, and reaches 1 only when the load is done.

import { diag } from './diagnostics';

export type Stage = {
  /** The diag event that ends this stage. */
  until: string;
  /** Share of the whole wait (weights sum to 1). */
  weight: number;
  /** Typical duration (ms). */
  ms: number;
  /** Typical number of requests finishing in it, when it's mostly network. */
  nets?: number;
  /** What the stall message says while it's this stage. */
  stall: string;
  /** The loading line for this stage (else the viewer's own). */
  label?: string;
};

/** From cold loads of Santa Cruz (scripts/load-progress.mjs, production
 *  build, Dec 2026; 12 desktop runs, 8 on DevTools' Fast 4G), ms:
 *              scripts  land sketch  renderer  first frame  terrain   total
 *  desktop      90–750     560–1700    90–400      130–600     ~1000   1.9–4.4 s
 *  Fast 4G       1200      850–1850     ~90         ~115       ~1000   3.2–4.4 s
 *  The land sketch finishes ~9 requests, the terrain ~260 before first view. */
export const STAGES: Stage[] = [
  { until: 'Scripts loaded', weight: 0.19, ms: 900, stall: 'Still loading the page…' },
  { until: 'Sketching the land', weight: 0.01, ms: 20, stall: 'Still loading the page…' },
  { until: 'Starting the renderer', weight: 0.35, ms: 1000, nets: 9, stall: 'Still loading map data…' },
  { until: 'Loading the view', weight: 0.04, ms: 100, stall: 'Still starting the renderer…', label: 'Starting the renderer…' },
  { until: 'frame', weight: 0.06, ms: 170, stall: 'Still preparing the view…', label: 'Preparing the view…' },
  { until: 'First view', weight: 0.35, ms: 1050, nets: 260, stall: 'Still loading map data…', label: 'Loading the view…' },
];

/** No progress for this long (ms): say so. */
export const STALL_MS = 8000;

/** Within a stage: x = elapsed / typical duration → 0..0.95: linear to 0.8,
 *  then slowing (still moving at twice the typical duration). */
export function stageFrac(x: number) {
  if (x <= 0) return 0;
  return x < 0.8 ? x : 0.8 + 0.15 * (1 - Math.exp(-(x - 0.8) / 0.4));
}

export class LoadModel {
  /** Index of the current stage (stages.length when done). */
  i = 0;
  private start = 0;
  private net = 0;
  /** Last real movement (a stage or a request), for the stall message. */
  advanced = 0;
  private shownV = 0;
  private lastT = 0;
  readonly trace: Array<[number, string]> = [];
  constructor(readonly stages: Stage[] = STAGES, t0 = 0) { this.start = this.advanced = this.lastT = t0; }

  get done() { return this.i >= this.stages.length; }
  /** The current stage's loading line, if it has its own. */
  get label() { return this.stages[this.i]?.label ?? null; }
  /** Where the current stage starts (0..1). */
  private base(i = this.i) { let b = 0; for (let k = 0; k < Math.min(i, this.stages.length); k++) b += this.stages[k].weight; return b; }

  /** A diag event at time t (ms). Stages end in order; a stage-ending event
   *  from an earlier stage after the load is done starts a new load from there. */
  event(name: string, t: number) {
    this.trace.push([Math.round(t), name]);
    if (name === 'net') {
      if (!this.done) { this.net++; this.advanced = t; }
      return;
    }
    const k = this.stages.findIndex((s) => s.until === name);
    if (k < 0) return;
    if (this.done && k < this.stages.length - 1) { this.i = k + 1; this.start = this.advanced = t; this.net = 0; this.shownV = this.base(); return; }
    if (k + 1 <= this.i) return;
    this.i = k + 1;
    this.start = this.advanced = t;
    this.net = 0;
  }

  /** Where the bar should be at time t (0..1); below the next stage until it starts. */
  target(t: number) {
    if (this.done) return 1;
    const s = this.stages[this.i];
    let f = stageFrac((t - this.start) / s.ms);
    // Finished requests against the typical count, where that's known.
    if (s.nets && this.net) f = Math.max(f, Math.min(1, this.net / s.nets));
    return this.base() + s.weight * Math.min(0.95, f);
  }

  /** The value to show at time t: eases toward the target, never goes back. */
  shown(t: number) {
    const target = this.target(t), dt = Math.max(0, t - this.lastT);
    this.lastT = t;
    if (this.done) return (this.shownV = 1);
    const next = this.shownV + (target - this.shownV) * (1 - Math.exp(-dt / 200));
    return (this.shownV = Math.max(this.shownV, Math.min(target, next)));
  }

  /** The bar already shows v (the page's own creep before the scripts ran): don't go below it. */
  floor(v: number) { this.shownV = Math.max(this.shownV, Math.min(v, this.target(this.lastT))); }

  /** Nothing real has happened for STALL_MS: the current stage's stall message. */
  stalled(t: number) { return !this.done && t - this.advanced > STALL_MS ? this.stages[this.i].stall : null; }
}

let model: LoadModel | null = null;
/** The page's load (created on first use; replays the steps already recorded). */
export function loadProgress() {
  if (model) return model;
  const m = (model = new LoadModel(STAGES, 0));
  for (const s of diag.store.steps) m.event(s.name, s.t);
  diag.on((e, t) => m.event(e, t));
  if (typeof window !== 'undefined' && (process.env.NODE_ENV !== 'production' || location.search.includes('debug'))) Object.assign(window, { __tlProgress: m });
  return m;
}
