// The weather grid (src/data/weatherGrid.ts) at one moment: each point's low,
// mid and high cloud cover and rain, linear between forecast hours, as a
// tiny texture for the cloud deck and as numbers for the light and the rain
// where the camera is. Pure maths, no GPU (the deck uploads the frame).
//
// With radar (src/data/radar.ts) the field is FIELD_N² samples over the same
// box instead of the grid's 5²: rain (channel 3) is the radar's where it
// reaches and the forecast's elsewhere, and the low and mid cover close up
// over the echoes and open between them, so storm cells stand apart. Radar is
// "now" only: it fades out as the timeline moves away from its time.

import type { WeatherGrid } from '../data/weatherGrid';
import type { RadarFrame } from '../data/radar';

export type LocalWeather = { low: number; mid: number; high: number; rainMm: number };

/** The grid at time t into out (n*n*4 floats: low, mid, high in 0..1, rain in mm/h). */
export function frameAt(g: WeatherGrid, t: number, out: Float32Array, storms?: Float32Array) {
  const T = g.times;
  if (!T.length) { storms?.fill(0); return out.fill(0); }
  let i = T.findIndex((x) => x > t);
  if (i === -1) i = T.length - 1;
  const a = g.data[Math.max(0, i - 1)], b = g.data[i];
  const ta = T[Math.max(0, i - 1)], tb = T[i];
  const f = tb === ta ? 0 : Math.min(1, Math.max(0, (t - ta) / (tb - ta)));
  for (let k = 0; k < out.length; k++) {
    const v = a[k] + (b[k] - a[k]) * f;
    out[k] = k % 4 === 3 ? v / 10 : v / 100;
  }
  if (storms) {
    const start = g.storms[Math.max(0, i - 1)], end = g.storms[i];
    for (let k = 0; k < storms.length; k++) storms[k] = (start[k] + (end[k] - start[k]) * f) / 255;
  }
  return out;
}

/** Bilinear sample of a frame at a place (clamped to the grid's edge). */
export function sampleFrame(g: WeatherGrid, frame: Float32Array, lat: number, lon: number): LocalWeather {
  const n = g.n;
  const fx = Math.min(n - 1, Math.max(0, (lon - g.lon0) / g.step)), fy = Math.min(n - 1, Math.max(0, (lat - g.lat0) / g.step));
  const x0 = Math.min(n - 2, Math.floor(fx)), y0 = Math.min(n - 2, Math.floor(fy));
  const tx = fx - x0, ty = fy - y0;
  const at = (x: number, y: number, c: number) => frame[(y * n + x) * 4 + c];
  const s = (c: number) =>
    (at(x0, y0, c) * (1 - tx) + at(x0 + 1, y0, c) * tx) * (1 - ty) + (at(x0, y0 + 1, c) * (1 - tx) + at(x0 + 1, y0 + 1, c) * tx) * ty;
  return { low: s(0), mid: s(1), high: s(2), rainMm: s(3) };
}

/** Samples per side of the field when radar is on (~0.9 km over the grid's ~110 km). */
export const FIELD_N = 128;
/** Radar counts fully within RADAR_FADE_S[0] of its time, not at all past RADAR_FADE_S[1]. */
export const RADAR_FADE_S: [number, number] = [15 * 60, 90 * 60];

/** How much the radar counts at time t (0..1). */
export function radarWeight(t: number, radarTime: number) {
  const d = Math.abs(t - radarTime), [a, b] = RADAR_FADE_S;
  if (d <= a) return 1;
  if (d >= b) return 0;
  const x = (d - a) / (b - a);
  return 1 - x * x * (3 - 2 * x);
}

const sstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** A separable box blur (radius r) of an m*m field, into out. */
function blur(src: Float32Array, m: number, r: number, tmp: Float32Array, out: Float32Array) {
  for (let pass = 0; pass < 2; pass++) {
    const a = pass ? tmp : src, b = pass ? out : tmp;
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < m; i++) {
        let s = 0, n = 0;
        for (let d = -r; d <= r; d++) {
          const q = i + d;
          if (q < 0 || q >= m) continue;
          s += pass ? a[q * m + j] : a[j * m + q];
          n++;
        }
        b[pass ? i * m + j : j * m + i] = s / n;
      }
    }
  }
  return out;
}

