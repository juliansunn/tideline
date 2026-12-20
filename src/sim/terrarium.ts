// Global heights for the first view and the base beneath coastal surveys.
// Terrarium PNGs encode metres in RGB, ~15 m per pixel at z13.

import { MAP_NONE, MAP_OCEAN, MAP_LAND } from './flood';
import type { WaterMask } from './terrain/waterMask';

const URL_ = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const T = 256;
const cache = new Map<string, Promise<Float32Array | null>>();

function tile(z: number, x: number, y: number): Promise<Float32Array | null> {
  const k = `${z}/${x}/${y}`;
  let p = cache.get(k);
  if (!p) {
    p = (async () => {
      try {
        const r = await fetch(URL_(z, ((x % 2 ** z) + 2 ** z) % 2 ** z, y), { signal: AbortSignal.timeout(20_000) });
        if (!r.ok) return null;
        const bm = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        const c = new OffscreenCanvas(T, T);
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bm, 0, 0);
        bm.close();
        const d = ctx.getImageData(0, 0, T, T).data;
        const out = new Float32Array(T * T);
        for (let i = 0; i < T * T; i++) out[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
        return out;
      } catch {
        return null;
      }
    })();
    cache.set(k, p);
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
  }
  return p;
}

// The fallback DEM includes decks and noisy sea surface returns. Estimate a
// shallow shelf from distance to mapped shore before interpolating heights.
// The halo covers the entire slope, so adjacent requests agree at their seam.
const HALO = 32;
export function shapeOcean(elev: Float32Array, map: Uint8Array, width: number, metresPerPixel: number) {
  const distance = new Float32Array(map.length);
  const diagonal = Math.SQRT2;
  for (let i = 0; i < map.length; i++) {
    if (map[i] === MAP_NONE && elev[i] >= 0 && elev[i] <= 0.5) elev[i] = -15;
    if (map[i] !== MAP_OCEAN) continue;
    const left = i % width !== 0, right = i % width !== width - 1;
    let d = left ? Math.min(HALO, distance[i - 1] + 1) : HALO;
    if (i >= width) {
      d = Math.min(d, distance[i - width] + 1);
      if (left) d = Math.min(d, distance[i - width - 1] + diagonal);
      if (right) d = Math.min(d, distance[i - width + 1] + diagonal);
    }
    distance[i] = d;
  }
  const slope = Math.max(15 / (HALO - 0.5), metresPerPixel * 0.04);
  for (let i = map.length - 1; i >= 0; i--) {
    if (map[i] !== MAP_OCEAN) continue;
    const left = i % width !== 0, right = i % width !== width - 1;
    let d = distance[i];
    if (right) d = Math.min(d, distance[i + 1] + 1);
    if (i + width < map.length) {
      d = Math.min(d, distance[i + width] + 1);
      if (left) d = Math.min(d, distance[i + width - 1] + diagonal);
      if (right) d = Math.min(d, distance[i + width + 1] + diagonal);
    }
    distance[i] = d;
    // Only replace deck and surface returns. Never flatten the measured shelf.
    if (elev[i] >= 0) elev[i] = -Math.min(15, (d - 0.5) * slope);
  }
}

/** Heights at cell centres, row 0 north. Null if no terrain loaded. */
export async function terrariumGrid(
  bbox: [number, number, number, number], w: number, h: number, z = 13,
  water?: (z: number, x: number, y: number) => Promise<WaterMask | null>,
): Promise<Float32Array | null> {
  const [W, S, E, N] = bbox;
  const n = 2 ** z;
  const mx = (lon: number) => ((lon + 180) / 360) * n * T;
  const my = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n * T;
  };
  const pad = water ? HALO : 0;
  const x0 = Math.floor(mx(W) - 0.5) - pad, y0 = Math.floor(my(N) - 0.5) - pad;
  const x1 = Math.floor(mx(E) - 0.5) + 1 + pad, y1 = Math.floor(my(S) - 0.5) + 1 + pad;
  const width = x1 - x0 + 1, height = y1 - y0 + 1;
  const raw = new Float32Array(width * height), map = new Uint8Array(raw.length);
  const pending: Promise<void>[] = [];
  let loaded = false;
  async function stitch(x: number, y: number) {
    const west = x * T, north = y * T;
    const core = west + T > x0 + pad && west <= x1 - pad && north + T > y0 + pad && north <= y1 - pad;
    const [dem, mask] = await Promise.all([
      core ? tile(z, x, y) : null,
      water?.(z, x, y).catch(() => null),
    ]);
    if (dem) loaded = true;
    const start = Math.max(x0, west), count = Math.min(x1 + 1, west + T) - start;
    for (let row = Math.max(y0, north); row <= y1 && row < north + T; row++) {
      const src = (row - north) * T + start - west, dst = (row - y0) * width + start - x0;
      if (dem) raw.set(dem.subarray(src, src + count), dst);
      if (mask) for (let k = 0; k < count; k++) map[dst + k] = mask.ocean[src + k] >= 128 ? MAP_OCEAN : MAP_LAND;
    }
  }
  for (let y = Math.floor(y0 / T); y <= Math.floor(y1 / T); y++)
    for (let x = Math.floor(x0 / T); x <= Math.floor(x1 / T); x++) pending.push(stitch(x, y));
  await Promise.all(pending);
  if (!loaded) return null;
  shapeOcean(raw, map, width, 40075016.686 * Math.cos((N + S) * Math.PI / 360) / (n * T));

  const out = new Float32Array(w * h);
  const dx = (mx(E) - mx(W)) / w, first = mx(W) - 0.5 - x0;
  for (let j = 0; j < h; j++) {
    const py = my(N - ((N - S) * (j + 0.5)) / h) - 0.5 - y0;
    const fy = Math.floor(py), ty = py - fy;
    for (let i = 0; i < w; i++) {
      const px = first + (i + 0.5) * dx, fx = Math.floor(px), tx = px - fx;
      const k = fy * width + fx;
      out[j * w + i] = (raw[k] * (1 - tx) + raw[k + 1] * tx) * (1 - ty)
        + (raw[k + width] * (1 - tx) + raw[k + width + 1] * tx) * ty;
    }
  }
  return out;
}
