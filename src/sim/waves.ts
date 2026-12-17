// Wave physics for the 3D view: linear dispersion, shoaling, and a baked
// refraction field. The bake solves the eikonal equation |grad phi| = k(x, z)
// with fast marching, seeded as a plane wave on the edges the swell enters
// through, so crests bend over the bathymetry and wrap around points into
// coves. A second pass carries ray-tube spreading along the solved
// directions to get the refraction coefficient Kr (focusing over reefs and
// points, shadow behind them). The shader does shoaling and breaking live.

import { MAP_INLAND } from './flood';

export const G = 9.81;
export const GAMMA = 0.78; // depth-limited breaking: H > 0.78 d

/** Wavenumber (rad/m) for a period in a depth, Fenton & McKee (1990) explicit form, ~1% accurate. */
export function wavenumber(period: number, depth: number): number {
  const w = (2 * Math.PI) / period;
  const k0 = (w * w) / G;
  const d = Math.max(depth, 0.01);
  const k0d = k0 * d;
  return k0d / Math.pow(Math.tanh(Math.pow(k0d, 0.75)), 2 / 3) / d;
}

/** Group velocity (m/s). */
export function groupVelocity(period: number, depth: number): number {
  const w = (2 * Math.PI) / period;
  const k = wavenumber(period, depth);
  const kd = Math.min(k * Math.max(depth, 0.01), 20);
  const n = 0.5 * (1 + (2 * kd) / Math.sinh(2 * kd));
  return (n * w) / k;
}

/** Shoaling coefficient relative to deep water: Ks = sqrt(cg0 / cg). */
export function shoaling(period: number, depth: number): number {
  const cg0 = (G * period) / (4 * Math.PI);
  return Math.sqrt(cg0 / groupVelocity(period, depth));
}

/** Wave height after shoaling, refraction and depth-limited breaking. */
export function localHeight(h0: number, period: number, depth: number, kr = 1) {
  const h = h0 * shoaling(period, depth) * kr;
  const cap = GAMMA * Math.max(depth, 0);
  return { h: Math.min(h, cap), breaking: h > cap };
}

/** Unit vector (x east, z south) a swell travels along, from its meteorological "coming from" bearing. */
export function travelVector(fromDeg: number): [number, number] {
  const b = ((fromDeg + 180) * Math.PI) / 180;
  return [Math.sin(b), -Math.cos(b)];
}

export type WaveGrid = { elev: Float32Array; width: number; height: number; cell: [number, number] };

/** Height the bake gives rivers, lakes and sloughs (map: MAP_INLAND): the swell can't travel up them. */
export const INLAND_BANK_M = 50;

/** Average-pool the terrain to a coarser grid for baking; cells that are
 *  mostly inland water by the water map (map, world.ts codes) are walled off. */
export function downsample(elev: Float32Array, width: number, height: number, cell: [number, number], factor: number, map?: Uint8Array | null): WaveGrid {
  const w = Math.ceil(width / factor);
  const h = Math.ceil(height / factor);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      let inland = 0;
      for (let j = 0; j < factor; j++)
        for (let i = 0; i < factor; i++) {
          const sx = x * factor + i;
          const sy = y * factor + j;
          if (sx < width && sy < height) {
            s += elev[sy * width + sx];
            n++;
            if (map && map[sy * width + sx] === MAP_INLAND) inland++;
          }
        }
      out[y * w + x] = inland * 2 > n ? INLAND_BANK_M : s / n;
    }
  // Keep the same world extent: the coarse grid spans (w - 1) cells.
  const ex = cell[0] * (width - 1);
  const ey = cell[1] * (height - 1);
  return { elev: out, width: w, height: h, cell: [ex / (w - 1), ey / (h - 1)] };
}

const MIN_DEPTH = 0.3;
const RELAX_M = 500; // waves still reach the waterline; k stays finite

class Heap {
  private keys: Float64Array;
  private ids: Int32Array;
  size = 0;
  constructor(cap: number) {
    this.keys = new Float64Array(cap);
    this.ids = new Int32Array(cap);
  }
  push(id: number, key: number) {
    if (this.size === this.keys.length) {
      const k = new Float64Array(this.size * 2);
      const i = new Int32Array(this.size * 2);
      k.set(this.keys);
      i.set(this.ids);
      this.keys = k;
      this.ids = i;
    }
    let n = this.size++;
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.keys[n] = this.keys[p];
      this.ids[n] = this.ids[p];
      n = p;
    }
    this.keys[n] = key;
    this.ids[n] = id;
  }
  pop(): number {
    const top = this.ids[0];
    const key = this.keys[--this.size];
    const id = this.ids[this.size];
    let n = 0;
    for (;;) {
      let c = 2 * n + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.keys[c + 1] < this.keys[c]) c++;
      if (this.keys[c] >= key) break;
      this.keys[n] = this.keys[c];
      this.ids[n] = this.ids[c];
      n = c;
    }
    this.keys[n] = key;
    this.ids[n] = id;
    return top;
  }
}

