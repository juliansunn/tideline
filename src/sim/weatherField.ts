// The weather grid (src/data/weatherGrid.ts) at one moment: each point's low,
// mid and high cloud cover and rain, linear between forecast hours, as a
// tiny texture for the cloud deck and as numbers for the light and the rain
// where the camera is. Pure maths, no GPU (the deck uploads the frame).

import type { WeatherGrid } from '../data/weatherGrid';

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

/** Total cover from the layers (random overlap, as forecast models combine them). */
export const totalCover = (w: LocalWeather) => 1 - (1 - w.low) * (1 - w.mid) * (1 - w.high);
