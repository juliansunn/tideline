// Land / water masks for the quadtree terrain, from the OpenMapTiles `water`
// layer (OpenFreeMap, the same vector tiles as the place labels): oceans in
// red, lakes, reservoirs and rivers in green, rasterised to 256² per tile.
// Heights alone can't tell the sea from dry land below sea level (Death
// Valley) or a lake from its bed (Terrarium has bathymetry); the mask can.

import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { LEVEE_HOLD_M, MAP_INLAND, MAP_LAND, MAP_OCEAN } from '../flood';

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
 *  ocean, lake: the mask's values at the point, or -1 with no mask. */
export function isSea(e: number, ocean: number, lake: number, sea: number, rise: number) {
  if (ocean < 0) return e <= sea + rise; // no mask: by height alone
  if (ocean > 0.5) return e <= OCEAN_SHORE_M + rise; // DEM shorelines are soft: low ground in the ocean polygon is sea
  if (lake > 0.5) return e <= sea + rise; // sloughs, rivers and lagoons near sea level are open to it
  // Mapped land is dry at today's sea, however low (the delta's islands, the
  // South Bay behind its levees). A raised sea covers the band above today's
  // sea line; sunken land only once the levees are overtopped, and never the
  // deep basins (Death Valley).
  return e <= sea + rise && e > (rise > LEVEE_HOLD_M ? LAND_FLOOR_M : sea);
}
/** MAP_* code for mask values (0..1) at a point. */
export const mapCode = (ocean: number, lake: number) => (ocean >= 0.5 ? MAP_OCEAN : lake >= 0.5 ? MAP_INLAND : MAP_LAND);
export const OCEAN_SHORE_M = 8;
export const LAND_FLOOR_M = -10;

/** The water map's verdict (MAP_* in flood.ts: land, ocean, inland water; 0
 *  where no mask) on a cols × rows grid of cell centres over a lon/lat box
 *  (w s e n), row 0 north, from the zoom-z masks that get() returns. Null when
 *  no mask could be had. */
export async function landGrid(box: [number, number, number, number], cols: number, rows: number, z: number, get: (z: number, x: number, y: number) => Promise<WaterMask | null>): Promise<Uint8Array | null> {
  const [w, s, e, n] = box, Z = 2 ** z;
  const fxOf = (lon: number) => ((lon + 180) / 360) * Z;
  const fyOf = (lat: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Z; };
  const x0 = Math.floor(fxOf(w)), x1 = Math.floor(fxOf(e)), y0 = Math.floor(fyOf(n)), y1 = Math.floor(fyOf(s));
  const masks = new Map<string, WaterMask | null>();
  await Promise.all(Array.from({ length: (x1 - x0 + 1) * (y1 - y0 + 1) }, (_, k) => {
    const x = x0 + (k % (x1 - x0 + 1)), y = y0 + Math.floor(k / (x1 - x0 + 1));
    return get(z, x, y).catch(() => null).then((m) => { masks.set(x + ',' + y, m); m?.image.close(); });
  }));
  if (![...masks.values()].some(Boolean)) return null;
  const out = new Uint8Array(cols * rows);
  const fx = new Float64Array(cols);
  for (let c = 0; c < cols; c++) fx[c] = fxOf(w + ((c + 0.5) / cols) * (e - w));
  for (let r = 0; r < rows; r++) {
    const fy = fyOf(n - ((r + 0.5) / rows) * (n - s)), ty = Math.floor(fy);
    for (let c = 0; c < cols; c++) {
      const tx = Math.floor(fx[c]), m = masks.get(tx + ',' + ty);
      if (m) out[r * cols + c] = mapCode(maskAt(m.ocean, fx[c] - tx, fy - ty), maskAt(m.lake, fx[c] - tx, fy - ty));
    }
  }
  return out;
}