function blur(src: Float32Array, valid: Uint8Array, w: number, h: number, passes: number): Float32Array {
  let a: Float32Array = src;
  let b: Float32Array = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const c = y * w + x;
        if (!valid[c]) {
          b[c] = a[c];
          continue;
        }
        let s = 0;
        let n = 0;
        for (let j = -1; j <= 1; j++)
          for (let i = -1; i <= 1; i++) {
            const xx = x + i;
            const yy = y + j;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            const q = yy * w + xx;
            if (!valid[q]) continue;
            s += a[q];
            n++;
          }
        b[c] = s / n;
      }
    [a, b] = [b, a];
  }
  return a;
}

/**
 * Bake one swell partition at one tide level. Returns RGBA float texels:
 * phase (rad, unwrapped), Kr, travel direction x, travel direction z.
 * Cells the swell can't reach get Kr = 0.
 */
export function bakeWaveField(grid: WaveGrid, level: number, period: number, fromDeg: number): Float32Array {
  const { elev, width: w, height: h, cell } = grid;
  const [hx, hz] = cell;
  const n = w * h;
  const slow = new Float32Array(n); // k, or 0 on land
  for (let c = 0; c < n; c++) {
    const d = level - elev[c];
    slow[c] = d > 0.05 ? wavenumber(period, Math.max(d, MIN_DEPTH)) : 0;
  }
  const [dx, dz] = travelVector(fromDeg);

  // Seeds: water cells on the edges the swell travels in through (> 1 m deep).
  const phi = new Float64Array(n).fill(Infinity);
  const state = new Uint8Array(n); // 0 far, 1 trial, 2 accepted
  const heap = new Heap(4096);
  const seeds: number[] = [];
  const edge = (x: number, y: number, inward: [number, number]) => {
    const c = y * w + x;
    if (slow[c] > 0 && level - elev[c] > 1 && dx * inward[0] + dz * inward[1] > 0.08) seeds.push(c);
  };
  for (let x = 0; x < w; x++) {
    edge(x, 0, [0, 1]);
    edge(x, h - 1, [0, -1]);
  }
  for (let y = 0; y < h; y++) {
    edge(0, y, [1, 0]);
    edge(w - 1, y, [-1, 0]);
  }
  if (seeds.length === 0) {
    // Swell from behind the land: start from the deepest water instead.
    let deepest = -Infinity;
    for (let c = 0; c < n; c++) deepest = Math.max(deepest, level - elev[c]);
    for (let c = 0; c < n; c++) if (slow[c] > 0 && level - elev[c] > deepest * 0.85) seeds.push(c);
  }
  let kSeed = 0;
  for (const c of seeds) kSeed += slow[c];
  kSeed /= Math.max(1, seeds.length);
  for (const c of seeds) {
    const x = (c % w) * hx;
    const z = Math.floor(c / w) * hz;
    phi[c] = kSeed * (x * dx + z * dz);
  }
  // Shift so phase starts near zero (keeps float32 precise in the texture).
  let minPhi = Infinity;
  for (const c of seeds) minPhi = Math.min(minPhi, phi[c]);
  for (const c of seeds) {
    phi[c] -= minPhi;
    state[c] = 1;
    heap.push(c, phi[c]);
  }

  const order = new Int32Array(n);
  let accepted = 0;
  const solve = (c: number) => {
    const x = c % w;
    const y = (c - x) / w;
    const a = Math.min(x > 0 && state[c - 1] === 2 ? phi[c - 1] : Infinity, x < w - 1 && state[c + 1] === 2 ? phi[c + 1] : Infinity);
    const b = Math.min(y > 0 && state[c - w] === 2 ? phi[c - w] : Infinity, y < h - 1 && state[c + w] === 2 ? phi[c + w] : Infinity);
    const s = slow[c];
    if (!isFinite(a)) return b + s * hz;
    if (!isFinite(b)) return a + s * hx;
    // (T - a)^2 / hx^2 + (T - b)^2 / hz^2 = s^2
    const ix = 1 / (hx * hx);
    const iz = 1 / (hz * hz);
    const A = ix + iz;
    const B = -2 * (a * ix + b * iz);
    const C = a * a * ix + b * b * iz - s * s;
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const t = (-B + Math.sqrt(disc)) / (2 * A);
      if (t >= Math.max(a, b)) return t;
    }
    return Math.min(a + s * hx, b + s * hz);
  };
  while (heap.size) {
    const c = heap.pop();
    if (state[c] === 2) continue;
    state[c] = 2;
    order[accepted++] = c;
    const x = c % w;
    const y = (c - x) / w;
    const nbrs = [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1];
    for (const q of nbrs) {
      if (q < 0 || state[q] === 2 || slow[q] === 0) continue;
      const t = solve(q);
      if (t < phi[q]) {
        phi[q] = t;
        state[q] = 1;
        heap.push(q, t);
      }
    }
  }

  // Travel directions from the phase gradient, smoothed.
  const reached = new Uint8Array(n);
  for (let i = 0; i < accepted; i++) reached[order[i]] = 1;
  let ux: Float32Array = new Float32Array(n);
  let uz: Float32Array = new Float32Array(n);
  const grad = (c: number, step: number, ok: boolean, okBack: boolean, hh: number) => {
    if (ok && okBack) return (phi[c + step] - phi[c - step]) / (2 * hh);
    if (ok) return (phi[c + step] - phi[c]) / hh;
    if (okBack) return (phi[c] - phi[c - step]) / hh;
    return 0;
  };
  for (let c = 0; c < n; c++) {
    if (!reached[c]) continue;
    const x = c % w;
    const y = (c - x) / w;
    let gx = grad(c, 1, x < w - 1 && reached[c + 1] === 1, x > 0 && reached[c - 1] === 1, hx);
    let gz = grad(c, w, y < h - 1 && reached[c + w] === 1, y > 0 && reached[c - w] === 1, hz);
    const m = Math.hypot(gx, gz);
    if (m < 1e-9) {
      gx = dx;
      gz = dz;
    } else {
      gx /= m;
      gz /= m;
    }
    ux[c] = gx;
    uz[c] = gz;
  }
  ux = blur(ux, reached, w, h, 2);
  uz = blur(uz, reached, w, h, 2);
  for (let c = 0; c < n; c++) {
    const m = Math.hypot(ux[c], uz[c]) || 1;
    ux[c] /= m;
    uz[c] /= m;
  }

  // Ray-tube spreading: d(ln b)/ds = div(u). Carry ln b downstream in arrival order.
  const div = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    if (!reached[c]) continue;
    const x = c % w;
    const y = (c - x) / w;
    const ddx = x > 0 && x < w - 1 && reached[c - 1] && reached[c + 1] ? (ux[c + 1] - ux[c - 1]) / (2 * hx) : 0;
    const ddz = y > 0 && y < h - 1 && reached[c - w] && reached[c + w] ? (uz[c + w] - uz[c - w]) / (2 * hz) : 0;
    div[c] = Math.max(-0.01, Math.min(0.01, ddx + ddz));
  }
  const divS = blur(div, reached, w, h, 3);
  const lnB = new Float32Array(n);
  const isSeed = new Uint8Array(n);
  for (const c of seeds) isSeed[c] = 1;
  for (let i = 0; i < accepted; i++) {
    const c = order[i];
    if (isSeed[c]) continue;
    const x = c % w;
    const y = (c - x) / w;
    let sw = 0;
    let s = 0;
    const take = (q: number, ox: number, oz: number, len: number) => {
      if (!reached[q] || phi[q] >= phi[c]) return;
      const along = (ox * ux[c] + oz * uz[c]) / len; // cos of angle between step and ray
      if (along <= 0) return;
      const wgt = along * along;
      const ds = len * along;
      // Relax toward zero over RELAX_M: energy spreads sideways along crests
      // (diffraction), so focusing and shadows stay local instead of compounding.
      s += wgt * (lnB[q] + 0.5 * (divS[q] + divS[c]) * ds) * Math.exp(-ds / RELAX_M);
      sw += wgt;
    };
    if (x > 0) take(c - 1, hx, 0, hx);
    if (x < w - 1) take(c + 1, -hx, 0, hx);
    if (y > 0) take(c - w, 0, hz, hz);
    if (y < h - 1) take(c + w, 0, -hz, hz);
    lnB[c] = sw > 0 ? s / sw : 0;
  }
  let kr: Float32Array = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    if (!reached[c]) continue;
    // Crests that had to turn far from the offshore direction (wrapping into a
    // harbour or behind a point) arrive weaker: spread over a wider arc.
    const turn = ux[c] * dx + uz[c] * dz;
    const wrap = Math.pow(0.5 + 0.5 * Math.max(-1, Math.min(1, turn)), 1.5);
    kr[c] = Math.min(2.2, Math.max(0.04, Math.exp(-0.5 * lnB[c]) * wrap));
  }
  kr = blur(kr, reached, w, h, 2);

  // Pack. Unreached cells borrow a neighbour's phase so bilinear sampling stays smooth.
  const out = new Float32Array(n * 4);
  // Reuse the marching order as a breadth-first queue. Visit just the
  // expanding shoreline instead of scanning all dry cells twelve times.
  // Mark a whole band before copying so a cell cannot propagate twice
  // in one pass. Preserve the original left, right, up, down tie order.
  const band = reached;
  const ph = new Float32Array(n);
  for (let i = 0; i < accepted; i++) ph[order[i]] = phi[order[i]];
  let head = 0, tail = accepted;
  const enqueue = (c: number, step: number) => {
    if (band[c]) return;
    band[c] = step;
    order[tail++] = c;
  };
  for (let step = 2; step <= 13 && head < tail && tail < n; step++) {
    const end = tail;
    for (; head < end; head++) {
      const c = order[head], x = c % w;
      if (x > 0) enqueue(c - 1, step);
      if (x < w - 1) enqueue(c + 1, step);
      if (c >= w) enqueue(c - w, step);
      if (c + w < n) enqueue(c + w, step);
    }
    for (let i = end; i < tail; i++) {
      const c = order[i], x = c % w;
      const q = x > 0 && band[c - 1] === step - 1 ? c - 1
        : x < w - 1 && band[c + 1] === step - 1 ? c + 1
        : c >= w && band[c - w] === step - 1 ? c - w : c + w;
      ph[c] = ph[q];
      ux[c] = ux[q];
      uz[c] = uz[q];
    }
  }
  for (let c = 0; c < n; c++) {
    out[c * 4] = ph[c];
    out[c * 4 + 1] = kr[c];
    out[c * 4 + 2] = ux[c] || dx;
    out[c * 4 + 3] = uz[c] || dz;
  }
  return out;
}

