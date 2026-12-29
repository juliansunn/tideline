import { streamStartup } from '../stream/startup';
// The viewer's state and frame loop: tide clock, wave clock, flooding,
// runup, the "what if" sandbox and HUD text. UI-agnostic: React renders the
// snapshot this emits and calls its setters.

import { packHeights, type Rect } from './textureEdits';
import { TideChart } from './chart';
import { changedRows, erodeLand, MAP_OCEAN, findOceanSeeds, flood, guardBelow, INTERTIDAL, markIntertidal, SHORE_BUFFER_M, reachMask, MAX_SWASH_M, WATER, type FloodGuard, type FloodScratch } from './flood';
import { shiftGrid } from './shift';
import { bakeLight, type LightMap } from './lighting';
import { surfFocus, type Focus } from './focus';
import { surfRange } from '../lib/format';
import { MapNav } from './nav';
import { FT, stockdon, tideAt, tideTrend, wetSpans } from './physics';
import { Scene, type Quality } from './scene';
import { moonPhase } from './astro';
import { CLEAR, blendWind, litShare, moonPhaseName, moonPosition, nextSunEvent, skyState, sunPosition, toWorld, weatherAt, type Weather } from './sky';
import type { RegionInfo, TideWindow, WavesPayload } from './types';
import { Governor } from './governor';
import { deviceKey, forgetRemovedSettings, guessRung, readSignals, rememberedRung, rememberRung } from './device';
import { GpuTimer } from '../lib/diagnostics/gpuTimer';
import { diag } from '../lib/diagnostics';
import { Jobs } from './jobs';
import { stats } from './stats';
import {
  bakeWaveField, blendBuoy, combinedHs, downsample, peakPeriod, swellsAt, travelVector,
  type MarineHourLike, type Swell, type WaveGrid,
} from './waves';

const ft = (m: number, digits = 1) => `${(m / FT).toFixed(digits)} ft`;
const signedFt = (m: number) => `${m >= 0 ? '+' : '−'}${Math.abs(m / FT).toFixed(1)} ft`;
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
const SPREAD_K = 0.07; // must match the shader: each slot's two components
/** Rebake when the tide moves this far (m), or period/direction change this much. */
const BAKE_LEVEL = 0.4;
const BAKE_PERIOD = 0.5;
const BAKE_DIR = 4;
const TAU = 2 * Math.PI;
/** Stands for a field the worker holds (see gotFields). */
const HAVE_FIELD = new Float32Array(0);

export type Mode = 'live' | 'paused' | 'playing';
export type Layers = { imagery: boolean; swash: boolean; focus: boolean };
/** Sandbox overrides. null = use live data. */
/** rise: sea level rise (m) on top of the tide (and surge), for what-ifs. */
export type Sim = { tide: number | null; surge: number; rise: number; waves: Swell | null; weather: Partial<Weather> | null };
/** auto: the governor picks the rung; fixed: held where applyQuality put it (benches, ?debug&rung=N). */
export type QualityMode = 'auto' | 'fixed';
/** Quality levels, best first, each a little cheaper than the last (see
 *  governor.ts). What goes first is what costs most and shows least: how
 *  often the sun-shadow map is redrawn, then pixels (MSAA where the device's
 *  pixels are already fine, then the render scale between the device's
 *  ratio and one CSS pixel), and only then what shows: shadow and reflection
 *  sizes, the water grid, tree thinning, bloom; below one CSS pixel last of
 *  all, since soft pixels are what shows most.
 *  At DPR 2 MSAA costs ~2.4 ms a frame (docs/bench/renderer-54.md), so a
 *  Retina laptop keeps it only with headroom (rungs 0-1).
 *  Also: distance trees start thinning at (m; kept high: thinned trees grow
 *  to keep the canopy's cover, so the look barely changes with frame rate;
 *  eased, see Scene.easeThin). Close-up imagery stays on at every level:
 *  it's where the sharp photo and painted roads come from (dropping it made
 *  the roads blur away mid-session).
 *  Keep a 512px shadow map even at Lowest. Throttle depth passes instead.
 *  px: share of the device's pixel ratio (capped at 2), not below min CSS px;
 *  sh/shN: shadow map size / refresh interval in frames; rf/rfN: reflection
 *  size (share of the drawing buffer, 0 off) / every rfN frames; aa: MSAA
 *  (2 on, 1 only where the device ratio is under 1.75, 0 off); vol: volumetric
 *  clouds (the top rung only: they're the first thing to go). */
type Rung = { px: number; min: number; waterGrid: number; thinD: number; sh: number; shN: number; rf: number; rfN: number; aa: 0 | 1 | 2; bloom: boolean; vol?: boolean };
const LADDER: Rung[] = [
  { px: 1.0, min: 1, waterGrid: 420, thinD: 900, sh: 2048, shN: 1, rf: 0.75, rfN: 2, aa: 2, bloom: true, vol: true },
  { px: 1.0, min: 1, waterGrid: 420, thinD: 900, sh: 2048, shN: 2, rf: 0.75, rfN: 2, aa: 2, bloom: true },
  { px: 1.0, min: 1, waterGrid: 420, thinD: 900, sh: 2048, shN: 2, rf: 0.6, rfN: 2, aa: 1, bloom: true },
  { px: 0.85, min: 1, waterGrid: 420, thinD: 900, sh: 1024, shN: 2, rf: 0.5, rfN: 2, aa: 1, bloom: true },
  { px: 0.75, min: 1, waterGrid: 400, thinD: 850, sh: 1024, shN: 3, rf: 0.5, rfN: 2, aa: 1, bloom: true },
  { px: 0.7, min: 1, waterGrid: 380, thinD: 800, sh: 1024, shN: 3, rf: 0.4, rfN: 3, aa: 0, bloom: false },
  { px: 0.62, min: 1, waterGrid: 340, thinD: 750, sh: 1024, shN: 3, rf: 0.35, rfN: 3, aa: 0, bloom: false },
  { px: 0.55, min: 0.88, waterGrid: 300, thinD: 700, sh: 512, shN: 3, rf: 0.35, rfN: 3, aa: 0, bloom: false },
  { px: 0.5, min: 0.75, waterGrid: 240, thinD: 600, sh: 512, shN: 4, rf: 0, rfN: 1, aa: 0, bloom: false },
  { px: 0.4, min: 0.6, waterGrid: 160, thinD: 500, sh: 512, shN: 6, rf: 0, rfN: 1, aa: 0, bloom: false },
];
/** Loading counts as settled after this long at most (endless streaming), for stepping down. */
const LOAD_CAP_MS = 45000;
const levelName = (l: number) => (l <= 1 ? 'High' : l <= 4 ? 'Medium' : l <= 7 ? 'Low' : 'Lowest');
const deviceDpr = () => Math.min(window.devicePixelRatio || 1, 2);
const ladderQuality = (l: number, terrainStep: number): Quality => {
  const q = LADDER[l], device = deviceDpr();
  return { dpr: Math.max(Math.min(device, q.min), device * q.px), waterGrid: q.waterGrid, terrainStep: l >= 7 ? 2 : terrainStep };
};
type WeatherRow = { t: number; humidityPct?: number | null; cloud: number | null; visKm: number | null; precipMm: number | null; windMs: number | null; windDir: number | null; airC?: number | null; code?: number | null };

export type Snapshot = {
  /** The time shown (unix s, to the minute) and the window it can move in. */
  t: number;
  start: number;
  end: number;
  when: string;
  rel: string;
  mode: Mode;
  tide: string;
  trend: string;
  waves: string;
  swells: string;
  buoy: string;
  runup: string;
  reach: string;
  status: { tone: '' | 'low' | 'high'; text: string };
  /** A tide station is near: the sea readouts (tide, waves, runup) apply here. */
  coastal: boolean;
  level: number;
  wave: Swell; // the primary swell now (live or simulated), for the sandbox sliders
  shelter: number;
  sim: Sim;
  simulated: boolean;
  datums: { mhhw: number; msl: number };
  weather: string;
  sunText: string;
  wx: Weather; // weather now (live or simulated), for the sandbox sliders
  quality: { mode: QualityMode; level: string; fps: number };
  exag: number;
  /** exaggeration set from the land (true) or by hand */
  exagAuto: boolean;
  waveExag: number;
  waveSpeed: number;
  layers: Layers;
  hasImagery: boolean;
  probe: null | { left: number; top: number; elev: string; state: string; spans: string; surf?: string };
};

export type EngineData = {
  info: RegionInfo;
  elev: Float32Array;
  /** 1 where the water map calls a cell land (world.ts), changed in place with elev. */
  land?: Uint8Array;
  tides: TideWindow;
  waves: WavesPayload | { error: string };
  imagery: HTMLImageElement | HTMLCanvasElement | null;
  /** Explore mode: a streamed 3×3 tile window (see world.ts). */
  explore?: { waveFactor: number };
  /** WebGPU bakes available: solve refraction on a 2× finer grid. */
  fineWaves?: boolean;
};

