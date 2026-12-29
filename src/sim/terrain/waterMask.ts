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

/** No ocean or lake (nor their soft edge) in a square of the mask: corner u, v, side s, in its uv. */
export function dryMask(m: { ocean: Uint8Array; lake: Uint8Array }, u: number, v: number, s: number) {
  const n = MASK_PX, at = (x: number) => Math.min(n - 1, Math.max(0, x));
  const x0 = at(Math.floor(u * n) - 1), x1 = at(Math.ceil((u + s) * n)), y0 = at(Math.floor(v * n) - 1), y1 = at(Math.ceil((v + s) * n));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (m.ocean[y * n + x] || m.lake[y * n + x]) return false;
  return true;
}

/** Whether ground at height e (m, in the scene's datum) is drawn as the sea.
 *  ocean, lake: the mask's values at the point, or -1 with no mask. */
export function isSea(e: number, ocean: number, lake: number, sea: number, rise: number, level = sea + rise) {
  if (rise < 0) return (ocean < 0 || ocean > 0.5) && e < level;
  if (ocean < 0) return e <= sea + rise; // no mask: by height alone
  if (ocean > 0.5) return e <= OCEAN_SHORE_M + rise; // DEM shorelines are soft: low ground in the ocean polygon is sea
  if (lake > 0.5) return e <= sea + rise; // sloughs, rivers and lagoons near sea level are open to it
  // Mapped land is dry at today's sea, however low (the delta's islands, the
  // South Bay behind its levees). A raised sea covers the band above today's
  // sea line; sunken land only once the levees are overtopped, and never the
  // deep basins (Death Valley).
  return e <= sea + rise && e > (rise > LEVEE_HOLD_M ? LAND_FLOOR_M : sea);
}
/** Draw each lake at its surface. Terrarium carries the bed for some lakes
 *  (Lake Tahoe's Nevada half sits ~480 m below its California half), which
 *  drew a cliff across the water. A lake's surface is flat, so it's the most
 *  common height among the lake's cells; a bed's heights spread. A region of
 *  lake cells (lake >= 128, 4-connected) where that height holds for at least
 *  a quarter of the cells is set to it; rivers (which fall) and small ponds
 *  are left alone, and so are lakes with their surface at or below `above`. With `code`, lake cells are those equal to it (a land map read as is) instead. Big grids find the regions on every 4th cell (a ring's
 *  mosaic is millions of cells, and this runs on the main thread). Edits elev. */
export function levelLakes(elev: Float32Array, lake: Uint8Array, w: number, h: number, minCells = 64, above = -Infinity, code?: number) {
  const isWet = code === undefined ? (v: number) => v >= 128 : (v: number) => v === code;
  const k = w * h > 1 << 20 ? 4 : 1;
  const cw = Math.ceil(w / k), ch = Math.ceil(h / k), N = cw * ch;
  // Only read heights for wet samples. Collect the histogram range in
  // this pass and size the traversal buffers to the actual water coverage.
  // Zero is dry, -1 is unvisited water, positive labels index surface.
  const label = new Int32Array(N), e = new Float32Array(N);
  let lo = Infinity, hi = -Infinity, total = 0;
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    const i = cy * k * w + cx * k;
    if (!isWet(lake[i])) continue;
    const c = cy * cw + cx;
    label[c] = -1;
    total++;
    const v = elev[i];
    e[c] = v;
    if (Number.isFinite(v)) {
      const bin = Math.round(v * 2);
      if (bin < lo) lo = bin;
      if (bin > hi) hi = bin;
    }
  }
  if (!total) return;
  const stack = new Int32Array(total), order = new Int32Array(total);
  const surface: number[] = [NaN];
  // Height histogram in 0.5 m bins as a flat array over the grid's range
  // (a Map per cell was most of this function's time), cleared bin by bin.
  const counts = new Int32Array(Number.isFinite(lo) ? hi - lo + 3 : 1);
  const used: number[] = [];
  const binN = (bin: number) => { const j = bin - lo + 1; return j >= 0 && j < counts.length ? counts[j] : 0; };
  const minC = Math.max(4, Math.round(minCells / (k * k)));
  let on = 0;
  for (let s = 0; s < N; s++) {
    if (label[s] !== -1) continue;
    const id = surface.length, start = on;
    let top = 0, best = 0, bestN = 0;
    stack[top++] = s;
    label[s] = id;
    for (const j of used) counts[j] = 0;
    used.length = 0;
    while (top) {
      const c = stack[--top];
      order[on++] = c;
      if (Number.isFinite(e[c])) {
        const bin = Math.round(e[c] * 2); // 0.5 m bins
        const j = bin - lo + 1;
        if (counts[j] === 0) used.push(j);
        const v = ++counts[j];
        if (v > bestN) { bestN = v; best = bin; }
      }
      const x = c % cw;
      if (x > 0 && label[c - 1] === -1) { label[c - 1] = id; stack[top++] = c - 1; }
      if (x < cw - 1 && label[c + 1] === -1) { label[c + 1] = id; stack[top++] = c + 1; }
      if (c >= cw && label[c - cw] === -1) { label[c - cw] = id; stack[top++] = c - cw; }
      if (c < N - cw && label[c + cw] === -1) { label[c + cw] = id; stack[top++] = c + cw; }
    }
    const n = on - start;
    // (the bins either side count too: a surface right on a bin edge)
    const share = (bestN + binN(best - 1) + binN(best + 1)) / n;
    if (n < minC || share < 0.25) { surface.push(NaN); continue; }
    // The surface: the mean of the cells near that bin, so a flat lake keeps its exact height.
    let sum = 0, m = 0;
    for (let j = start; j < on; j++) { const v = e[order[j]]; if (Math.abs(v * 2 - best) <= 1.5) { sum += v; m++; } }
    surface.push(sum / m > above ? sum / m : NaN);
  }
  for (let cy = 0; cy < ch; cy++) {
    const y1 = Math.min(h, cy * k + k);
    for (let cx = 0; cx < cw; cx++) {
      const id = label[cy * cw + cx];
      if (!id) continue;
      const sv = surface[id];
      if (Number.isNaN(sv)) continue;
      const x1 = Math.min(w, cx * k + k);
      for (let y = cy * k; y < y1; y++) for (let x = cx * k, i = y * w + x; x < x1; x++, i++) if (isWet(lake[i])) elev[i] = sv;
    }
  }
}

