// Explore mode: a 3×3 window of fixed grid tiles around the camera, stitched
// into one elevation array and one imagery canvas that the engine renders as
// a single scene. Tiles stream in (centre first), a coarse 3×3 block fills
// the gaps meanwhile, the next ring is prefetched, and crossing into a
// neighbouring tile shifts the window by one tile (see Engine.shiftWorld).

import { LoadQueue } from './loadQueue';
import { stats } from './stats';
import { diag } from '../lib/diagnostics';
import { coastalCandidate } from './terrain/coastal';
import { shiftGrid } from './shift';
import { Workers } from './terrain/workers';
import { terrariumGrid } from './terrarium';
import { budget } from './budget';
import { landGrid, levelLakes, type WaterMask } from './terrain/waterMask';
import { MAP_INLAND, MAP_NONE, MAP_OCEAN } from './flood';

/** Zoom of the water map tiles the window's land grid comes from (~15 m per mask pixel). */
const LAND_Z = 13;

export const TILE = { w: 960, h: 640 }; // cells per tile (SCENE in data/grid.ts)
/** Window tiles in flight. These take seconds each on a cold server; over plain
 *  http (HTTP/1.1: next dev) the browser has 6 connections to the site, and
 *  8 of these held them all, so worker scripts, canopy and close-up imagery
 *  queued behind them (a cold town stayed bare). HTTP/2 multiplexes. */
const WINDOW_INFLIGHT = typeof location !== 'undefined' && location.protocol === 'https:' ? 8 : 4;
const COARSE = { w: 360, h: 240 }; // the 3×3 block at 1/8 resolution
const MAX_TILES = budget.worldTiles;
/** With a height source: how long a window tile waits for all its heights before it takes what's in. */
const SAMPLE_WAIT_MS = 20_000;

/** Heights for the window from somewhere other than the NOAA window tiles: the
 *  quadtree terrain's tiles (see Scene.quadTerrain). Then the window is only
 *  the coast simulation's grid: it fetches no terrain or imagery of its own. */
export interface HeightSource {
  /** Whether a box's full-detail heights are all in (sampling it now gives the final heights). */
  ready(box: [number, number, number, number]): boolean;
  /** The lon/lat boxes (w s e n) the window will sample: fetch and keep them. */
  want(boxes: Array<[number, number, number, number]>): void;
  /** NAVD88 heights at cell centres of a cols × rows grid, row 0 north; NaN
   *  where nothing is in yet. complete: at full detail everywhere. */
  sample(box: [number, number, number, number], cols: number, rows: number): { e: Float32Array; land?: Uint8Array; complete: boolean };
}

export type WorldOpts = { band: number; dLon: number; dLat: number; ci: number; cj: number; navd88: number; res: 1 | 2; imgW: number; latRef: number };
type Key = string;
const key = (i: number, j: number): Key => i + ',' + j;

export class World {
  readonly W: number;
  readonly H: number;
  readonly tw: number;
  readonly th: number;
  readonly iw: number;
  readonly ih: number;
  readonly elev: Float32Array;
  // Share decoded mask pixels between flooding and the fallback DEM.
  private masks = new Map<string, Promise<WaterMask | null>>();
  private waterTile = (z: number, x: number, y: number) => {
    const id = `${z}/${x}/${y}`;
    const cached = this.masks.get(id);
    if (cached) return cached;
    if (!this.landFrom) return Promise.resolve(null);
    const pending = this.landFrom(z, x, y).catch(() => null).then(mask => {
      mask?.image.close();
      if (!mask && this.masks.get(id) === pending) this.masks.delete(id);
      return mask;
    });
    this.masks.set(id, pending);
    if (this.masks.size > 64) this.masks.delete(this.masks.keys().next().value!);
    return pending;
  };