export type Tier = 'high' | 'medium';
export function pickTier(): Tier {
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  return small || (navigator.maxTouchPoints > 0 && window.innerWidth < 1100) ? 'medium' : 'high';
}

type Slots = Array<Swell | null>;

const formats = (timeZone: string) => ({
  clock: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  hm: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }),
  dayHm: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' }),
});

/** A tide window with no tide: the sea at mean level (0 m) throughout. */
export function stillWater(start: number, end: number, why = 'No tide station nearby'): TideWindow {
  const step = 3600, curve = [];
  for (let t = Math.floor(start / step) * step; t <= end + step; t += step) curve.push({ t, h: 0 });
  return { station: '', datum: 'MLLW', units: 'm', method: why, start, end, turns: [], curve };
}

/** A time span for people: 25 min, 5 h, 4 d 15 h. */
function spanText(h: number) {
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 24) return `${Math.round(h)} h`;
  const d = Math.floor(h / 24), r = Math.round(h - d * 24);
  return r ? `${d} d ${r} h` : `${d} d`;
}

export class Engine {
  readonly scene: Scene;
  private chart: TideChart;
  /** The tide chart opened from the panel (attachTideChart), drawn beside the timeline. */
  private tideChart: TideChart | null = null;
  /** The tide line on the timeline (off: the timeline is time and sky). */
  private timelineTide = false;
  private tides: TideWindow;
  private waves: WavesPayload | null;
  private info: RegionInfo;
  private elev: Float32Array;
  private land: Uint8Array | null;
  /** land away from mapped water (flood.ts erodeLand), re-derived with the heights */
  private landCore: Uint8Array | null = null;
  /** Whether the open sea is in the window, by the water map (true without
   *  one). Without it (the delta, a lake) no ocean swell, no runup. */
  private openSea = true;
  /** Per swell slot, 0..1: how much of it the way in from the open ocean lets through (exposure.ts); 1 without a source. */
  private expo = [1, 1, 1];
  private expoKey = '';
  private expoId = 0;
  private landVer = 0;
  private exposureSrc: { exposure(points: Array<[number, number]>, froms: Array<number | null>): Promise<number[]> } | null = null;
  private seeds: Int32Array;
  private mask: Uint8Array;
  private reachMhhw: Uint8Array; // cells the sea reaches at mean higher high water
  private scratch: FloodScratch = {};
  // Flood fills run in the worker once it has the terrain (terrainVer).
  private terrainVer = 0;
  private workerHasTerrain = false;
  private floodPending = false;
  private floodId = 0;
  private focusPending = false;
  private focusId = 0;
  /** Last wave bake: WebGPU or CPU, and how long it took (all swells). */
  bakeInfo: { gpu: boolean; ms: number } | null = null;
  private cellM: number;
  private cleanups: Array<() => void> = [];
  private raf = 0;
  private prev = 0;
  private lastHud = 0;
  private lastProbe = 0;
  private lastSwells = 0;
  private reduceMotion: boolean;
  private probeAt: { x: number; y: number; cell: number } | null = null;
  private probeText: Snapshot['probe'] = null;
  /** Latest breaking heights along the shore (for tapping the waterline). */
  private shoreFocus: Focus | null = null;
  private forecast: MarineHourLike[] = [];
  private calib = 1;
  private slots: Slots = [null, null, null];
  /** Latest refraction field per slot (kept for the surf-focus overlay). */
  private fields: Array<Float32Array | null> = [null, null, null];
  private focusKey = '';
  private lastFocus = 0;
  private waveGrid: WaveGrid;
  private waveFactor: number;
  private reachTimer = 0;
  private worker: Worker | null = null;
  private bakeId = 0;
  private freshFields = false;
  private bakePending = false;
  private bakedKey = '';
  private lightId = 0;
  private lightTimer = 0;
  private waveClock = 0;
  private phaseAcc = new Float64Array(6);
  private weatherRows: WeatherRow[] = [];
  private lat: number;
  private lon: number;
  private lightPending = false;
  private lightQueued = false;
  private litKey: [number, number, number] = [0, 1, 0];
  private qualityMode: QualityMode = 'auto';
  private qualityLevel = 0;
  get qualityRung() { return this.qualityLevel; }
  /** For the governor's steady-frame test (govern). */
  private jobRan = false;
  private govSeq = 0;
  private govMem = 0;
  private baseTerrainStep = 1;
  private frames = 0;
  private fpsWindowStart = 0;
  private fps = 60;
  private lastFrameMs = 0;
  /** Start sampling once the visible terrain is ready, or after 12 s at most. */
  private governFrom = 0;
  private governor!: Governor;
  /** Per-frame GPU time (timer queries) for the governor and the Performance panel. */
  private gpuTimer: GpuTimer | null = null;
  private gpuChecked = false;
  private lastGpu = 0;
  private gpuFrame = -1;
  private cpuMs = 0;
  /** Off: no timer queries of the engine's own (a bench timing passes with its own queries). */
  gpuTimed = true;
  /** This device's entry for the rung it settles on (device.ts), and since when the level holds. */
  private device = '';
  private levelSince = 0;
  /** When loading settled (0: not yet), and the latest it may take before the governor steps down anyway. */
  private settledAt = 0;
  private loadCap = 0;
  private savedLevel = -1;
  /** Volumetric clouds wanted (the top rung, in auto): the viewer applies it to the cloud deck. */
  volumetric = false;
  onVolumetric: ((on: boolean) => void) | null = null;
  private fmt: ReturnType<typeof formats>;

  t = Date.now() / 1000;
  mode: Mode = 'live';
  speed = 3600;
  waveSpeed = 1;
  shelter: number;
  sim: Sim = { tide: null, surge: 0, rise: 0, waves: null, weather: null };
  level = 0;
  private appliedRise = 0;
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
    this.land = data.land ?? null;
    this.cellM = Math.min(...info.terrain.cell_m);
    this.refreshLand();
    this.tides = tides;
    this.waves = 'error' in data.waves ? null : data.waves;
    const { width, height } = terrain;
    const extent: [number, number] = [terrain.cell_m[0] * (width - 1), terrain.cell_m[1] * (height - 1)];
    this.shelter = this.waves?.shelter ?? region.shelter;
    const tz = region.time_zone;
    this.fmt = formats(tz);

