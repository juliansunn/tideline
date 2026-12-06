// Everything painted onto an aerial imagery tile before it reaches the GPU
// (in the tile workers): the photo sharpened and its colours enriched, then
// sports grounds (sports.ts) and roads (roads.ts) from the z14 vector tile.

import { paintRoads, roadTile, ROAD_MIN_Z, ROAD_Z } from './roads';
import { paintSports } from './sports';

/** Unsharp mask (3×3) and vibrance, in place on RGBA pixels: edges crisper,
 *  dull colours livelier, already-vivid ones and greys left about as they were. */
export function enhance(d: Uint8ClampedArray, w: number, h: number, sharp = 0.6, vib = 0.35) {
  const src = new Uint8ClampedArray(d);
  const at = (i: number, j: number, c: number) => src[((Math.min(h - 1, Math.max(0, j)) * w) + Math.min(w - 1, Math.max(0, i))) * 4 + c];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const o = (j * w + i) * 4;
    const v = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const blur = (4 * at(i, j, c) + 2 * (at(i - 1, j, c) + at(i + 1, j, c) + at(i, j - 1, c) + at(i, j + 1, c)) + at(i - 1, j - 1, c) + at(i + 1, j - 1, c) + at(i - 1, j + 1, c) + at(i + 1, j + 1, c)) / 16;
      v[c] = src[o + c] + sharp * (src[o + c] - blur);
    }
    const lum = 0.3 * v[0] + 0.59 * v[1] + 0.11 * v[2];
    const sat = (Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2])) / 255;
    const k = 1 + vib * Math.max(0, 1 - sat * 2.5);
    for (let c = 0; c < 3; c++) d[o + c] = lum + (v[c] - lum) * k;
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