  /** The water map's verdict per cell (MAP_* in flood.ts: 1 land, 2 the sea,
   *  3 a river, lake or slough; 0 not known). Land keeps sunken ground behind
   *  levees from flooding (flood.ts FloodGuard); inland water keeps the swell out. */
  readonly land: Uint8Array;
  readonly canvas: HTMLCanvasElement;
  /** Tile size in metres (x east, z south). */
  readonly tileM: [number, number];
  ci: number;
  cj: number;
  onChange: (what: { elev: boolean; image: boolean }) => void = () => {};
  sources = new Set<string>();
  private ctx: CanvasRenderingContext2D;
  // Bit per painted slot, north-west first. Consumed once per viewer flush.
  private painted = 0;
  takePaintedSlots() {
    const slots = this.painted;
    this.painted = 0;
    return slots;
  }
  private full = new Map<Key, Float32Array>();
  private imgs = new Map<Key, ImageBitmap | null>();
  simulationOnly = false;
  private coarse = new Map<Key, Float32Array>();
  private coarseImg = new Map<Key, ImageBitmap | null>();
  private failed = new Set<string>();
  private src: HeightSource | null = null;
  /** With a height source: each tile's samples (window resolution), and the source version they're from. */
  private sampled = new Map<Key, { e: Float32Array; land?: Uint8Array; complete: boolean }>();
  /** Without a height source: each window tile's land grid from the water map (null: none to be had). */
  private landTiles = new Map<Key, Uint8Array | null>();
  /** Water map tiles (waterMask.ts), set by the viewer; without it there's no land grid. */
  landFrom: ((z: number, x: number, y: number) => Promise<WaterMask | null>) | null = null;
  /** With a height source: when each window tile was first wanted (ms). */
  private wantedSince = new Map<Key, number>();
  private queue: string[] = [];
  private imageQueue: string[] = [];
  private inflight = new Set<string>();
  private disposed = false;
  /** Fetch NOAA heights and USGS imagery straight from those services (elevationJobs.ts), off the main thread. */
  private workers = new Workers(2);

  /** Heights changed: lakes back to their surface first (levelLakes; the
   *  global heights carry some lakes' beds), then tell the viewer. */
  private changed(what: { elev: boolean; image: boolean }) {
    if (what.elev) this.levelWindowLakes();
    this.onChange(what);
  }
  /** Window slots (col + 3 × row) whose heights or land were redrawn since the lakes were last levelled. */
  private lakeDirty = new Uint8Array(9).fill(1);
  private levelWindowLakes() {
    // Levelling is idempotent, so lakes only need it again when a redrawn
    // slot has inland water (a lake reaching into one is levelled whole).
    let wet = false;
    const { tw, th, W } = this;
    for (let s = 0; s < 9 && !wet; s++) {
      if (!this.lakeDirty[s]) continue;
      const col = s % 3, row = (s / 3) | 0;
      for (let y = 0; y < th && !wet; y++) { const o = (row * th + y) * W + col * tw; wet = this.land.subarray(o, o + tw).includes(MAP_INLAND); }
    }
    this.lakeDirty.fill(0);
    // Only lakes well above the sea: sloughs and river mouths are the coast
    // simulation's, beds and all. (The land map's inland water is the lake mask.)
    if (wet) levelLakes(this.elev, this.land, this.W, this.H, 64, 5, MAP_INLAND);
  }

  constructor(readonly opts: WorldOpts) {
    const r = opts.res;
    this.tw = TILE.w / r;
    this.th = TILE.h / r;
    this.W = this.tw * 3;
    this.H = this.th * 3;
    this.elev = new Float32Array(this.W * this.H).fill(-30);
    this.land = new Uint8Array(this.W * this.H);
    const M = 111_132;
    this.tileM = [opts.dLon * M * Math.cos((opts.latRef * Math.PI) / 180), opts.dLat * M];
    this.iw = opts.imgW;
    this.ih = Math.round((opts.imgW * this.tileM[1]) / this.tileM[0]);
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.iw * 3;
    this.canvas.height = this.ih * 3;
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.fillStyle = '#5d6b70';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.ci = opts.ci;
    this.cj = opts.cj;
  }

  /** Metres per composite cell. */
  get cell(): [number, number] {
    return [this.tileM[0] / this.tw, this.tileM[1] / this.th];
  }

  /** Lon/lat box of the current 3×3 window. */
  bbox(): [number, number, number, number] {
    const { dLon, dLat } = this.opts;
    return [(this.ci - 1) * dLon, (this.cj - 1) * dLat, (this.ci + 2) * dLon, (this.cj + 2) * dLat];
  }