    const tier = pickTier();
    this.lat = (region.bbox[1] + region.bbox[3]) / 2;
    this.lon = (region.bbox[0] + region.bbox[2]) / 2;
    this.qualityLevel = tier === 'high' ? 0 : 2;
    this.waveFactor = data.explore?.waveFactor ?? (tier === 'high' ? (data.fineWaves ? 1 : 2) : data.fineWaves ? 2 : 3);
    this.waveGrid = downsample(elev, width, height, terrain.cell_m, this.waveFactor);
    const scene = new Scene(canvas, {
      elev, width, height, extent,
      waveGrid: [this.waveGrid.width, this.waveGrid.height],
      waterGrid: LADDER[this.qualityLevel].waterGrid,
      terrainStep: tier === 'high' && width * height <= 1_100_000 ? 1 : 2,
    });
    this.baseTerrainStep = scene.quality.terrainStep;
    this.scene = scene;
    scene.setLand(this.land);
    // The first rung: what this device settled on last time, else a guess
    // from its GPU, screen and memory (no visible step down after first view).
    forgetRemovedSettings();
    const signals = readSignals(scene.renderer.getContext() as WebGL2RenderingContext, canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
    this.device = deviceKey(signals);
    this.qualityLevel = rememberedRung(this.device) ?? guessRung(signals, LADDER.length);
    // Phones aim for a steady 30 fps at the best rung that holds it, not 60 at a worse one.
    this.governor = new Governor(LADDER.length, this.qualityLevel, signals.mobile ? 1000 / 30 : 0);
    const q = new URLSearchParams(location.search), forced = q.has('debug') ? q.get('rung') : null;
    if (forced !== null && Number.isInteger(+forced) && +forced >= 0 && +forced < LADDER.length) {
      this.qualityMode = 'fixed'; // ?debug&rung=N: hold rung N (benches, comparisons)
      this.qualityLevel = +forced;
    }
    this.applyQuality(this.qualityLevel);
    scene.mhhw = region.datums.mhhw;
    const [tx, tz_] = Scene.lonLatToWorld(region.bbox, extent, ...region.camera.target);
    Object.assign(scene.camera, {
      target: [tx, 0, tz_],
      yaw: (-region.camera.heading * Math.PI) / 180,
      pitch: (region.camera.pitch * Math.PI) / 180,
      distance: region.camera.distance,
    });
    if (data.imagery) scene.setImagery(data.imagery);
    if (data.explore) {
      scene.setExplore(true);
      scene.setGeo(region.bbox);
    }

    this.seeds = findOceanSeeds(elev, width, height, this.seaBelow, this.guard);
    this.mask = new Uint8Array(width * height * 2);
    // The high-tide reach is a full flood: the worker does it (below) when there is one.
    this.reachMhhw = new Uint8Array(width * height);

    this.chart = new TideChart(chartCanvas, {
      timeZone: tz,
      onScrub: (t) => this.setTime(t),
    });
    this.chart.setData(tides, region.datums);
    this.chart.lat = this.lat;
    this.chart.lon = this.lon;

    this.nav = new MapNav(scene);
    this.cleanups.push(() => this.nav.dispose());
    const onTap = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      this.probe(x, y);
    };
    canvas.addEventListener('tap', onTap);
    this.cleanups.push(() => canvas.removeEventListener('tap', onTap));

    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.startWorker();
    this.level = this.computeLevel();
    this.updateSwells();
    this.recomputeRunup();
    if (this.worker) this.quickMask(); // first paint: everything low is sea until the worker's flood (~0.1 s) lands
    else {
      this.reachMhhw = reachMask(elev, width, height, this.seeds, region.datums.mhhw, this.guard);
      this.updateFlood(true, true);
    }
    this.updateSky();
    this.requestLight();
    const start = () => {
      if (this.disposed) return;
      this.started = true;
      if (this.paused) return; // resume() starts it
      this.prev = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    };
    if (scene.streaming) this.cleanups.push(streamStartup(scene, start));
    else void scene.precompile().then(start);
  }

  private disposed = false;
  private started = false;
  private paused = false;

  /** Stop the frame loop: no drawing, streaming, polling or periodic jobs
   *  (nobody is watching: presence.ts). The last frame stays on screen. */
  pause() {
    if (this.paused || this.disposed) return;
    this.paused = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Pick the frame loop back up where it stopped (no jump in the flight). */
  resume() {
    if (!this.paused || this.disposed) return;
    this.paused = false;
    if (!this.started) return;
    this.prev = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** A cheap stand-in for the first flood: every cell below the level is sea. */
  private quickMask() {
    const m = this.mask, e = this.elev, L = this.level, g = this.guard;
    for (let i = 0; i < e.length; i++) { m[i * 2] = e[i] < L && !(g && g.core[i] === 1 && e[i] < g.below) ? WATER : 0; m[i * 2 + 1] = 0; }
    this.scene.setMask(m);
  }

  /** Whether a tide station is near (else the sea sits still at mean level). */
  get coastal() {
    return this.tides.turns.length > 0;
  }

  // --- explore mode ---
  /** Swap the tide curve (explore mode re-blends stations as you travel). */
  setTides(w: TideWindow, stationName?: string) {
    this.tides = w;
    if (stationName !== undefined) this.info.region.tide_station_name = stationName;
    this.chart.setData(w, this.info.region.datums);
    this.tideChart?.setData(w, this.info.region.datums);
    this.emit(true);
  }

  /** Facts about the place that arrive after first paint (the tide station
   *  lookup): its time zone, tide datums and nearby buoys. */
  setPlace(p: Partial<Pick<RegionInfo['region'], 'time_zone' | 'datums' | 'datum_source' | 'buoys' | 'tide_station' | 'tide_station_name'>>) {
    const region = this.info.region;
    Object.assign(region, p);
    if (p.time_zone) {
      this.fmt = formats(p.time_zone);
      this.chart.setTimeZone(p.time_zone);
      this.tideChart?.setTimeZone(p.time_zone);
    }
    if (p.datums) {
      this.chart.setData(this.tides, region.datums);
      this.tideChart?.setData(this.tides, region.datums);
      this.riseChanged(); // the high-tide line moved: new reach and flood
      this.updateFlood(true);
    }
    this.emit(true);
  }

  /** The latest buoy reading (arrives after first paint, or not at all). */
  setWaves(w: WavesPayload | null) {
    this.waves = w;
    this.setForecast(this.forecast);
    this.updateSky();
  }

  imageryChanged(slots: number) {
    this.scene.imageryChanged(slots);
  }

  /** The elevation array changed in place: re-derive everything built on it. */
  terrainChanged() {
    const { width, height, cell_m } = this.info.terrain;
    this.refreshLand();
    const edit = this.scene.elevChanged();
    // With a worker, it re-derives the wave grid from the heights it's sent
    // (postTerrain); same size, so this.waveGrid's dimensions stay right.
    if (!this.worker) this.waveGrid = downsample(this.elev, width, height, cell_m, this.waveFactor, this.land);
    // Ignore bakes in flight for the old terrain.
    this.bakeId++;
    this.bakePending = false;
    this.bakedKey = '';
    // Invalidate the old result, but let it finish before queuing another
    // expensive lighting job behind the worker's floods and wave bakes.
    this.lightId++;
    if (this.worker) {
      // The worker re-derives seeds, the high-tide reach and the flood.
      this.postTerrain(edit);
      this.updateFlood(true);
    } else {
      this.seeds = findOceanSeeds(this.elev, width, height, this.seaBelow, this.guard);
      this.updateFlood(true);
      // The high-tide reach (for the intertidal band) is a second full flood:
      // do it a frame later so one shift doesn't cost two floods at once.
      clearTimeout(this.reachTimer);
      this.reachTimer = window.setTimeout(() => {
        this.reachMhhw = reachMask(this.elev, width, height, this.seeds, this.mhhw, this.guard);
        this.updateFlood(true);
      }, 60);
    }
    this.requestBake();
    this.requestLight(true);
    this.focusKey = '';
    this.lastFocus = 0;
  }

  /** The tile window moved by (di, dj) tiles east/north: move the camera and the
   *  baked fields with it so nothing on screen jumps. Call terrainChanged() after. */
  shiftWorld(di: number, dj: number, tileM: [number, number], bbox: [number, number, number, number]) {
    const t = this.scene.camera.target;
    t[0] -= di * tileM[0];
    t[2] += dj * tileM[1];
    this.info.region.bbox = bbox;
    this.scene.setGeo(bbox);
    if (Math.abs(di) > 1 || Math.abs(dj) > 1) this.freshFields = true;
    const { width: gw, height: gh } = this.waveGrid;
    const gx = Math.round((di * gw) / 3), gy = Math.round((-dj * gh) / 3);
    // Wave fields: a texture offset until the next bake (no copy, no upload).
    this.scene.shiftWaves(gx / (gw - 1), gy / (gh - 1));
    this.scene.setFocus(null, () => ''); // peak dots are placed in the old window; new ones follow the next bake
    if (!this.worker) this.fields = this.fields.map((f) => (f ? shiftGrid(f, gw, gh, 4, gx, gy, 0) : null));
    // Move the flood mask too, so the sea stays put until the worker re-floods.
    const { width: W, height: H } = this.info.terrain;
    shiftGrid(this.mask, W, H, 2, Math.round((di * W) / 3), Math.round((-dj * H) / 3), 0);
    if (!this.worker) shiftGrid(this.reachMhhw, W, H, 1, Math.round((di * W) / 3), Math.round((-dj * H) / 3), 0);
    this.scene.setMask(this.mask);
    this.scene.shiftLight(di / 3, -dj / 3);
    this.closeProbe();
  }

  // --- controls ---
  /** Move to a moment (pauses the clock there), as dragging the tide chart does. */
  /** The place's time zone (IANA). */
  get timeZone() {
    return this.info.region.time_zone;
  }
  setTime(t: number) {
    this.t = Math.min(this.tides.end, Math.max(this.tides.start, t));
    this.mode = 'paused';
    this.emit(true);
  }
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
    if (layers.focus !== undefined) {
      this.scene.showFocus = layers.focus;
      this.focusKey = '';
      this.lastFocus = 0;
    }
    if (layers.swash !== undefined) {
      this.scene.showSwash = layers.swash;
      this.updateFlood(true);
    }
    this.emit(true);
  }
  /** Vertical exaggeration follows the land (autoExag) until it's set by hand. */
  autoExag = true;
  private exagAt = 0;
  private exagGoal = 2;
  private exagLit = 2;
  /** 0 gentle .. 1 rugged, around the view */
  private relief = 0;
  /** Auto: 2× where the land is low and gentle (a coast reads), easing to true
   *  scale where it's rugged (2× turns granite domes into needles), by the
   *  spread of ground heights within ~7 km of the view, checked twice a second.
   *  Flying keeps the scale it took off to: hills ahead mustn't sink or grow. */
  private autoRelief(nowMs: number, dt: number) {
    const s = this.scene;
    if (nowMs - this.exagAt > 500) {
      this.exagAt = nowMs;
      const [tx, , tz] = s.camera.target, hs: number[] = [];
      for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
        const h = s.groundAt(tx + i * 2300, tz + j * 2300);
        if (h != null) hs.push(Math.max(0, h));
      }
      if (hs.length >= 10) {
        hs.sort((a, b) => a - b);
        const relief = hs[Math.floor(hs.length * 0.95)] - hs[Math.floor(hs.length * 0.05)];
        this.relief = Math.min(1, Math.max(0, (relief - 300) / 900));
        if (!s.flying) this.exagGoal = 2 - this.relief;
      }
    }
    if (s.grounded) this.exagGoal = 1; // a street twice as steep as it is can't be driven
    const ru = s.shared.uRelief as { value: number };
    ru.value += (this.relief - ru.value) * (1 - Math.exp(-Math.min(dt, 0.1) / 1.5));
    // Hills must not grow or shrink under the hand that's moving the view.
    if (!this.autoExag || this.nav.busy(nowMs)) return;
    const d = this.exagGoal - s.exag;
    if (Math.abs(d) < 0.003) { if (s.exag !== this.exagGoal) s.exag = this.exagGoal; }
    else s.exag += d * (1 - Math.exp(-Math.min(dt, 0.1) / 1.5));
    if (Math.abs(s.exag - this.exagLit) > 0.08 || (s.exag === this.exagGoal && s.exag !== this.exagLit)) {
      this.exagLit = s.exag;
      this.requestLight();
      this.emit(true);
    }
  }
  setAutoExag() {
    this.autoExag = true;
    this.exagAt = 0;
    this.emit(true);
  }
  setExag(x: number) {
    this.autoExag = false;
    this.scene.exag = x;
    this.requestLight();
    this.emit(true);
  }
  setWaveExag(x: number) {
    this.scene.waveExag = x;
    this.emit(true);
  }
  setWaveSpeed(x: number) {
    this.waveSpeed = x;
    this.emit(true);
  }
  trueScale() {
    this.autoExag = false;
    this.scene.exag = 1;
    this.scene.waveExag = 1;
    this.requestLight();
    this.emit(true);
  }
  setShelter(x: number) {
    this.shelter = x;
    this.updateSwells();
    this.recomputeRunup();
    this.emit(true);
  }
  /** Sandbox: set the tide, a storm surge, or the waves yourself. */
  setSim(sim: Partial<Sim>) {
    Object.assign(this.sim, sim);
    if (this.sim.rise !== this.appliedRise) this.riseChanged();
    this.level = this.computeLevel();
    this.updateSwells();
    this.recomputeRunup();
    this.updateFlood(true);
    this.emit(true);
  }
  /** Sandbox: change one property of the waves, starting from what is showing now. */
  setSimWave(w: Partial<Swell>) {
    const base = this.sim.waves ?? this.primaryNow();
    this.setSim({ waves: { ...base, ...w } });
  }
  /** Sandbox: override cloud, rain, wind or visibility. */
  setSimWeather(w: Partial<Weather>) {
    this.setSim({ weather: { ...(this.sim.weather ?? {}), ...w } });
  }
  /** Open the tide chart on a canvas (null closes it): the full curve, scales and highs and lows. */
  attachTideChart(canvas: HTMLCanvasElement | null) {
    this.tideChart?.dispose();
    this.tideChart = null;
    if (!canvas) return;
    const c = new TideChart(canvas, { timeZone: this.info.region.time_zone, onScrub: (t) => this.setTime(t) });
    c.setData(this.tides, this.info.region.datums);
    c.lat = this.lat;
    c.lon = this.lon;
    this.tideChart = c;
  }
  /** What the timeline draws besides time: the tide curve, day and night, the forecast sky. */
  setTimeline(o: { tide?: boolean; sun?: boolean; weather?: boolean }) {
    if (o.tide !== undefined) this.timelineTide = o.tide;
    if (o.sun !== undefined) this.chart.sun = o.sun;
    if (o.weather !== undefined) this.chart.weather = o.weather;
  }
  setWeather(rows: WeatherRow[]) {
    this.weatherRows = rows;
    this.chart.setSky(rows);
    this.emit(true);
  }
  resetSim() {
    this.sim = { tide: null, surge: 0, rise: 0, waves: null, weather: null };
    this.setSim({});
  }
  /** Open-Meteo hourly partitions for the region; calibrated to the buoy when it is live. */
  setForecast(hours: MarineHourLike[]) {
    this.forecast = hours;
    this.calib = 1;
    if (this.waves && Date.now() / 1000 - this.waves.observed < 6 * 3600) {
      const hs = combinedHs(swellsAt(hours, this.waves.observed));
      if (hs > 0.1) this.calib = Math.min(1.6, Math.max(0.6, this.waves.hs / hs));
    }
    this.updateSwells();
    this.recomputeRunup();
    this.emit(true);
  }
  closeProbe() {
    this.probeAt = null;
    this.probeText = null;
    this.emit(true);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.lightTimer);
    this.worker?.terminate();
    this.gpuTimer?.dispose();
    for (const c of this.cleanups) c();
    this.chart.dispose();
    this.tideChart?.dispose();
    this.scene.dispose();
  }

  // --- internals ---
  private get slope() {
    return this.waves?.beach_slope ?? this.info.region.beach_slope;
  }

  private computeLevel() {
    const tide = this.sim.tide ?? (tideAt(this.tides.curve, this.t) ?? 0) + this.sim.surge;
    return tide + this.sim.rise;
  }

  /** Mean higher high water, raised with the sea (the intertidal band moves up with it). */
  private get mhhw() {
    return this.info.region.datums.mhhw + this.sim.rise;
  }
  /** Edge cells below this are open sea (flood seeds); raised with the sea so
   *  water that only reaches the window from outside it still floods in. */
  private get seaBelow() {
    return -0.5 + this.sim.rise;
  }

  /** Mapped land the sea can't enter (sunken land behind levees): see flood.ts. */
  private get guard(): FloodGuard {
    return this.land && this.landCore && { land: this.land, core: this.landCore, below: guardBelow(this.sim.rise, this.info.region.datums.mhhw) };
  }
  /** Where the ocean swell's ways in are looked up (exposure.ts SwellExposure), set by the viewer. */
  setExposureSource(src: typeof this.exposureSrc) {
    this.exposureSrc = src;
    this.expoKey = '';
    this.refreshExposure();
  }

  /** The four points on mapped sea nearest the middle of the window (where the camera is), lon/lat. */
  private seaPoints(): Array<[number, number]> {
    const map = this.land;
    if (!map) return [];
    const { width, height } = this.info.terrain;
    const [w, s, e, n] = this.info.region.bbox;
    const pts: Array<[number, number]> = [];
    const L = 24, d: number[] = [];
    for (let j = 0; j < L; j++) for (let i = 0; i < L; i++) {
      const x = Math.floor(((i + 0.5) / L) * width), y = Math.floor(((j + 0.5) / L) * height);
      if (map[y * width + x] !== MAP_OCEAN) continue;
      pts.push([w + ((x + 0.5) / width) * (e - w), n - ((y + 0.5) / height) * (n - s)]);
      d.push((i + 0.5 - L / 2) ** 2 + (j + 0.5 - L / 2) ** 2);
    }
    return pts.map((p, k) => [p, d[k]] as const).sort((a, b) => a[1] - b[1]).slice(0, 4).map(([p]) => p);
  }

  /** Look up the swell's ways in again when the window or the swell directions changed. */
  private refreshExposure() {
    const src = this.exposureSrc;
    if (!src || !this.openSea) return;
    const froms = this.slots.map((s) => (s ? Math.round(s.from / 5) * 5 : null));
    const key = this.landVer + '|' + froms.join(',');
    if (key === this.expoKey) return;
    this.expoKey = key;
    const id = ++this.expoId;
    const points = this.seaPoints();
    void src.exposure(points, froms).then((x) => {
      if (id !== this.expoId || this.disposed) return;
      const changed = x.some((v, i) => Math.abs(v - this.expo[i]) > 0.02);
      this.expo = x;
      if (changed) { this.updateSwells(); this.recomputeRunup(); this.emit(true); }
    }).catch(() => {});
  }

  /** Swell slot i's share that reaches here: none inland, the open-ocean way in's share in a bay; what-if waves show anywhere. */
  private reach(i: number) {
    if (this.sim.waves) return 1;
    return this.openSea ? this.expo[i] ?? 1 : 0;
  }

  /** The land map as landCore was last derived from (heights change far more often than it does). */
  private landSeen: Uint8Array | null = null;
  private landCounts = { land: 0, ocean: 0 };
  private refreshLand() {
    const { width, height } = this.info.terrain;
    const map = this.land;
    const r = Math.ceil(SHORE_BUFFER_M / this.cellM);
    // The rows that changed since last time (all on the first).
    let y0 = 0, y1 = height;
    const seen = this.landSeen;
    if (map && seen && seen.length === map.length) {
      const band = changedRows(seen, map, width, height);
      if (!band) { if (this.scene) this.refreshExposure(); return; } // land as it was: nothing to redo
      [y0, y1] = band;
    }
    this.landVer++;
    // Counts: take the changed rows' old counts off, the new ones on.
    const c = y0 === 0 && y1 === height ? { land: 0, ocean: 0 } : this.landCounts;
    if (map) {
      if (c !== this.landCounts) for (let i = 0; i < map.length; i++) { if (map[i] === 1) c.land++; else if (map[i] === MAP_OCEAN) c.ocean++; }
      else for (let i = y0 * width; i < y1 * width; i++) {
        const o = seen![i], v = map[i];
        if (o === 1) c.land--; else if (o === MAP_OCEAN) c.ocean--;
        if (v === 1) c.land++; else if (v === MAP_OCEAN) c.ocean++;
      }
    }
    this.landCounts = c;
    if (map) (this.landSeen ??= new Uint8Array(map.length)).set(map);
    const { land, ocean } = c;
    const partial = !!this.landCore && !(y0 === 0 && y1 === height);
    this.landCore = map && land ? erodeLand(map, width, height, r, partial ? this.landCore! : undefined, partial ? Math.max(0, y0 - r) : 0, partial ? Math.min(height, y1 + r) : height) : null;
    // Mapped, and less than 0.2% of it the sea: inland. (A sliver of bay at the edge isn't open sea either.)
    const open = !map || land === 0 || ocean > map.length * 0.002;
    if (open !== this.openSea) {
      this.openSea = open;
      if (this.scene) { this.updateSwells(); this.recomputeRunup(); this.emit(true); }
    }
    if (this.scene) this.refreshExposure();
  }

  /** The sea level moved: new flood seeds and high-tide reach, then re-flood. */
  private riseChanged() {
    this.appliedRise = this.sim.rise;
    // Ignore a mask still in flight for the previous coastline.
    this.floodId++;
    this.scene.mhhw = this.mhhw;
    this.scene.rise = this.sim.rise;
    const { width, height } = this.info.terrain;
    if (this.worker && this.workerHasTerrain) this.worker.postMessage({ type: 'rise', seaBelow: this.seaBelow, mhhw: this.mhhw, guardBelow: guardBelow(this.sim.rise, this.info.region.datums.mhhw) });
    else {
      this.seeds = findOceanSeeds(this.elev, width, height, this.seaBelow, this.guard);
      this.reachMhhw = reachMask(this.elev, width, height, this.seeds, this.mhhw, this.guard);
    }
    this.focusKey = '';
  }

  /** Live offshore partitions in fixed slots: swell, secondary swell, wind sea. */
  private liveSlots(): Slots {
    const fc = swellsAt(this.forecast, this.t).map((s) => (s ? { ...s, h: s.h * this.calib } : null));
    const b = this.buoyParts();
    if (fc.some(Boolean)) return b ? blendBuoy(fc, b.swell ?? null, b.wind_sea ?? null, b.observed, this.t) : fc;
    if (b) return [b.swell ?? null, null, b.wind_sea ?? null];
    if (this.waves) return [{ h: this.waves.hs, period: this.waves.period ?? 12, from: this.waves.direction ?? 270 }, null, null];
    return [{ h: 1.5, period: 12, from: 270 }, null, null];
  }

  /** The buoy reading when it is fresh and has swell and wind sea apart. */
  private buoyParts() {
    const b = this.waves;
    return b && (b.swell || b.wind_sea) && Date.now() / 1000 - b.observed < 6 * 3600 ? b : null;
  }
  /** Wind measured near the spot, while fresh. */
  private windObs() {
    const o = this.waves?.wind_obs;
    return o && Date.now() / 1000 - o.observed < 3 * 3600 ? o : null;
  }

  private primaryNow(): Swell {
    const s = this.slots.find(Boolean) ?? this.liveSlots().find(Boolean);
    return { ...(s ?? { h: 1.5, period: 12, from: 270 }) };
  }

  private updateSwells() {
    const slots: Slots = this.sim.waves ? [this.sim.waves, null, null] : this.liveSlots();
    this.slots = slots;
    // The refraction bake already shadows coves and bays, so the 3D waves only
    // take a mild loss for directional spread; a stronger region "shelter"
    // (a stand-in from before refraction) would count the same shadow twice.
    const h3d = Math.max(this.shelter, 0.85);
    this.scene.swells = slots.map((s, i) => { const h = s ? s.h * h3d * this.reach(i) : 0; return s && h > 0.01 ? { h, period: s.period, dir: travelVector(s.from) } : null; });
    const wind = slots[2];
    this.scene.chop = wind ? Math.min(0.35, wind.h * 0.25) : 0.05;
    this.requestBake();
    this.refreshExposure();
  }

  private bakeKey() {
    // GPU bakes are ~4× faster, so re-bake on half the change.
    const q = this.bakeInfo?.gpu ? 0.5 : 1;
    return [Math.round(this.level / (BAKE_LEVEL * q)), ...this.slots.map((s) =>
      s ? `${Math.round(s.period / (BAKE_PERIOD * q))}:${Math.round(s.from / (BAKE_DIR * q))}` : '-')].join('|');
  }

  private startWorker() {
    try {
      this.worker = new Worker(new URL('./waveWorker.ts', import.meta.url), { type: 'module' });
      if (location.search.includes('cpubake')) this.worker.postMessage({ type: 'cpuOnly' });
      if (location.search.includes('flatrunup')) this.worker.postMessage({ type: 'flatRunup' });
      this.worker.postMessage({ type: 'grid', grid: this.waveGrid });
      this.postTerrain();
      this.worker.onmessage = (e: MessageEvent) => {
        const m = e.data;
        if (m.kind === 'focus') {
          this.focusPending = false;
          if (m.id !== this.focusId) return;
          if (!m.focus) { this.focusKey = ''; return; } // fields not ready yet: ask again
          this.shoreFocus = m.focus;
          this.scene.setFocus(m.focus, (h) => surfRange(h / 0.3048));
          if (this.scene.showSwash) this.updateFlood(true); // runup now varies along the shore
          return;
        }
        if (m.kind === 'flood') {
          this.scratch = {}; // the worker floods from now on: free the first paint's buffers
          this.floodPending = false;
          if (m.ver !== this.terrainVer || m.id !== this.floodId) return;
          this.mask = m.mask;
          this.scene.setMask(m.mask, m.shore);
          this.floodedLevel = m.level;
          this.floodedRunup = m.runup;
          return;
        }
        if (m.kind === 'waves') {
          this.bakeInfo = { gpu: !!m.gpu, ms: Math.round(m.ms) };
          if (m.id !== this.bakeId) return;
          this.gotFields(m.fields);
          this.bakePending = false;
          this.requestBake();
        } else if (m.kind === 'light') {
          if (m.id === this.lightId) this.scene.setLight(m.map as LightMap);
          this.finishLight();
        }
      };
      this.worker.onerror = (err) => {
        console.warn('[waves] worker failed', err.message);
        this.worker = null;
        this.workerHasTerrain = false;
        this.fields = [null, null, null];
        this.floodPending = false;
        this.lightPending = this.lightQueued = false;
        this.terrainChanged();
        this.bakePending = false;
        this.bakedKey = '';
        this.requestBake();
      };
    } catch {
      this.worker = null;
    }
  }

  private requestBake() {
    // Not while too high up for waves, nor while the window is still loading
    // (each tile would trigger another bake and another cross-fade).
    if (this.bakePending || this.scene.waveFade <= 0 || !this.scene.tilesComplete) return;
    const key = this.bakeKey();
    if (key === this.bakedKey) return;
    this.bakedKey = key;
    this.bakePending = true;
    const id = ++this.bakeId;
    const level = this.level;
    const swells = this.slots.map((s) => (s ? { period: s.period, from: s.from } : null));
    if (this.worker) this.worker.postMessage({ type: 'bake', id, level, swells });
    else
      setTimeout(() => {
        this.gotFields(swells.map((s) => (s ? bakeWaveField(this.waveGrid, level, s.period, s.from) : null)));
        this.bakePending = false;
        this.requestBake();
      }, 0);
  }

  private gotFields(fields: Array<Float32Array | null>) {
    // After a jump the old fields belong to another place: no cross-fade.
    this.scene.setWaveFields(fields, this.freshFields);
    this.freshFields = false;
    // The textures take the arrays (and free them once uploaded). Without a
    // worker the fields are kept for the surf search here; with one, only
    // that there are some (the worker searches its own copy).
    fields.forEach((f, i) => f && (this.fields[i] = this.worker ? HAVE_FIELD : f));
    this.focusKey = '';
  }

  /** Recompute where waves focus along the shore when the waves or tide change. */
  private updateFocus(nowMs: number) {
    // Needed for the peaks and for the local runup (swash layer).
    if (!this.scene.showFocus && !this.scene.showSwash) return;
    if (this.scene.waveFade <= 0) return;
    if (this.focusPending || nowMs - this.lastFocus < (this.worker ? 500 : 1500)) return;
    const sw = this.scene.swells;
    const key = [Math.round(this.level * 5), ...sw.map((s) => (s ? Math.round(Math.log(s.h) * 10) : '-'))].join('|');
    if (key === this.focusKey || !this.fields.some(Boolean)) return;
    this.focusKey = key;
    this.lastFocus = nowMs;
    const swells = sw.map((s) => (s ? { h: s.h, period: s.period } : null));
    if (this.worker) {
      // The worker searches its copy of the fields and keeps the local runup.
      this.focusPending = true;
      this.worker.postMessage({ type: 'focus', id: ++this.focusId, level: this.level, swells });
      return;
    }
    const focus = surfFocus(this.waveGrid, this.level, this.fields, swells);
    this.shoreFocus = focus;
    this.scene.setFocus(focus, (h) => surfRange(h / 0.3048));
  }

  private finishLight() {
    this.lightPending = false;
    const force = this.lightQueued;
    this.lightQueued = false;
    if (!this.disposed) this.requestLight(force);
  }

  /** Re-bake shadows for the current key light (sun or moon). Keeps at most one bake in flight. */
  private requestLight(force = true) {
    if (this.lightPending) { this.lightQueued ||= force; return; }
    const k = this.scene.sky.key;
    const d = k[0] * this.litKey[0] + k[1] * this.litKey[1] + k[2] * this.litKey[2];
    if (!force && d > Math.cos((1.5 * Math.PI) / 180)) return;
    this.litKey = [...k];
    this.lightPending = true;
    const id = ++this.lightId;
    const { width, height, cell_m } = this.info.terrain;
    const sun: [number, number, number] = [...k];
    const args = { elev: this.elev, width, height, cell: cell_m, exag: this.scene.exag, sun };
    if (this.worker) this.worker.postMessage({ type: 'light', id, ...args, elev: this.workerHasTerrain ? undefined : this.elev });
    else
      this.lightTimer = window.setTimeout(() => {
        if (id === this.lightId) this.scene.setLight(bakeLight(args.elev, width, height, cell_m, args.exag, sun));
        this.finishLight();
      }, 0);
  }

  /** Weather where the camera is, from an area forecast (cloudDeck.ts): its cloud and rain replace the spot's. */
  weatherLocal: ((t: number) => { cloud: number; high: number; rainMm: number } | null) | null = null;

  private weatherNow(): Weather {
    const live = blendWind(weatherAt(this.weatherRows, this.t) ?? CLEAR, this.windObs(), this.t);
    const here = this.weatherLocal?.(this.t);
    (this.scene.shared.uCloudHi as { value: number }).value = here ? here.high : 0;
    if (here) { live.cloud = here.cloud; live.rainMm = here.rainMm; }
    return { ...live, ...(this.sim.weather ?? {}) };
  }

  private updateSky() {
    const sun = sunPosition(this.t, this.lat, this.lon);
    const moon = moonPosition(this.t, this.lat, this.lon);
    const w = this.weatherNow();
    this.scene.sky = skyState(sun, moon, moonPhase(this.t), w, this.coastal);
    this.scene.shared.uLit.value = litShare(this.t, this.lon);
    this.scene.moonNorth = toWorld({ alt: this.lat, az: 0 });
    const wind = w.windMs;
    const sea = this.slots[2];
    this.scene.chop = Math.min(0.45, Math.max(sea ? sea.h * 0.25 : 0.05, wind / 30));
  }

  /** Put the scene at a ladder rung. Benches hold one with qualityMode = 'fixed' first. */
  private applyQuality(level: number) {
    if (level !== this.qualityLevel) this.levelSince = performance.now();
    this.qualityLevel = level;
    this.scene.setQuality(ladderQuality(level, this.baseTerrainStep));
    const q = LADDER[level];
    this.scene.thinD = q.thinD;
    this.scene.reflScale = q.rf; // water reflections: a second scene pass
    this.scene.reflEvery = q.rfN;
    this.scene.shadowSize = q.sh; // sun shadows from buildings, bridges, trees: a depth pass
    this.scene.shadowEvery = q.shN;
    this.scene.setPost(q.aa === 2 || (q.aa === 1 && deviceDpr() < 1.75), q.bloom);
    // Fixed rungs (benches) leave volumetric clouds off: their cost follows the day's weather.
    const vol = !!q.vol && this.qualityMode === 'auto';
    if (vol !== this.volumetric) { this.volumetric = vol; this.onVolumetric?.(vol); }
  }

  /** Frame rate for the panel, and the quality governor (governor.ts). */
  private govern(nowMs: number) {
    this.frames++;
    if (!this.fpsWindowStart) this.fpsWindowStart = nowMs;
    const span = nowMs - this.fpsWindowStart;
    if (span >= 1500) {
      this.fps = (this.frames * 1000) / span;
      this.frames = 0;
      this.fpsWindowStart = nowMs;
    }
    const dt = this.lastFrameMs ? nowMs - this.lastFrameMs : 0;
    this.lastFrameMs = nowMs;
    // Steady: the frame just timed only drew (no job ran, nothing landed or was uploaded).
    const mem = this.scene.renderer.info.memory, memN = mem.geometries * 4096 + mem.textures;
    const steady = !this.jobRan && stats.seq === this.govSeq && memN === this.govMem;
    this.govSeq = stats.seq;
    this.govMem = memN;
    if (this.qualityMode !== 'auto' || document.hidden || !dt) return;
    if (this.governor.level !== this.qualityLevel) { this.governor.level = this.qualityLevel; this.governor.reset(nowMs); } // back from a fixed rung
    // What the last frame cost: its GPU time (a few frames late) or CPU time, whichever is more.
    const cost = this.gpuTimer && this.frames - this.gpuFrame < 10 && this.gpuFrame >= 0 ? Math.max(this.lastGpu, this.cpuMs) : undefined;
    if (!this.governFrom) { this.governFrom = nowMs + 12000; this.loadCap = nowMs + LOAD_CAP_MS; }
    // Don’t let a slow background photo hold a complete view at High for
    // 45 s. Only steady samples count, and remembering a rung still waits
    // for the full load (or its cap).
    const terrainReady = this.scene.firstViewReady && this.scene.tilesComplete;
    const loaded = (this.scene.firstViewReady && stats.settled()) || nowMs > this.loadCap;
    if (loaded && !this.settledAt) { this.settledAt = nowMs; this.governor.reset(nowMs); } // judge loaded frames only
    if (nowMs < this.governFrom) {
      if (!loaded && !terrainReady) return;
      this.governFrom = nowMs;
      this.governor.reset(nowMs);
    }
    this.governor.holdDown = !loaded && !terrainReady;
    // The governor normally accepts busy frames after prolonged starvation.
    // While detail streams they must not drive a quality change.
    if (!loaded && !steady) return;
    const level = this.governor.frame(dt, nowMs, steady, cost);
    if (level !== null && level !== this.qualityLevel) {
      this.applyQuality(level);
      this.emit(true);
    }
    // Held for a while after loading, on time (not a busy machine's level): remember it for this device's next visit.
    if (this.settledAt && this.savedLevel !== this.qualityLevel && nowMs - Math.max(this.levelSince, this.settledAt) > 20000 && !this.governor.contended) {
      this.savedLevel = this.qualityLevel;
      rememberRung(this.device, this.qualityLevel);
    }
  }

  /** The frame's GPU timer, while the governor or the Performance panel wants it (null: none). */
  private timer(gl: WebGL2RenderingContext) {
    const want = this.gpuTimed && (this.qualityMode === 'auto' || diag.gpuWanted);
    if (!want) {
      this.gpuTimer?.dispose();
      this.gpuTimer = null;
      this.gpuChecked = false;
      return null;
    }
    if (!this.gpuChecked) {
      this.gpuChecked = true;
      this.gpuTimer = GpuTimer.create(gl);
      diag.gpuMissing = !this.gpuTimer;
    }
    return this.gpuTimer;
  }

  private sunEvent: ReturnType<typeof nextSunEvent> | null = null;
  private sunText(): string {
    // The engine's sun coordinates are fixed. Reuse the event while
    // playing forward, and format in the latest station time zone.
    let e = this.sunEvent;
    if (!e || this.t < e.from || this.t >= (e.at ?? e.from + 600)) {
      this.sunEvent = e = nextSunEvent(this.t, this.lat, this.lon);
    }
    if (e.at === null) return e.up ? 'Sun up all day' : 'Sun down all day';
    return `${e.up ? 'Sunset' : 'Sunrise'} ${this.fmt.hm.format(e.at * 1000)}`;
  }

  private recomputeRunup() {
    const live = this.slots.map((s, i) => s && { ...s, h: s.h * this.reach(i) }).filter((s): s is Swell => !!s && s.h > 0.01);
    this.runup = live.length ? stockdon(combinedHs(live) * this.shelter, peakPeriod(live), this.slope).r2 : 0;
  }

  private workerLandVer = -1;
  /** Start with a full grid. Subsequent edits use the same bounds as the
   * GPU upload. A land-only change needs no new elevation samples. */
  private postTerrain(edit?: Rect | null) {
    if (!this.worker) return;
    const { width, height, cell_m } = this.info.terrain;
    const patch = edit && (edit.x1 - edit.x0) * (edit.y1 - edit.y0) < width * height ? edit : null;
    const elev = patch ? packHeights(this.elev, width, patch) : edit === null ? null : this.elev.slice();
    const newLand = this.workerLandVer !== this.landVer || !this.workerHasTerrain;
    // The flood guard and wave grid read the same land map.
    const map = newLand ? this.land?.slice() ?? null : undefined;
    const core = newLand ? this.landCore?.slice() ?? null : undefined;
    const moved = [elev, map, core].filter(a => a != null).map(a => a.buffer);
    this.worker.postMessage({
      type: 'terrain', ver: ++this.terrainVer, elev, patch, map, core, guardBelow: this.guard?.below ?? 0,
      width, height, mhhw: this.mhhw, seaBelow: this.seaBelow, cell: cell_m, waveFactor: this.waveFactor,
    }, moved);
    this.workerLandVer = this.landVer;
    this.workerHasTerrain = true;
  }

  private updateFlood(force = false, sync = false) {
    const now = performance.now();
    const runup = this.scene.showSwash ? this.runup : 0;
    if (force) this.floodedLevel = NaN; // re-flood as soon as the worker is free
    const moved = !(Math.abs(this.level - this.floodedLevel) <= 0.004) || runup !== this.floodedRunup;
    if (this.worker && this.workerHasTerrain && !sync) {
      // One fill in flight; the next frame asks again if the level moved meanwhile.
      if (this.floodPending || !moved) return;
      this.floodPending = true;
      this.worker.postMessage({ type: 'flood', id: ++this.floodId, ver: this.terrainVer, level: this.level, runup, maxSwash: Math.ceil(MAX_SWASH_M / this.cellM) });
      return;
    }
    if (!force && (!moved || now - this.lastFlood < 45)) return;
    const { width, height } = this.info.terrain;
    flood(this.elev, width, height, this.seeds, this.level, runup, Math.ceil(MAX_SWASH_M / this.cellM), this.mask, this.scratch, null, this.guard);
    // R: 255 sea now, INTERTIDAL dry now but reached by the sea at MHHW, 0 otherwise.
    const m = this.mask;
    markIntertidal(m, this.reachMhhw);
    this.scene.setMask(m);
    this.floodedLevel = this.level;
    this.floodedRunup = runup;
    this.lastFlood = now;
  }

  private probe(x: number, y: number) {
    const hit = this.scene.pick(x, y);
    if (!hit) return this.closeProbe();
    this.probeAt = { x, y, cell: hit.cell };
    this.renderProbe();
    this.emit(true);
  }

  /** Breaking waves at the nearest stretch of waterline within ~250 m of a cell. */
  private surfAt(cell: number): string | undefined {
    const f = this.shoreFocus;
    if (!f || this.scene.waveFade <= 0) return undefined;
    const { width, height } = this.scene;
    const [ex, ez] = this.scene.extent;
    const u = (cell % width) / (width - 1), v = Math.floor(cell / width) / (height - 1);
    let best = -1, bd = 250;
    for (let i = 0; i < f.points.length; i += 3) {
      const d = Math.hypot((f.points[i] - u) * ex, (f.points[i + 1] - v) * ez);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return undefined;
    const h = f.points[best + 2];
    const peak = f.peaks.some((p) => Math.hypot((p.u - f.points[best]) * ex, (p.v - f.points[best + 1]) * ez) < 200);
    const rel = f.median > 0 ? h / f.median : 1;
    const vs = rel > 1.25 ? 'bigger than most of this coast' : rel < 0.75 ? 'smaller than most of this coast' : 'about average for this coast';
    return `Waves breaking here: ${surfRange(h / 0.3048)}, ${vs}${peak ? ' · a surf peak' : ''}.`;
  }

  private renderProbe() {
    if (!this.probeAt) return;
    const { x, y, cell } = this.probeAt;
    const { hm, dayHm } = this.fmt;
    const e = this.elev[cell];
    const water = this.mask[cell * 2] === 255;
    const swash = this.mask[cell * 2 + 1] > 0;
    let state: string;
    if (water) state = `Under ${ft(this.level - e)} of water`;
    else if (swash) state = 'In the wave runup zone';
    else if (e < this.level) state = 'Below the water but cut off from the sea (levees or high ground)';
    else state = `Dry, ${ft(e - this.level)} above the water`;
    const day = this.tides.curve.filter((p) => p.t >= this.t && p.t <= this.t + 24 * 3600);
    // Raised sea: the tide runs on top of it, so it's the ground that's lower.
    const er = e - this.sim.rise;
    const spans = wetSpans(day, er);
    const reach = wetSpans(day, er, this.runup);
    const fmtSpan = ([a, b]: [number, number]) => `${dayHm.format(new Date(a * 1000))}–${hm.format(new Date(b * 1000))}`;
    let text: string;
    const cutOff = !water && !swash && this.mask[cell * 2] !== INTERTIDAL && (e < this.level || er < -0.5);
    if (cutOff) text = 'Stays dry: the sea can\'t reach it.';
    else if (er < -0.5) text = 'Always under water.';
    else if (spans.length) text = `Next 24 h, tide covers it: ${spans.slice(0, 2).map(fmtSpan).join(', ')}.`;
    else if (reach.length && this.runup > 0) text = `Tide stays below it, but waves reach it: ${reach.slice(0, 2).map(fmtSpan).join(', ')}.`;
    else text = 'Stays dry for the next 24 h at these waves.';
    this.probeText = {
      left: Math.min(window.innerWidth - 262, Math.max(12, x + 12)),
      top: Math.min(window.innerHeight - 160, Math.max(12, y - 20)),
      elev: `${ft(e)} · ${e.toFixed(2)} m`,
      state,
      spans: text,
      surf: this.surfAt(cell),
    };
  }

  private fpsShown = 0;
  /** Frame rate for the panel, moving only on changes of 3+ (it jitters). */
  private shownFps() {
    if (Math.abs(this.fps - this.fpsShown) >= 3) this.fpsShown = Math.round(this.fps);
    return this.fpsShown;
  }

  private emit(force = false) {
    const r = (v: number, k: number) => Math.round(v * k) / k;
    const roundSwell = (s: Swell) => s && { ...s, h: r(s.h, 100), period: r(s.period, 10), from: Math.round(s.from) };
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
      : `${diffH > 0 ? 'in ' : ''}${spanText(Math.abs(diffH))}${diffH < 0 ? ' ago' : ''}`;
    const trend = tideTrend(this.tides.turns, t);
    const coastal = this.coastal;
    const live = this.slots.filter((s): s is Swell => !!s);
    const hs = combinedHs(live);
    const rise = this.sim.rise;
    const simulated = this.sim.tide !== null || this.sim.surge !== 0 || rise !== 0 || this.sim.waves !== null || this.sim.weather !== null;
    const mhhw = datums.mhhw + rise;
    const wx = this.weatherNow();
    const sky = wx.rainMm > 2 ? 'Rain' : wx.rainMm > 0.2 ? 'Showers' : wx.cloud > 0.85 ? 'Overcast' : wx.cloud > 0.5 ? 'Mostly cloudy' : wx.cloud > 0.2 ? 'Partly cloudy' : this.scene.sky.night > 0.5 ? 'Clear night' : 'Clear';
    const wo = this.sim.weather?.windMs === undefined ? this.windObs() : null;
    const measured = wo && Math.abs(t - wo.observed) < 2 * 3600 ? ` (measured, ${wo.source.replace(/ \(.*\)$/, '')})` : '';
    const weather = `${sky} · wind ${Math.round(wx.windMs * 1.944)} kt ${compass(wx.windFrom)}${measured}${wx.visKm < 5 ? ` · fog, ${wx.visKm.toFixed(1)} km` : ''}`;
    let buoy: string;
    if (this.sim.waves) buoy = 'Your waves';
    else if (this.buoyParts() && Math.abs(t - this.waves!.observed) < 2 * 3600) {
      const w = this.waves!;
      const age = Math.round((Date.now() / 1000 - w.observed) / 60);
      buoy = `Buoy ${w.buoy}, ${age < 90 ? `${age} min` : `${Math.round(age / 60)} h`} ago`;
    } else if (this.forecast.length)
      buoy = `Forecast${this.calib !== 1 ? `, ×${this.calib.toFixed(2)} to match buoy ${this.waves?.buoy}` : ''}`;
    else if (this.waves) {
      const w = this.waves;
      const age = Math.round((Date.now() / 1000 - w.observed) / 60);
      buoy = `Buoy ${w.buoy}, ${age < 90 ? `${age} min` : `${Math.round(age / 60)} h`} ago`;
    } else buoy = 'No buoy nearby';
    const swells = live.map((s) => `${s.h.toFixed(1)} m ${Math.round(s.period)} s ${compass(s.from)}`).join(' · ');
    let status: Snapshot['status'];
    if (rise > 0) status = { tone: 'high', text: `Sea level raised ${ft(rise)} (${rise.toFixed(1)} m): the coast floods where the sea can reach.` };
    else if (!coastal) status = { tone: '', text: '' };
    else if (rise < 0) status = { tone: 'low', text: `Sea level lowered ${ft(-rise)}. Tide and surge still apply.` };
    else if (this.level < 0) status = { tone: 'low', text: 'Minus tide: reefs and tidepools below the low-water line are exposed.' };
    else if (!this.openSea && !this.sim.waves) status = { tone: '', text: `Inland water: ocean swell doesn't reach here. ${trend?.rising ? 'Tide coming in.' : 'Tide going out.'}` };
    else if (!this.sim.waves && this.slots.some(Boolean) && this.scene.swells.every((s) => !s)) status = { tone: '', text: `Sheltered: land blocks the ocean swell's way in. ${trend?.rising ? 'Tide coming in.' : 'Tide going out.'}` };
    else if (this.level + this.runup > mhhw + 0.6) status = { tone: 'high', text: 'Waves are running well above the usual high-tide line. Watch the cliff bases.' };
    else if (this.level > mhhw) status = { tone: 'high', text: 'Above the average higher high tide.' };
    else status = { tone: '', text: trend?.rising ? 'Tide coming in.' : 'Tide going out.' };
    if (simulated) status = { ...status, text: status.text ? `What-if: ${status.text}` : 'What-if: your own settings.' };

    this.onSnapshot({
      t: Math.round(t / 60) * 60,
      start: this.tides.start,
      end: this.tides.end,
      when: clock.format(new Date(t * 1000)),
      rel,
      mode: this.mode,
      tide: ft(this.level - rise),
      trend: (this.sim.tide !== null ? 'Set by you'
        : !coastal ? 'No tide station nearby'
        : trend
          ? `${trend.rising ? 'Rising' : 'Falling'} · ${trend.next.kind === 'H' ? 'high' : 'low'} ${ft(trend.next.h)} at ${hm.format(new Date(trend.next.t * 1000))}${this.sim.surge ? ` · surge +${ft(this.sim.surge)}` : ''}`
          : '') + (rise ? ` · sea ${rise > 0 ? '+' : ''}${ft(rise)}` : ''),
      waves: `${hs.toFixed(1)} m`,
      swells,
      buoy,
      runup: signedFt(this.runup),
      reach: `Water reaches ${ft(this.level + this.runup)}`,
      status,
      coastal,
      // Rounded to what the panels show, so the view re-renders only on visible changes.
      level: Math.round(this.level * 100) / 100,
      wave: roundSwell(this.primaryNow()),
      shelter: this.shelter,
      sim: { ...this.sim },
      simulated,
      datums: { mhhw: datums.mhhw, msl: datums.msl },
      weather,
      sunText: `${this.sunText()} · ${moonPhaseName(moonPhase(this.t))}`,
      wx: { ...wx, cloud: Math.round(wx.cloud * 100) / 100, rainMm: Math.round(wx.rainMm * 10) / 10, windMs: Math.round(wx.windMs * 10) / 10, windFrom: Math.round(wx.windFrom), visKm: Math.round(wx.visKm * 10) / 10 },
      quality: { mode: this.qualityMode, level: levelName(this.qualityLevel), fps: this.shownFps() },
      exag: Math.round(this.scene.exag * 10) / 10,
      exagAuto: this.autoExag,
      waveExag: this.scene.waveExag,
      waveSpeed: this.waveSpeed,
      layers: { imagery: this.scene.useImagery, swash: this.scene.showSwash, focus: this.scene.showFocus },
      hasImagery: this.scene.hasImagery,
      probe: this.probeText,
    });
  }

  /** Per-frame work before the camera settles (the aircraft, keyboard travel). */
  private hooks: Array<(dt: number) => void> = [];
  /** Run fn every frame, before the camera settles. Returns a remover. */
  addFrameHook(fn: (dt: number) => void) {
    this.hooks.push(fn);
    return () => { this.hooks = this.hooks.filter((h) => h !== fn); };
  }

  /** Periodic jobs, run from the frame loop instead of timers (see jobs.ts). */
  private jobs = new Jobs();
  /** Run fn about every ms milliseconds, from the frame loop. Returns a remover. */
  every(ms: number, run: () => void) {
    return this.jobs.every(ms, run);
  }
  /** Moving around the map by hand (nav.ts). */
  readonly nav: MapNav;

  private frame = (nowMs: number) => {
    const work0 = performance.now(), dtMs = this.prev ? nowMs - this.prev : 0;
    const dt = Math.min(0.1, Math.max(0, (nowMs - this.prev) / 1000));
    this.prev = nowMs;
    const { start, end } = this.tides;
    if (this.mode === 'live') this.t = Date.now() / 1000;
    else if (this.mode === 'playing') {
      this.t += dt * this.speed;
      if (this.t > end) this.t = start;
    }
    this.t = Math.min(end, Math.max(start, this.t));
    this.level = this.computeLevel();
    const scene = this.scene;
    // Forecast partitions drift with the tide clock; refresh them a few times a second.
    if (nowMs - this.lastSwells > (this.mode === 'playing' ? 150 : 1000)) {
      this.lastSwells = nowMs;
      this.updateSwells();
      this.recomputeRunup();
    } else this.requestBake();
    // Wave clock: real seconds (optionally slowed), separate from the tide clock.
    // Phase is integrated, so a changing period never makes crests jump.
    const wdt = this.reduceMotion ? 0 : dt * this.waveSpeed;
    this.waveClock += wdt;
    this.slots.forEach((s, i) => {
      if (!s) return;
      const w = TAU / s.period;
      this.phaseAcc[i * 2] = (this.phaseAcc[i * 2] + w * Math.sqrt(1 - SPREAD_K) * wdt) % TAU;
      this.phaseAcc[i * 2 + 1] = (this.phaseAcc[i * 2 + 1] + w * Math.sqrt(1 + SPREAD_K) * wdt) % TAU;
    });
    scene.phases.set(this.phaseAcc);
    scene.level = this.level;
    scene.runup = this.runup;
    this.updateSky();
    this.autoRelief(nowMs, dt);
    this.requestLight(false);
    this.govern(nowMs);
    this.jobRan = this.jobs.tick(nowMs);
    for (const h of this.hooks) h(dt);
    this.nav.update(dt);
    scene.rig.stepMove(nowMs);
    this.nav.settle(dt, nowMs);
    scene.rig.apply(nowMs);

    this.updateFlood();
    this.updateFocus(nowMs);
    const timer = this.timer(scene.renderer.getContext() as WebGL2RenderingContext);
    if (timer) {
      for (const ms of timer.poll()) { this.lastGpu = ms; this.gpuFrame = this.frames; diag.gpuSample(ms); }
      timer.begin();
    }
    scene.render(this.waveClock);
    timer?.end();
    this.chart.t = this.t;
    this.chart.now = Date.now() / 1000;
    this.chart.runup = scene.showSwash ? this.runup : 0;
    this.chart.tide = this.coastal && this.timelineTide;
    this.chart.draw();
    const tc = this.tideChart;
    if (tc) {
      tc.t = this.t;
      tc.now = this.chart.now;
      tc.runup = this.chart.runup;
      tc.draw();
    }
    if (this.probeAt && nowMs - this.lastProbe > 400) {
      this.lastProbe = nowMs;
      this.renderProbe();
    }
    this.emit();
    this.cpuMs = performance.now() - work0;
    diag.frame(dtMs, this.cpuMs);
    if (!this.paused) this.raf = requestAnimationFrame(this.frame);
  };
}
