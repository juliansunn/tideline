// Land / water masks for the quadtree terrain, from the OpenMapTiles `water`
// layer (OpenFreeMap, the same vector tiles as the place labels): oceans in
// red, lakes, reservoirs and rivers in green, rasterised to 256² per tile.
// Heights alone can't tell the sea from dry land below sea level (Death
// Valley) or a lake from its bed (Terrarium has bathymetry); the mask can.

import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

export const MASK_PX = 256;
/** Zooms masks are fetched at; tiles in between reuse the one above. OpenMapTiles stops at z14. */
export const MASK_ZOOMS = [8, 10, 12, 14];

export type WaterMask = { ocean: Uint8Array; lake: Uint8Array; image: ImageBitmap };

const LAKE = new Set(['lake', 'river', 'pond', 'dock', 'reservoir']);

let canvas: OffscreenCanvas | null = null;

/** The mask of one tile, or null when the tile can't be had. */
export async function waterMask(urlTemplate: string, z: number, x: number, y: number): Promise<WaterMask | null> {
  const url = urlTemplate.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  let vt: VectorTile;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    vt = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer())));
  } catch {
    return null;
  }
  canvas ??= new OffscreenCanvas(MASK_PX, MASK_PX);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, MASK_PX, MASK_PX);
  ctx.globalCompositeOperation = 'lighter'; // ocean (red) and lake (green) add, never erase
  const L = vt.layers.water;
  if (L) {
    const s = MASK_PX / L.extent;
    for (let i = 0; i < L.length; i++) {
      const f = L.feature(i);
      if (f.type !== 3) continue;
      const props = f.properties as Record<string, unknown>;
      const cls = String(props.class ?? 'ocean');
      // Pools aren't terrain; intermittent water (Death Valley's Lake Manly) is usually dry.
      if (cls === 'swimming_pool' || Number(props.intermittent ?? 0) === 1) continue;
      ctx.fillStyle = LAKE.has(cls) ? '#00ff00' : '#ff0000';
      ctx.beginPath();
      // Rings in MVT order (outer clockwise, holes counter-clockwise): the nonzero rule cuts the holes.
      for (const ring of f.loadGeometry()) {
        ring.forEach((p, k) => (k ? ctx.lineTo(p.x * s, p.y * s) : ctx.moveTo(p.x * s, p.y * s)));
        ctx.closePath();
      }
      ctx.fill('nonzero');
    }
  }
  const d = ctx.getImageData(0, 0, MASK_PX, MASK_PX).data;
  const ocean = new Uint8Array(MASK_PX * MASK_PX), lake = new Uint8Array(MASK_PX * MASK_PX);
  for (let i = 0; i < ocean.length; i++) { ocean[i] = d[i * 4]; lake[i] = d[i * 4 + 1]; }
  return { ocean, lake, image: await createImageBitmap(canvas) };
}

/** Bilinear 0..1 at (u, v) of a mask channel, pixel centres as texture() has them. */
export function maskAt(m: Uint8Array, u: number, v: number) {
  const n = MASK_PX;
  const fx = Math.min(n - 1, Math.max(0, u * n - 0.5)), fy = Math.min(n - 1, Math.max(0, v * n - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  return ((m[y0 * n + x0] * (1 - tx) + m[y0 * n + x1] * tx) * (1 - ty) + (m[y1 * n + x0] * (1 - tx) + m[y1 * n + x1] * tx) * ty) / 255;
}

/** Whether ground at height e (m, in the scene's datum) is drawn as the sea.
 *  ocean: the mask's ocean value at the point, or -1 with no mask. */
export function isSea(e: number, ocean: number, sea: number, rise: number) {
  if (ocean < 0) return e <= sea + rise; // no mask: by height alone
  if (ocean > 0.5) return e <= OCEAN_SHORE_M + rise; // DEM shorelines are soft: low ground in the ocean polygon is sea
  return e <= sea + rise && e > LAND_FLOOR_M; // land floods only near sea level (the what-if); below it, it's dry (Death Valley)
}
export const OCEAN_SHORE_M = 8;
export const LAND_FLOOR_M = -1;