// --- swell partitions over time ---

export type Swell = { h: number; period: number; from: number };

type PartitionLike = { h: number | null; p: number | null; d: number | null };
export type MarineHourLike = { t: number; swell: PartitionLike; swell2: PartitionLike; wind: PartitionLike; sea: PartitionLike };

const valid = (p: PartitionLike): p is { h: number; p: number; d: number } =>
  p.h !== null && p.p !== null && p.d !== null && p.h > 0.05 && p.p > 1;

/** Swell slots [swell, secondary swell, wind sea] at time t, linearly interpolated between hours; null where absent. */
export function swellsAt(hours: MarineHourLike[], t: number): Array<Swell | null> {
  if (!hours.length) return [null, null, null];
  let i = hours.findIndex((h) => h.t > t);
  if (i === -1) i = hours.length - 1;
  const b = hours[i];
  const a = hours[Math.max(0, i - 1)];
  const f = b.t === a.t ? 0 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
  return (['swell', 'swell2', 'wind'] as const).map((key) => {
    const pa = a[key];
    const pb = b[key];
    const minP = key === 'wind' ? 2.5 : 4;
    const ok = (p: PartitionLike): p is { h: number; p: number; d: number } => valid(p) && p.p >= minP;
    if (!ok(pa) && !ok(pb)) return null;
    const A = ok(pa) ? pa : (pb as { h: number; p: number; d: number });
    const B = ok(pb) ? pb : A;
    const dd = ((((B.d - A.d) % 360) + 540) % 360) - 180;
    return { h: A.h + (B.h - A.h) * f, period: A.p + (B.p - A.p) * f, from: (A.d + dd * f + 360) % 360 };
  });
}