/** Scratch for composeField (reused frame to frame). */
export type FieldScratch = { spread: Float32Array; tmp: Float32Array; m: number; of: RadarFrame | null };
export const fieldScratch = (m = FIELD_N): FieldScratch => ({ spread: new Float32Array(m * m), tmp: new Float32Array(m * m), m, of: null });

/**
 * The grid frame (frameAt) resampled to m*m points over the grid's box, with
 * radar laid in by weight w (radarWeight) where it reaches. Same units as
 * frameAt: cover 0..1, rain mm/h. The radar frame must cover the grid's box
 * at m*m (RadarFeed asks for exactly that); otherwise it's ignored.
 */
export function composeField(g: WeatherGrid, gridFrame: Float32Array, radar: RadarFrame | null, w: number,
  s: FieldScratch, out: Float32Array) {
  const m = s.m, e = g.step * (g.n - 1);
  const fits = !!radar && radar.w === m && radar.h === m && Math.abs(radar.lon0 - g.lon0) < 1e-6 && Math.abs(radar.lat0 - g.lat0) < 1e-6
    && Math.abs(radar.lon1 - (g.lon0 + e)) < 1e-6 && Math.abs(radar.lat1 - (g.lat0 + e)) < 1e-6;
  const use = fits && w > 0;
  // Cloud reaches a little past the rain it drops (anvils, ragged edges): ~4 km,
  // blurred twice (near Gaussian) so ~1 km radar pixels don't show as steps.
  // Once per radar frame (the field recomposes each minute of timeline).
  if (use && s.of !== radar) {
    blur(blur(radar!.rain, m, 3, s.tmp, s.spread), m, 2, s.tmp, s.spread);
    s.of = radar;
  }
  const spread = use ? s.spread : null;
  const n = g.n, f = gridFrame;
  for (let y = 0; y < m; y++) {
    const fy = (y / (m - 1)) * (n - 1), y0 = Math.min(n - 2, Math.floor(fy)), ty = fy - y0;
    for (let x = 0; x < m; x++) {
      const k = y * m + x, o = k * 4;
      // The grid, bilinear (as the GPU filters the 5² texture without radar).
      const fx = (x / (m - 1)) * (n - 1), x0 = Math.min(n - 2, Math.floor(fx)), tx = fx - x0;
      const i00 = (y0 * n + x0) * 4, i10 = i00 + 4, i01 = i00 + n * 4, i11 = i01 + 4;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const at = (c: number) => f[i00 + c] * w00 + f[i10 + c] * w10 + f[i01 + c] * w01 + f[i11 + c] * w11;
      let low = at(0), mid = at(1), rainMm = at(3);
      const high = at(2);
      const a = use ? w * radar!.cover[k] : 0;
      if (a > 0) {
        const rr = radar!.rain[k], near = spread![k];
        const cell = sstep(0.05, 1.2, near), core = sstep(1, 12, near);
        // Where the forecast rains but radar sees nothing, its rain is a smear: open the deck there.
        const open = (1 - cell) * sstep(0.1, 1.5, rainMm) * 0.55;
        const rl = Math.max(low * (1 - open), cell * (0.62 + 0.36 * core));
        const rm = Math.max(mid * (1 - open), cell * 0.5 * core);
        low += (rl - low) * a;
        mid += (rm - mid) * a;
        rainMm += (rr - rainMm) * a;
      }
      out[o] = low; out[o + 1] = mid; out[o + 2] = high; out[o + 3] = rainMm;
    }
  }
  return out;
}

/** Bilinear sample of a composed m*m field over the grid's box (clamped to its edge). */
export function sampleField(g: WeatherGrid, m: number, field: Float32Array, lat: number, lon: number): LocalWeather {
  const span = g.step * (g.n - 1);
  return sampleFrame({ ...g, n: m, step: span / (m - 1) }, field, lat, lon);
}

/** Total cover from the layers (random overlap, as forecast models combine them). */
export const totalCover = (w: LocalWeather) => 1 - (1 - w.low) * (1 - w.mid) * (1 - w.high);
