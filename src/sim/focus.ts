// Where waves focus along the shore: the breaking height each stretch of
// waterline sees, from the refraction bake (Kr), shoaling and depth-limited
// breaking, and the peaks that stand out from their surroundings (likely
// surf breaks). Runs on the coarse wave grid in a few ms.

import { GAMMA, shoaling, type WaveGrid } from './waves';
import type { RunupField } from './flood';

export type FocusSwell = { h: number; period: number } | null;
export type Peak = { u: number; v: number; h: number; prominence: number };
export type Focus = {
  /** Shoreline samples: u, v (0-1 across the region), breaking height (m). */
  points: Float32Array;
  peaks: Peak[];
  /** Median breaking height along the shore, m. */
  median: number;
};

const RADIUS_M = 180; // how far seaward of the waterline the break can sit
const PEAK_SPACING_M = 450;
const LOCAL_M = 1500;
const EDGE_M = 600;
const OUTER_D = 3;

/** Running max over a (2r+1)-wide window, rows then columns. */
export function maxFilter(src: Float32Array, w: number, h: number, rx: number, ry: number) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let i = Math.max(0, x - rx); i <= Math.min(w - 1, x + rx); i++) m = Math.max(m, src[y * w + i]);
      tmp[y * w + x] = m;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let j = Math.max(0, y - ry); j <= Math.min(h - 1, y + ry); j++) m = Math.max(m, tmp[j * w + x]);
      out[y * w + x] = m;
    }
  return out;
}

export function surfFocus(grid: WaveGrid, level: number, fields: Array<Float32Array | null>, swells: FocusSwell[]): Focus {
  const { elev, width: w, height: h, cell } = grid;
  const n = w * h;
  const h0max = Math.max(0, ...swells.map((s) => s?.h ?? 0));
  const dMax = Math.min(20, 2.5 * (h0max / GAMMA) + 2);
  // Local wave height in the nearshore band, all partitions combined.
  const b = new Float32Array(n);
  const breaking = new Uint8Array(n);
  const ks = new Map<string, number>();
  for (let k = 0; k < n; k++) {
    const d = level - elev[k];
    if (d <= 0.05 || d > dMax) continue;
    let e2 = 0;
    swells.forEach((s, i) => {
      const f = fields[i];
      if (!s || !f || s.h <= 0) return;
      const key = s.period.toFixed(1) + ':' + d.toFixed(1);
      let K = ks.get(key);
      if (K === undefined) ks.set(key, (K = shoaling(s.period, Math.max(d, 0.3))));
      const H = s.h * K * f[k * 4 + 1];
      e2 += H * H;
    });
    const raw = Math.sqrt(e2);
    if (raw >= GAMMA * d) breaking[k] = 1;
    b[k] = Math.min(raw, GAMMA * d);
  }
  const m = maxFilter(b, w, h, Math.ceil(RADIUS_M / cell[0]), Math.ceil(RADIUS_M / cell[1]));
  // Waterline cells: water with a dry 4-neighbour.
  const pts: number[] = [];
  const wet = (x: number, y: number) => level - elev[y * w + x] > 0.05;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      if (!wet(x, y)) continue;
      if (wet(x - 1, y) && wet(x + 1, y) && wet(x, y - 1) && wet(x, y + 1)) continue;
      const s = m[y * w + x];
      if (s > 0) pts.push(x / (w - 1), y / (h - 1), s);
    }
  // Offshore break lines: where waves first break over a reef or outer bar
  // (deeper than OUTER_D, breaking, with unbroken water just seaward).
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      if (!breaking[k] || level - elev[k] < OUTER_D) continue;
      const nb = [k - 1, k + 1, k - w, k + w];
      if (nb.some((j) => !breaking[j] && level - elev[j] > level - elev[k])) pts.push(x / (w - 1), y / (h - 1), b[k]);
    }
  const points = new Float32Array(pts);
  const count = points.length / 3;
  const all = Array.from({ length: count }, (_, i) => points[i * 3 + 2]).sort((a, c) => a - c);
  const median = count ? all[Math.floor(count / 2)] : 0;
  // Peaks: biggest first, spaced apart, and standing out from the shore around.
  const ex = cell[0] * (w - 1), ey = cell[1] * (h - 1);
  const order = Array.from({ length: count }, (_, i) => i).sort((a, c) => points[c * 3 + 2] - points[a * 3 + 2]);
  const peaks: Peak[] = [];
  const dist = (i: number, u: number, v: number) => Math.hypot((points[i * 3] - u) * ex, (points[i * 3 + 1] - v) * ey);
  for (const i of order.slice(0, 400)) {
    if (peaks.length >= 6) break;
    const u = points[i * 3], v = points[i * 3 + 1], s = points[i * 3 + 2];
    if (s < 0.35) break;
    // Refraction is least trustworthy where waves enter at the region edge.
    if (Math.min(u * ex, (1 - u) * ex, v * ey, (1 - v) * ey) < EDGE_M) continue;
    if (peaks.some((p) => Math.hypot((p.u - u) * ex, (p.v - v) * ey) < PEAK_SPACING_M)) continue;
    let sum = 0, k = 0;
    for (let j = 0; j < count; j++) if (dist(j, u, v) < LOCAL_M) { sum += points[j * 3 + 2]; k++; }
    const local = k ? sum / k : s;
    const prominence = s / Math.max(local, 0.05);
    if (prominence < 1.2) continue;
    peaks.push({ u, v, h: s, prominence });
  }
  return { points, peaks, median };
}

/** Runup multiplier per wave-grid cell from the shoreline breaking heights:
 *  sqrt(H / median), since runup grows roughly with the square root of wave
 *  height (Stockdon). Spread ~150 m around each shore sample; 1 elsewhere. */
export function runupField(focus: Focus, grid: WaveGrid): RunupField | null {
  if (!(focus.median > 0.05)) return null;
  const { width: w, height: h, cell } = grid;
  const raw = new Float32Array(w * h);
  const p = focus.points;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.round(p[i] * (w - 1)), y = Math.round(p[i + 1] * (h - 1));
    const f = Math.sqrt(Math.max(p[i + 2], 0.01) / focus.median);
    raw[y * w + x] = Math.max(raw[y * w + x], f);
  }
  const fac = maxFilter(raw, w, h, Math.ceil(150 / cell[0]), Math.ceil(150 / cell[1]));
  for (let i = 0; i < fac.length; i++) if (fac[i] === 0) fac[i] = 1;
  return { fac, width: w, height: h };
}
