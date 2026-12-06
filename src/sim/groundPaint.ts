// Everything painted onto an aerial imagery tile before it reaches the GPU
// (in the tile workers): the photo sharpened and its colours enriched, then
// sports grounds (sports.ts) and roads (roads.ts) from the z14 vector tile.

import { paintRoads, roadTile, ROAD_MIN_Z, ROAD_Z } from './roads';
import { paintSports } from './sports';

/** Unsharp mask (3×3) and vibrance, in place on RGBA pixels: edges crisper,
 *  dull colours livelier, already-vivid ones and greys left about as they were. */
export function enhance(d: Uint8ClampedArray, w: number, h: number, sharp = 0.6, vib = 0.35) {
  // (No allocation or closure per pixel: this runs on every 512² tile.)
  const src = new Uint8ClampedArray(d);
  const W = w * 4;
  for (let j = 0; j < h; j++) {
    const up = (j > 0 ? j - 1 : 0) * W, mid = j * W, dn = (j < h - 1 ? j + 1 : h - 1) * W;
    for (let i = 0; i < w; i++) {
      const l = (i > 0 ? i - 1 : 0) * 4, m = i * 4, r = (i < w - 1 ? i + 1 : w - 1) * 4;
      const o = mid + m;
      let v0 = 0, v1 = 0, v2 = 0;
      for (let c = 0; c < 3; c++) {
        const blur = (4 * src[mid + m + c] + 2 * (src[mid + l + c] + src[mid + r + c] + src[up + m + c] + src[dn + m + c])
          + src[up + l + c] + src[up + r + c] + src[dn + l + c] + src[dn + r + c]) / 16;
        const v = src[o + c] + sharp * (src[o + c] - blur);
        if (c === 0) v0 = v; else if (c === 1) v1 = v; else v2 = v;
      }
      const lum = 0.3 * v0 + 0.59 * v1 + 0.11 * v2;
      const sat = (Math.max(v0, v1, v2) - Math.min(v0, v1, v2)) / 255;
      const k = 1 + vib * Math.max(0, 1 - sat * 2.5);
      d[o] = lum + (v0 - lum) * k;
      d[o + 1] = lum + (v1 - lum) * k;
      d[o + 2] = lum + (v2 - lum) * k;
    }
  }
}

/** The imagery tile (z, x, y) enhanced, with sports grounds and roads from the
 *  vector tiles at urlTemplate painted on. Closes the input. */
export async function paintGround(img: ImageBitmap, urlTemplate: string, z: number, x: number, y: number): Promise<ImageBitmap> {
  const data = z >= ROAD_MIN_Z ? await roadTile(urlTemplate, ROAD_Z, x >> (z - ROAD_Z), y >> (z - ROAD_Z)) : null;
  if (z < 15 && !data) return img;
  const c = new OffscreenCanvas(img.width, img.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return img;
  ctx.drawImage(img, 0, 0);
  if (z >= 15) {
    const id = ctx.getImageData(0, 0, c.width, c.height);
    enhance(id.data, c.width, c.height, z >= 17 ? 0.5 : 0.65);
    ctx.putImageData(id, 0, 0);
  }
  if (data) {
    const d = z - ROAD_Z;
    const view = { z, x, y, px: img.width, vz: ROAD_Z, vx: x >> d, vy: y >> d };
    paintSports(ctx, data.sports, view);
    paintRoads(ctx, data, view);
  }
  img.close();
  return c.transferToImageBitmap();
}