  /** Fetch the coarse 3×3 block for the first camera and simulation. */
  async sketch() {
    diag.terrainStart();
    const start = performance.now();
    await this.loadCoarse(this.ci, this.cj);
    if (!this.disposed && this.coarse.has(key(this.ci, this.cj))) diag.terrainSketch(performance.now() - start);
  }

  /** First paint from what is in (the coarse block), then stream the tiles. */
  start(navd88: number, fetchTiles = true) {
    (this.opts as { navd88: number }).navd88 = navd88;
    this.rebuild();
    if (fetchTiles) this.schedule(); // else a height source is coming (setSource)
  }

  /** The datum offset (NAVD88 above MLLW) changed, e.g. the tide station's
   *  own figure arrived after first paint: move every height by the difference. */
  setDatum(navd88: number) {
    const d = navd88 - this.opts.navd88;
    if (!Number.isFinite(d) || Math.abs(d) < 0.01) return;
    (this.opts as { navd88: number }).navd88 = navd88;
    for (let i = 0; i < this.elev.length; i++) this.elev[i] += d;
    this.lakeDirty.fill(1);
    this.changed({ elev: true, image: false });
  }

  /** Take heights from a source (the quadtree's tiles) instead of the
   *  server's window tiles, or (null) go back to them. */
  setSource(src: HeightSource | null) {
    if (src === this.src) return;
    this.src?.want([]);
    this.src = src;
    this.imageQueue = [];
    this.queue = []; // the server's tiles: not wanted while a source is set
    this.sampled.clear();
    this.wantedSince.clear();
    this.rebuild();
    this.changed({ elev: true, image: !src });
    this.schedule();
  }

