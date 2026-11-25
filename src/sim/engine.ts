// The viewer's state and frame loop: tide clock, flooding, runup, HUD text.
// UI-agnostic: React renders the snapshot this emits and calls its setters.

import { TideChart } from './chart';
import { findOceanSeeds, flood, type FloodScratch } from './flood';
import { attachOrbit } from './orbit';
import { FT, stockdon, tideAt, tideTrend, wetSpans } from './physics';
import { Scene } from './scene';
import type { RegionInfo, TideWindow, WavesPayload } from './types';

const MAX_SWASH_M = 90; // runup travels at most this far inland from the waterline
const ft = (m: number, digits = 1) => `${(m / FT).toFixed(digits)} ft`;
const signedFt = (m: number) => `${m >= 0 ? '+' : '−'}${Math.abs(m / FT).toFixed(1)} ft`;

export type Mode = 'live' | 'paused' | 'playing';
export type Layers = { imagery: boolean; intertidal: boolean; swash: boolean };
export type WaveInputs = { hs: number; period: number; shelter: number };

export type Snapshot = {
  when: string;
  rel: string;
  mode: Mode;
  tide: string;
  trend: string;
  waves: string;
  buoy: string;
  runup: string;
  reach: string;
  status: { tone: '' | 'low' | 'high'; text: string };
  inputs: WaveInputs;
  exag: number;
  layers: Layers;
  hasImagery: boolean;
  buoyOnline: boolean;
  probe: null | { left: number; top: number; elev: string; state: string; spans: string };
};

export type EngineData = {
  info: RegionInfo;
  elev: Float32Array;
  tides: TideWindow;
  waves: WavesPayload | { error: string };
  imagery: HTMLImageElement | null;
};

export class Engine {
  private scene: Scene;
  private chart: TideChart;
  private tides: TideWindow;
  private waves: WavesPayload | null;
  private info: RegionInfo;
  private elev: Float32Array;
  private seeds: Int32Array;
  private mask: Uint8Array;
  private scratch: FloodScratch = {};
  private cellM: number;
  private cleanups: Array<() => void> = [];
  private raf = 0;
  private prev = 0;
  private lastHud = 0;
  private lastProbe = 0;
  private reduceMotion: boolean;
  private probeAt: { x: number; y: number; cell: number } | null = null;
  private probeText: Snapshot['probe'] = null;
  private fmt: { clock: Intl.DateTimeFormat; hm: Intl.DateTimeFormat; dayHm: Intl.DateTimeFormat };

  t = Date.now() / 1000;
  mode: Mode = 'live';
  speed = 3600;
  inputs: WaveInputs;
  level = 0;
  runup = 0;
  private floodedLevel = NaN;
  private floodedRunup = NaN;
  private lastFlood = 0;