/** MAP_* code for mask values (0..1) at a point. */
export const mapCode = (ocean: number, lake: number) => (ocean >= 0.5 ? MAP_OCEAN : lake >= 0.5 ? MAP_INLAND : MAP_LAND);
export const OCEAN_SHORE_M = 8;
export const LAND_FLOOR_M = -10;

/** The water map's verdict (MAP_* in flood.ts: land, ocean, inland water; 0
 *  where no mask) on a cols × rows grid of cell centres over a lon/lat box
 *  (w s e n), row 0 north, from the zoom-z masks that get() returns. Null when
 *  no mask could be had. Advance preparation requires complete coverage
 *  and yields between strips. Visible tiles can use partial data immediately. */
export async function landGrid(box: [number, number, number, number], cols: number, rows: number, z: number, get: (z: number, x: number, y: number) => Promise<WaterMask | null>, preparing?: () => boolean): Promise<Uint8Array | null> {
  const [w, s, e, n] = box, Z = 2 ** z;
  const fxOf = (lon: number) => ((lon + 180) / 360) * Z;
  const fyOf = (lat: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Z; };
  const x0 = Math.floor(fxOf(w)), x1 = Math.floor(fxOf(e)), y0 = Math.floor(fyOf(n)), y1 = Math.floor(fyOf(s));
  const mw = x1 - x0 + 1, mh = y1 - y0 + 1;
  const masks: Array<WaterMask | null> = new Array(mw * mh).fill(null);
  await Promise.all(Array.from({ length: mw * mh }, (_, k) => {
    const x = x0 + (k % mw), y = y0 + Math.floor(k / mw);
    return get(z, x, y).catch(() => null).then((m) => { masks[k] = m; m?.image.close(); });
  }));
  if (!masks.some(Boolean) || (preparing && (!masks.every(Boolean) || !preparing()))) return null;
  const out = new Uint8Array(cols * rows);
  const fx = new Float64Array(cols);
  for (let c = 0; c < cols; c++) fx[c] = fxOf(w + ((c + 0.5) / cols) * (e - w));
  for (let r = 0; r < rows; r++) {
    if (preparing && r && r % 80 === 0) {
      await new Promise(requestAnimationFrame);
      if (!preparing()) return null;
    }
    const fy = fyOf(n - ((r + 0.5) / rows) * (n - s)), ty = Math.floor(fy);
    for (let c = 0; c < cols; c++) {
      const tx = Math.floor(fx[c]), m = tx >= x0 && tx <= x1 && ty >= y0 && ty <= y1 ? masks[(ty - y0) * mw + tx - x0] : null;
      if (m) out[r * cols + c] = mapCode(maskAt(m.ocean, fx[c] - tx, fy - ty), maskAt(m.lake, fx[c] - tx, fy - ty));
    }
  }
  return out;
}