  /** Coarse terrain resolves the promise; the coarse image paints when it lands. */
  private async loadCoarse(i: number, j: number) {
    const k = key(i, j);
    this.trim(this.coarse);
    this.trim(this.coarseImg);
    if (this.coarse.has(k)) return;
    // Imagery is global (USGS, else EOX: imagery.ts); only NOAA surveys need coastalCandidate.
    if (!this.simulationOnly && !this.coarseImg.has(k) && !this.src) {
      this.coarseImg.set(k, null);
      void this.image(i, j, true).then((img) => {
        if (!img || this.disposed) { img?.close(); return; }
        this.coarseImg.set(k, img);
        let any = false;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++)
            if (!this.imgs.get(key(this.ci + di, this.cj + dj))) { this.place(this.ci + di, this.cj + dj, false, true); any = true; }
        if (any) this.changed({ elev: false, image: true });
      });
    }
    const { dLon, dLat } = this.opts;
    const start = performance.now();
    const elev = await terrariumGrid([(i - 1) * dLon, (j - 1) * dLat, (i + 2) * dLon, (j + 2) * dLat], COARSE.w, COARSE.h, 12);
    stats.note(elev ? 'terrarium-sketch' : 'terrarium-missing', performance.now() - start);
    if (elev && !this.disposed) {
      this.sources.add('AWS Terrain Tiles');
      this.coarse.set(k, elev);
    }
  }

  // Slow surveys never occupy a slot needed by global heights.
  private surveys = new LoadQueue(3, 3);
  private surveyed = new WeakSet<Float32Array>();
  private refiningTiles = new Set<Key>();
  get refining() {
    let count = 0;
    for (const k of this.refiningTiles) {
      const [i, j] = k.split(',').map(Number);
      if (Math.abs(i - this.ci) <= 1 && Math.abs(j - this.cj) <= 1) count++;
    }
    return count;
  }
  private async refine(i: number, j: number, base: Float32Array) {
    const k = key(i, j);
    if (this.surveyed.has(base) || Math.abs(i - this.ci) > 1 || Math.abs(j - this.cj) > 1) return;
    this.surveyed.add(base);
    if (!coastalCandidate(this.box(i, j), base)) {
      diag.survey('skipped');
      stats.note('noaa-skipped');
      return;
    }
    const current = () => !this.disposed && this.full.get(k) === base;
    const start = performance.now();
    this.refiningTiles.add(k);
    try {
      const r = await this.surveys.add(k, 'gis.ngdc.noaa.gov',
        () => current() ? -Math.hypot(i - this.ci, j - this.cj) : null,
        () => this.workers.run({ kind: 'grid', band: this.opts.band, i, j, base }));
      if (!current()) return;
      stats.note(r.elev ? 'noaa-grid' : r.failed ? 'noaa-error' : 'noaa-empty', performance.now() - start);
      if (!r.elev) {
        diag.survey(r.failed ? 'failed' : 'empty');
        return;
      }
      r.sources?.forEach(s => this.sources.add(s));
      this.surveyed.add(r.elev);
      this.full.set(k, r.elev);
      diag.survey('applied');
      if (!this.src && Math.abs(i - this.ci) <= 1 && Math.abs(j - this.cj) <= 1) {
        this.place(i, j, true, false);
        this.changed({ elev: true, image: false });
      }
    } catch {
      if (current()) {
        diag.survey('failed');
        stats.note('noaa-error', performance.now() - start);
      }
    } finally {
      this.refiningTiles.delete(k);
    }
  }

  private async image(i: number, j: number, coarse = false): Promise<ImageBitmap | null> {
    if (this.disposed) return null;
    return (await this.workers.run({ kind: 'gridImage', band: this.opts.band, i, j, coarse }).catch(() => ({ img: undefined }))).img ?? null;
  }

  /** kind t = terrain, i = imagery. */
  private async loadTile(kind: 't' | 'i', i: number, j: number) {
    const k = key(i, j);
    const id = kind + k;
    this.inflight.add(id);
    try {
      if (kind === 't') {
        const start = performance.now();
        const g = await terrariumGrid(this.box(i, j), TILE.w, TILE.h, LAND_Z, this.landFrom ? this.waterTile : undefined);
        if (this.disposed) return;
        if (!g) {
          stats.note('terrarium-missing', performance.now() - start);
          throw new Error('no terrain');
        }
        stats.note('terrarium-grid', performance.now() - start);
        this.sources.add('AWS Terrain Tiles');
        this.full.set(k, g);
        void this.refine(i, j, g);
        this.trim(this.full);
      } else {
        const img = await this.image(i,j);
        if (this.disposed) { img?.close(); return; }
        this.imgs.set(k, img);
        this.trim(this.imgs);
      }
    } catch {
      this.failed.add(id);
    } finally {
      this.inflight.delete(id);
    }
    if (this.disposed) return;
    if (Math.abs(i - this.ci) <= 1 && Math.abs(j - this.cj) <= 1) {
      this.place(i, j, kind === 't', kind === 'i');
      this.changed({ elev: kind === 't', image: kind === 'i' });
    }
  }

  /** Least recently added first; never drop tiles in the current window. */
  private trim<T>(m: Map<Key, T>) {
    if (m.size <= MAX_TILES) return;
    for (const k of m.keys()) {
      const [i, j] = k.split(',').map(Number);
      if (Math.abs(i - this.ci) > 2 || Math.abs(j - this.cj) > 2) {
        const v = m.get(k);
        if (v instanceof ImageBitmap) v.close(); // free the decoded pixels now, not at GC
        m.delete(k);
      }
      if (m.size <= MAX_TILES) break;
    }
  }

  /** Set by the viewer: 0..1 for a tile offset (di east, dj north): how much
   *  it lies the way the camera looks / moves, to fetch those first. */
  bias: ((di: number, dj: number) => number) | null = null;

  /** Download order: the window (nearest first), then the ring around it,
   *  each ring the way the camera looks and moves first. */
  schedule() {
    if (this.src) { this.sampleWindow(); return; }
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) void this.loadLand(this.ci + di, this.cj + dj);
    const want: Array<[number, number, number]> = [];
    for (let dj = -2; dj <= 2; dj++)
      for (let di = -2; di <= 2; di++) want.push([this.ci + di, this.cj + dj, Math.max(Math.abs(di), Math.abs(dj)) * 10 + Math.abs(di) + Math.abs(dj) - (di || dj ? 6 * (this.bias?.(di, dj) ?? 0) : 0)]);
    want.sort((a, b) => a[2] - b[2]);
    const visible = want.filter(([i, j]) => Math.abs(i - this.ci) <= 1 && Math.abs(j - this.cj) <= 1);
    // Prefetched global tiles only need surveys once they enter the window.
    for (const [i, j] of visible) {
      const grid = this.full.get(key(i, j));
      if (grid && !this.surveyed.has(grid)) void this.refine(i, j, grid);
    }
    this.queue = (this.simulationOnly ? visible : want).map(([i, j]) => key(i, j));
    this.imageQueue = this.simulationOnly ? [] : want.map(([i, j]) => key(i, j));
    this.pump();
  }

  private preparingLand = false;

  /** While crossing the margin before a shift, prepare one incoming mask
   *  per tick. The prefetched DEM already fetched the same water tiles.
   *  A cache miss must leave loadLand free to fetch them on entry. */
  async prepareLand(di: number, dj: number) {
    if (this.preparingLand || this.disposed || this.src || this.simulationOnly || !this.landFrom) return;
    const { ci, cj } = this;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      if (Math.abs(di + x) <= 1 && Math.abs(dj + y) <= 1) continue;
      const i = ci + di + x, j = cj + dj + y, k = key(i, j);
      if (!this.full.has(k) || this.landTiles.has(k)) continue;
      const current = () => !this.disposed && !this.src && ci === this.ci && cj === this.cj;
      this.preparingLand = true;
      try {
        const grid = await landGrid(this.box(i, j), this.tw, this.th, LAND_Z,
          (z, tx, ty) => this.masks.get(`${z}/${tx}/${ty}`) ?? Promise.resolve(null), current);
        if (!current()) return;
        if (!grid || this.landTiles.has(k)) continue;
        this.landTiles.set(k, grid);
        this.trim(this.landTiles);
        return;
      } finally {
        this.preparingLand = false;
      }
    }
  }

  /** The water map's land grid for a window tile; re-floods when it lands. */
  private async loadLand(i: number, j: number) {
    const k = key(i, j);
    if (!this.landFrom || this.landTiles.has(k)) return;
    this.landTiles.set(k, null);
    const g = await landGrid(this.box(i, j), this.tw, this.th, LAND_Z, this.waterTile).catch(() => null);
    if (this.disposed) return;
    if (!g) return; // none to be had: heights alone decide here
    this.landTiles.set(k, g);
    this.trim(this.landTiles);
    if (Math.abs(i - this.ci) <= 1 && Math.abs(j - this.cj) <= 1 && !this.src) {
      // Re-sample the sketch when the mask arrives after first paint.
      this.place(i, j, true, false);
      this.changed({ elev: true, image: false });
    }
  }

  private box(i: number, j: number): [number, number, number, number] {
    const { dLon, dLat } = this.opts;
    return [i * dLon, j * dLat, (i + 1) * dLon, (j + 1) * dLat];
  }

  /** With a height source: sample a window tile once its full-detail
   *  heights are all in, not while they trickle in. Every sample re-floods
   *  and re-bakes the simulation, so until then the coarse sketch stands.
   *  A tile that's still short after a while is sampled from what there
   *  is, and again when it completes. */
  private sampleWindow() {
    const src = this.src!;
    const slots: Array<[number, number]> = [];
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) slots.push([this.ci + di, this.cj + dj]);
    slots.sort((a, b) => Math.hypot(a[0] - this.ci, a[1] - this.cj) - Math.hypot(b[0] - this.ci, b[1] - this.cj));
    src.want(slots.map(([i, j]) => this.box(i, j)));
    const now = performance.now();
    let done = 0;
    for (const [i, j] of slots) {
      if (done >= 2) break; // each is tens of ms
      const k = key(i, j), had = this.sampled.get(k);
      if (had?.complete) continue;
      if (!this.wantedSince.has(k)) this.wantedSince.set(k, now);
      const ready = src.ready(this.box(i, j));
      if (!ready && (had || now - this.wantedSince.get(k)! < SAMPLE_WAIT_MS)) continue;
      const r = src.sample(this.box(i, j), this.tw, this.th);
      this.sampled.set(k, r);
      this.trim(this.sampled);
      this.place(i, j, true, false);
      done++;
    }
    if (done) this.changed({ elev: true, image: false });
  }

  private pump() {
    // Keep imagery requests from occupying the last height slot.
    for (const kind of ['t', 'i'] as const) {
      const queue = kind === 't' ? this.queue : this.imageQueue;
      const limit = kind === 't' ? WINDOW_INFLIGHT : 2;
      let active = [...this.inflight].filter(id => id.startsWith(kind)).length;
      while (active < limit && queue.length && !this.disposed) {
        const k = queue.shift()!;
        if (this.inflight.has(kind + k) || this.failed.has(kind + k) || (kind === 't' ? this.full : this.imgs).has(k)) continue;
        const [i, j] = k.split(',').map(Number);
        active++;
        void this.loadTile(kind, i, j).then(() => this.pump());
      }
    }
  }

  /** Move the window by whole tiles; returns false if nothing moved. The
   *  composite slides in place; only the newly exposed tiles are drawn. */
  shift(di: number, dj: number) {
    if (!di && !dj) return false;
    const [oi, oj] = [this.ci, this.cj];
    this.ci += di;
    this.cj += dj;
    shiftGrid(this.elev, this.W, this.H, 1, di * this.tw, -dj * this.th, -30);
    shiftGrid(this.land, this.W, this.H, 1, di * this.tw, -dj * this.th, 0);
    this.painted = 0x1ff; // every slot moved
    this.ctx.drawImage(this.canvas, -di * this.iw, dj * this.ih);
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) {
        const i = this.ci + x, j = this.cj + y;
        if (Math.abs(i - oi) > 1 || Math.abs(j - oj) > 1) {
          const [col, row] = this.slot(i, j);
          this.ctx.fillRect(col * this.iw, row * this.ih, this.iw, this.ih);
          this.place(i, j, true, true);
        }
      }
    // Prepared masks have no later loadLand callback to level incoming lakes.
    if (!this.src) this.levelWindowLakes();
    void this.loadCoarse(this.ci, this.cj).then(() => {
      // Fill any gaps in the new window from the fresh coarse block.
      let any = false;
      for (let dj2 = -1; dj2 <= 1; dj2++)
        for (let di2 = -1; di2 <= 1; di2++)
          if (!(this.src ? this.sampled : this.full).has(key(this.ci + di2, this.cj + dj2))) { this.place(this.ci + di2, this.cj + dj2, true, true); any = true; }
      if (any) this.changed({ elev: true, image: true });
    });
    this.schedule();
    return true;
  }

  /** Redraw the whole window from what is cached. */
  rebuild() {
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) this.place(this.ci + di, this.cj + dj, true, true);
  }

  /** Window slot of tile (i, j): column from the west, row from the north. */
  private slot(i: number, j: number): [number, number] {
    return [i - (this.ci - 1), this.cj + 1 - j];
  }

  private place(i: number, j: number, elev: boolean, image: boolean) {
    const [col, row] = this.slot(i, j);
    if (col < 0 || col > 2 || row < 0 || row > 2) return;
    const k = key(i, j);
    if (elev) {
      this.lakeDirty[col + 3 * row] = 1;
      const full = this.full.get(k);
      const off = this.opts.navd88;
      const { tw, th, W } = this;
      const r = this.opts.res;
      const smp = this.src ? this.sampled.get(k) : undefined;
      const lt = this.src ? smp?.land : this.landTiles.get(k);
      for (let y = 0; y < th; y++) {
        const o = (row * th + y) * W + col * tw;
        if (lt) this.land.set(lt.subarray(y * tw, y * tw + tw), o); else this.land.fill(0, o, o + tw);
      }
      if (smp) {
        this.placeCoarse(i, j, col, row); // under cells nothing has reached yet
        for (let y = 0; y < th; y++) {
          const o = (row * th + y) * W + col * tw;
          for (let x = 0; x < tw; x++) { const h = smp.e[y * tw + x]; if (h === h) this.elev[o + x] = h + off; }
        }
      } else if (this.src) this.placeCoarse(i, j, col, row);
      else if (full) {
        for (let y = 0; y < th; y++) {
          const o = (row * th + y) * W + col * tw;
          if (r === 1) for (let x = 0; x < tw; x++) this.elev[o + x] = full[y * TILE.w + x] + off;
          else
            for (let x = 0; x < tw; x++) {
              const s = 2 * y * TILE.w + 2 * x;
              this.elev[o + x] = (full[s] + full[s + 1] + full[s + TILE.w] + full[s + TILE.w + 1]) / 4 + off;
            }
        }
      } else this.placeCoarse(i, j, col, row);
    }
    if (image) {
      const img = this.imgs.get(k);
      const x = col * this.iw, y = row * this.ih;
      if (img) {
        this.ctx.drawImage(img, x, y, this.iw, this.ih);
        this.painted |= 1 << (row * 3 + col);
      }
      else {
        const c = this.coarseFor(i, j, this.coarseImg);
        if (c) {
          const [bi, bj, bm] = c;
          const sx = ((i - (bi - 1)) * bm.width) / 3, sy = ((bj + 1 - j) * bm.height) / 3;
          this.ctx.drawImage(bm, sx, sy, bm.width / 3, bm.height / 3, x, y, this.iw, this.ih);
          this.painted |= 1 << (row * 3 + col);
        }
      }
    }
  }

  private coarseFor<T>(i: number, j: number, m: Map<Key, T | null>): [number, number, T] | null {
    for (const [k, v] of m) {
      if (!v) continue;
      const [bi, bj] = k.split(',').map(Number);
      if (Math.abs(i - bi) <= 1 && Math.abs(j - bj) <= 1) return [bi, bj, v];
    }
    return null;
  }

  /** Bilinear upsample of the coarse block into a slot that has no full tile yet. */
  private placeCoarse(i: number, j: number, col: number, row: number) {
    const c = this.coarseFor(i, j, this.coarse);
    if (!c) return;
    const [bi, bj, g] = c;
    const { tw, th, W } = this;
    const ox = (i - (bi - 1)) * (COARSE.w / 3), oy = (bj + 1 - j) * (COARSE.h / 3);
    const sx = COARSE.w / 3 / tw, sy = COARSE.h / 3 / th;
    const off = this.opts.navd88;
    // Columns are the same on every row: work them out once.
    const xs = new Int32Array(tw), txs = new Float32Array(tw);
    for (let x = 0; x < tw; x++) {
      const fx = Math.min(COARSE.w - 1.001, Math.max(0, ox + (x + 0.5) * sx - 0.5));
      xs[x] = Math.floor(fx);
      txs[x] = fx - xs[x];
    }
    const elev = this.elev, cw = COARSE.w;
    for (let y = 0; y < th; y++) {
      const fy = Math.min(COARSE.h - 1.001, Math.max(0, oy + (y + 0.5) * sy - 0.5));
      const y0 = Math.floor(fy), ty = fy - y0, uy = 1 - ty;
      const r0 = y0 * cw, r1 = r0 + cw;
      const o = (row * th + y) * W + col * tw;
      for (let x = 0; x < tw; x++) {
        const x0 = xs[x], tx = txs[x], ux = 1 - tx;
        const h = (g[r0 + x0] * ux + g[r0 + x0 + 1] * tx) * uy + (g[r1 + x0] * ux + g[r1 + x0 + 1] * tx) * ty;
        // Upsampling smears cliffs out to sea. Keep the temporary bed
        // submerged so the surface follows the tide. Without a mask use
        // shapeOcean's low-return fallback in the source datum.
        const code = this.land[o + x];
        const sea = code === MAP_OCEAN || (code === MAP_NONE && h <= 0.5);
        elev[o + x] = (sea && h >= 0 ? -15 : h) + off;
      }
    }
  }

  /** Per window slot (row-major from the north-west): 1 once the tile's
   *  full terrain is in. Until then the scene shows the
   *  horizon rings there instead of a placeholder. */
  tileReady(): number[] {
    const out: number[] = [];
    for (let row = 0; row < 3; row++)
      for (let col = 0; col < 3; col++) {
        const k = key(this.ci - 1 + col, this.cj + 1 - row);
        out.push(this.src ? (this.sampled.get(k)?.complete ? 1 : 0) : this.full.has(k) ? 1 : 0);
      }
    return out;
  }

  /** How many of the 9 window tiles have full-resolution terrain. */
  loadedCount() {
    let n = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const k = key(this.ci + di, this.cj + dj);
      if (this.src ? this.sampled.get(k)?.complete : this.full.has(k)) n++;
    }
    return n;
  }

  dispose() {
    this.src?.want([]);
    this.disposed = true;
    this.imageQueue = [];
    this.queue = [];
    this.workers.dispose();
    for (const m of [this.imgs,this.coarseImg]) { for (const img of m.values()) img?.close(); m.clear(); }
  }
}