const BUOY_HOLD_S = 3 * 3600;

/** A live buoy's swell and wind sea folded into the forecast slots: the buoy
 *  itself at the time it measured, easing back to the forecast hours away.
 *  The buoy's swell is all swell together, so the secondary slot gives way
 *  while the buoy holds. */
export function blendBuoy(fc: Array<Swell | null>, swell: Swell | null, windSea: Swell | null, observed: number, t: number): Array<Swell | null> {
  const w = Math.exp(-Math.abs(t - observed) / BUOY_HOLD_S);
  const mix = (a: Swell | null, b: Swell | null): Swell | null => {
    if (!b) return a;
    if (!a) return w > 0.2 ? b : null;
    const dd = ((((b.from - a.from) % 360) + 540) % 360) - 180;
    return { h: a.h + (b.h - a.h) * w, period: a.period + (b.period - a.period) * w, from: (a.from + dd * w + 360) % 360 };
  };
  const s2 = fc[1] && swell ? { ...fc[1], h: fc[1].h * (1 - w) } : fc[1];
  return [mix(fc[0], swell), s2 && s2.h > 0.05 ? s2 : null, mix(fc[2], windSea)];
}

/** Significant height of combined partitions (energies add). */
export function combinedHs(swells: Array<Swell | null>): number {
  return Math.sqrt(swells.reduce((s, w) => s + (w ? w.h * w.h : 0), 0));
}

/** Energy-weighted period, for runup. */
export function peakPeriod(all: Array<Swell | null>): number {
  const swells = all.filter((s): s is Swell => !!s);
  if (!swells.length) return 10;
  return swells.reduce((best, w) => (w.h * w.h * w.period > best.h * best.h * best.period ? w : best)).period;
}