  constructor(
    canvas: HTMLCanvasElement,
    chartCanvas: HTMLCanvasElement,
    data: EngineData,
    private onSnapshot: (s: Snapshot) => void,
  ) {
    const { info, elev, tides } = data;
    const { region, terrain } = info;
    this.info = info;
    this.elev = elev;
    this.tides = tides;
    this.waves = 'error' in data.waves ? null : data.waves;
    const { width, height } = terrain;
    const extent: [number, number] = [terrain.cell_m[0] * (width - 1), terrain.cell_m[1] * (height - 1)];
    this.cellM = Math.min(...terrain.cell_m);
    this.inputs = {
      hs: this.waves?.hs ?? 2,
      period: this.waves?.period ?? 12,
      shelter: this.waves?.shelter ?? region.shelter,
    };
    const tz = region.time_zone;
    this.fmt = {
      clock: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
      hm: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }),
      dayHm: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }),
    };

    const scene = new Scene(canvas, { elev, width, height, extent });
    this.scene = scene;
    scene.mhhw = region.datums.mhhw;
    const [tx, tz_] = Scene.lonLatToWorld(region.bbox, extent, ...region.camera.target);
    Object.assign(scene.camera, {
      target: [tx, 0, tz_],
      yaw: (-region.camera.heading * Math.PI) / 180,
      pitch: (region.camera.pitch * Math.PI) / 180,
      distance: region.camera.distance,
    });
    if (data.imagery) scene.setImagery(data.imagery);

    this.seeds = findOceanSeeds(elev, width, height);
    this.mask = new Uint8Array(width * height * 2);

    this.chart = new TideChart(chartCanvas, {
      timeZone: tz,
      onScrub: (t) => {
        this.t = t;
        this.mode = 'paused';
        this.emit(true);
      },
    });
    this.chart.setData(tides, region.datums);

    this.cleanups.push(attachOrbit(scene));
    const onTap = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      this.probe(x, y);
    };
    canvas.addEventListener('tap', onTap);
    this.cleanups.push(() => canvas.removeEventListener('tap', onTap));

    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.recomputeRunup();
    this.updateFlood(true);
    this.prev = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  // --- controls ---
  togglePlay() {
    this.mode = this.mode === 'playing' ? 'paused' : 'playing';
    this.emit(true);
  }
  goLive() {
    this.mode = 'live';
    this.t = Date.now() / 1000;
    this.emit(true);
  }
  setSpeed(s: number) {
    this.speed = s;
  }
  setLayers(layers: Partial<Layers>) {
    if (layers.imagery !== undefined) this.scene.useImagery = layers.imagery;
    if (layers.intertidal !== undefined) this.scene.showIntertidal = layers.intertidal;
    if (layers.swash !== undefined) {
      this.scene.showSwash = layers.swash;
      this.updateFlood(true);
    }
    this.emit(true);
  }
  setExag(x: number) {
    this.scene.exag = x;
    this.emit(true);
  }
  setInputs(inputs: Partial<WaveInputs>) {
    Object.assign(this.inputs, inputs);
    this.recomputeRunup();
    this.emit(true);
  }
  resetInputs() {
    if (this.waves) {
      this.inputs.hs = this.waves.hs;
      this.inputs.period = this.waves.period ?? this.inputs.period;
    }
    this.inputs.shelter = this.waves?.shelter ?? this.info.region.shelter;
    this.recomputeRunup();
    this.emit(true);
  }
  closeProbe() {
    this.probeAt = null;
    this.probeText = null;
    this.emit(true);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    for (const c of this.cleanups) c();
    this.chart.dispose();
    this.scene.dispose();
  }

  // --- internals ---
  private get slope() {
    return this.waves?.beach_slope ?? this.info.region.beach_slope;
  }

  private recomputeRunup() {
    const { hs, shelter, period } = this.inputs;
    this.runup = stockdon(hs * shelter, period, this.slope).r2;
  }

  private updateFlood(force = false) {
    const now = performance.now();
    const moved = Math.abs(this.level - this.floodedLevel) > 0.004 || this.runup !== this.floodedRunup;
    if (!force && (!moved || now - this.lastFlood < 45)) return;
    const { width, height } = this.info.terrain;
    flood(this.elev, width, height, this.seeds, this.level, this.scene.showSwash ? this.runup : 0,
      Math.ceil(MAX_SWASH_M / this.cellM), this.mask, this.scratch);
    this.scene.setMask(this.mask);
    this.floodedLevel = this.level;
    this.floodedRunup = this.runup;
    this.lastFlood = now;
  }

  private probe(x: number, y: number) {
    const hit = this.scene.pick(x, y);
    if (!hit) return this.closeProbe();
    this.probeAt = { x, y, cell: hit.cell };
    this.renderProbe();
    this.emit(true);
  }

  private renderProbe() {
    if (!this.probeAt) return;
    const { x, y, cell } = this.probeAt;
    const { hm, dayHm } = this.fmt;
    const e = this.elev[cell];
    const water = this.mask[cell * 2] > 0;
    const swash = this.mask[cell * 2 + 1] > 0;
    let state: string;
    if (water) state = `Under ${ft(this.level - e)} of water`;
    else if (swash) state = 'In the wave runup zone';
    else if (e < this.level) state = 'Below sea level but cut off from the sea';
    else state = `Dry, ${ft(e - this.level)} above the water`;
    const day = this.tides.curve.filter((p) => p.t >= this.t && p.t <= this.t + 24 * 3600);
    const spans = wetSpans(day, e);
    const reach = wetSpans(day, e, this.runup);
    const fmtSpan = ([a, b]: [number, number]) => `${dayHm.format(new Date(a * 1000))}–${hm.format(new Date(b * 1000))}`;
    let text: string;
    if (e < -0.5) text = 'Always under water.';
    else if (spans.length) text = `Next 24 h, tide covers it: ${spans.slice(0, 2).map(fmtSpan).join(', ')}.`;
    else if (reach.length && this.runup > 0) text = `Tide stays below it, but waves reach it: ${reach.slice(0, 2).map(fmtSpan).join(', ')}.`;
    else text = 'Stays dry for the next 24 h at these waves.';
    this.probeText = {
      left: Math.min(window.innerWidth - 262, Math.max(12, x + 12)),
      top: Math.min(window.innerHeight - 160, Math.max(12, y - 20)),
      elev: `${ft(e)} · ${e.toFixed(2)} m`,
      state,
      spans: text,
    };
  }

  private emit(force = false) {
    const now = performance.now();
    if (!force && now - this.lastHud < 200) return;
    this.lastHud = now;
    const { region } = this.info;
    const datums = region.datums;
    const { clock, hm } = this.fmt;
    const t = this.t;
    const diffH = (t - Date.now() / 1000) / 3600;
    const rel = this.mode === 'live' ? 'Live'
      : Math.abs(diffH) < 0.1 ? 'Now'
      : `${diffH > 0 ? 'in' : ''} ${Math.abs(diffH).toFixed(1)} h${diffH < 0 ? ' ago' : ''}`.trim();
    const trend = tideTrend(this.tides.turns, t);
    const { hs, period } = this.inputs;
    let buoy: string;
    if (!this.waves) buoy = 'Buoy offline · manual';
    else {
      const w = this.waves;
      const age = Math.round((Date.now() / 1000 - w.observed) / 60);
      const manual = hs !== w.hs || period !== w.period;
      buoy = manual
        ? `${period} s · manual`
        : `${period} s${w.direction != null ? ` from ${Math.round(w.direction)}°` : ''} · buoy ${w.buoy}, ${age < 90 ? `${age} min` : `${Math.round(age / 60)} h`} ago`;
    }
    let status: Snapshot['status'];
    if (this.level < 0) status = { tone: 'low', text: 'Minus tide: reefs and tidepools below the low-water line are exposed.' };
    else if (this.level + this.runup > datums.mhhw + 0.6) status = { tone: 'high', text: 'Waves are running well above the usual high-tide line. Watch the cliff bases.' };
    else if (this.level > datums.mhhw) status = { tone: 'high', text: 'Above the average higher high tide.' };
    else status = { tone: '', text: trend?.rising ? 'Tide coming in.' : 'Tide going out.' };

    this.onSnapshot({
      when: clock.format(new Date(t * 1000)),
      rel,
      mode: this.mode,
      tide: ft(this.level),
      trend: trend
        ? `${trend.rising ? 'Rising' : 'Falling'} · ${trend.next.kind === 'H' ? 'high' : 'low'} ${ft(trend.next.h)} at ${hm.format(new Date(trend.next.t * 1000))}`
        : '',
      waves: `${hs.toFixed(1)} m`,
      buoy,
      runup: signedFt(this.runup),
      reach: `Water reaches ${ft(this.level + this.runup)}`,
      status,
      inputs: { ...this.inputs },
      exag: this.scene.exag,
      layers: { imagery: this.scene.useImagery, intertidal: this.scene.showIntertidal, swash: this.scene.showSwash },
      hasImagery: this.scene.hasImagery,
      buoyOnline: Boolean(this.waves),
      probe: this.probeText,
    });
  }

  private frame = (nowMs: number) => {
    const dt = (nowMs - this.prev) / 1000;
    this.prev = nowMs;
    const { start, end, curve } = this.tides;
    if (this.mode === 'live') this.t = Date.now() / 1000;
    else if (this.mode === 'playing') {
      this.t += dt * this.speed;
      if (this.t > end) this.t = start;
    }
    this.t = Math.min(end, Math.max(start, this.t));
    this.level = tideAt(curve, this.t) ?? 0;
    const scene = this.scene;
    scene.level = this.level;
    scene.runup = this.runup;
    // Uprush is quick, backwash slower: an asymmetric cycle at the wave period.
    const wall = nowMs / 1000;
    const phase = (wall / Math.max(this.inputs.period, 4)) % 1;
    const shape = phase < 0.3 ? Math.sin((phase / 0.3) * (Math.PI / 2)) : Math.cos(((phase - 0.3) / 0.7) * (Math.PI / 2));
    scene.swashReach = this.reduceMotion ? 0.8 : 0.3 + 0.7 * shape;
    const g = scene.elevationAtWorld(scene.camera.target[0], scene.camera.target[2]);
    scene.camera.target[1] = Math.max(g ?? 0, this.level) * scene.exag;

    this.updateFlood();
    scene.render(this.reduceMotion ? 0 : wall);
    this.chart.t = this.t;
    this.chart.now = Date.now() / 1000;
    this.chart.runup = scene.showSwash ? this.runup : 0;
    this.chart.draw();
    if (this.probeAt && nowMs - this.lastProbe > 400) {
      this.lastProbe = nowMs;
      this.renderProbe();
    }
    this.emit();
    this.raf = requestAnimationFrame(this.frame);
  };
}
