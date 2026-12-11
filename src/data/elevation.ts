// Land + seafloor elevation (NOAA NCEI DEM mosaic, CUDEM 1/9" first, any
// NAVD88 coastal DEM for gaps) and aerial imagery (USGS NAIP, else the USGS
// imagery basemap) for one tile. Runs on the server and in the browser (a
// tile worker): these services allow cross-origin reads, so the browser
// fetches them itself and Tideline's host serves none of these bytes.

import { FetchError, USER_AGENT } from './net';
import { GRID_DLAT, M_PER_DEG, SCENE, gridDLon } from './grid';

const DEM = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_all/ImageServer/exportImage';
const NAIP = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage';
const USGS_IMAGERY = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export';
const CUDEM_RULE = { where: "Name LIKE 'ncei19%'" };
const NAVD88_RULE = { where: "VerticalDatum = 'NAVD 88'" };
const NODATA = -99999;
/** In a browser (page or worker) User-Agent can't be set, and asking makes a
 *  CORS preflight these services refuse. */
const IN_BROWSER = typeof window !== 'undefined' || 'WorkerGlobalScope' in globalThis;

export type Tile = { lat: number; lon: number; bbox: [number, number, number, number]; cell: [number, number] };

export function sceneTile(lat: number, lon: number): Tile {
  const s = (x: number) => Math.round(x * 200) / 200;
  const clat = s(lat);
  const clon = s(lon);
  const dLat = SCENE.halfZ / M_PER_DEG;
  const dLon = SCENE.halfX / (M_PER_DEG * Math.cos((clat * Math.PI) / 180));
  return {
    lat: clat,
    lon: clon,
    bbox: [clon - dLon, clat - dLat, clon + dLon, clat + dLat],
    cell: [(2 * SCENE.halfX) / (SCENE.width - 1), (2 * SCENE.halfZ) / (SCENE.height - 1)],
  };
}

// --- Explore mode: a fixed world grid of tiles that tessellate exactly (grid.ts) ---
/** Tile (i, j) in a band; with span > 1, the span×span block centred on it. */
export function gridTile(band: number, i: number, j: number, span = 1): Tile {
  const dLon = gridDLon(band);
  const h = (span - 1) / 2;
  const bbox: Tile['bbox'] = [(i - h) * dLon, (j - h) * GRID_DLAT, (i + 1 + h) * dLon, (j + 1 + h) * GRID_DLAT];
  const lat = (bbox[1] + bbox[3]) / 2;
  const mx = dLon * M_PER_DEG * Math.cos((lat * Math.PI) / 180);
  const my = GRID_DLAT * M_PER_DEG;
  return { lat, lon: (bbox[0] + bbox[2]) / 2, bbox: bbox.map((v) => +v.toFixed(6)) as Tile['bbox'], cell: [mx / SCENE.width, my / SCENE.height] };
}

async function exportBytes(service: string, bbox: Tile['bbox'], w: number, h: number, extra: Record<string, string>): Promise<Response> {
  // ArcGIS widens the box to keep pixels square unless told not to; that would
  // misplace rows and leave steps where tiles meet.
  const params = new URLSearchParams({
    bbox: bbox.join(','), bboxSR: '4326', imageSR: '4326', size: `${w},${h}`, f: 'image', adjustAspectRatio: 'false', ...extra,
  });
  const res = await fetch(`${service}?${params}`, { headers: IN_BROWSER ? {} : { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new FetchError(`${new URL(service).host} returned HTTP ${res.status}`);
  return res;
}

async function demLayer(bbox: Tile['bbox'], w: number, h: number, rule: object, sr: Record<string, string> = {}): Promise<Float32Array> {
  const res = await exportBytes(DEM, bbox, w, h, {
    ...sr,
    format: 'bip', pixelType: 'F32', interpolation: 'RSP_BilinearInterpolation',
    noData: String(NODATA), noDataInterpretation: 'esriNoDataMatchAny', mosaicRule: JSON.stringify(rule),
  });
  const buf = await res.arrayBuffer();
  if (buf.byteLength < w * h * 4) throw new FetchError('The elevation service returned a short image');
  // Raw float32 rows from the north edge; a validity bitmask follows, which we ignore.
  const out = new Float32Array(buf.slice(0, w * h * 4));
  for (let i = 0; i < out.length; i++) if (!(out[i] > -9000 && out[i] < 1e5)) out[i] = NaN;
  return out;
}

/** Fill NaN cells from the nearest valid cell (multi-source BFS), then soften the seams. */
export function fillGaps(a: Float32Array, w: number, h: number) {
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const filled = new Uint8Array(w * h);
  for (let i = 0; i < a.length; i++) if (!Number.isNaN(a[i])) queue[tail++] = i;
  if (!tail) return;
  while (head < tail) {
    const c = queue[head++];
    const x = c % w;
    const nb = [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w];
    for (const q of nb) {
      if (q < 0 || q >= a.length || !Number.isNaN(a[q])) continue;
      a[q] = a[c];
      filled[q] = 1;
      queue[tail++] = q;
    }
  }
  for (let pass = 0; pass < 3; pass++)
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const c = y * w + x;
        if (filled[c]) a[c] = (a[c - 1] + a[c + 1] + a[c - w] + a[c + w] + a[c] * 2) / 6;
      }
}

/** Elevation in metres above NAVD88, row 0 north. */
export async function sceneElevation(tile: Tile, w = SCENE.width, h = SCENE.height): Promise<{ grid: Float32Array; sources: string[] }> {
  const sources: string[] = [];
  let grid = await demLayer(tile.bbox, w, h, CUDEM_RULE).catch(() => null);
  const missing = (g: Float32Array | null) => {
    if (!g) return 1;
    let n = 0;
    for (let i = 0; i < g.length; i++) if (Number.isNaN(g[i])) n++;
    return n / g.length;
  };
  if (grid && missing(grid) < 0.999) sources.push('NOAA NCEI CUDEM 1/9 arc-second topobathy (NAVD88)');
  if (missing(grid) > 0.001) {
    const backup = await demLayer(tile.bbox, w, h, NAVD88_RULE).catch(() => null);
    if (backup) {
      if (!grid) grid = backup;
      else for (let i = 0; i < grid.length; i++) if (Number.isNaN(grid[i])) grid[i] = backup[i];
      sources.push('NOAA NCEI coastal DEMs (NAVD88)');
    }
  }
  if (!grid || missing(grid) > 0.5) throw new FetchError('NOAA has no seamless land and seafloor elevation for this stretch of coast yet');
  fillGaps(grid, w, h);
  return { grid, sources };
}

/** Web Mercator tile size the terrain tiles use (pixels per side). */
export const DEM_TILE_PX = 256;

/**
 * One Web Mercator tile (z/x/y, as the quadtree terrain) of NOAA land and
 * seafloor elevation: metres above NAVD88, rows from the north, pixel
 * centres where a 256-px map tile has them. CUDEM 1/9" first, then any
 * NAVD88 coastal DEM; cells neither covers are NaN (the client fills them
 * from coarser tiles). Null where NOAA has nothing here.
 */
export async function demTile(z: number, x: number, y: number): Promise<{ grid: Float32Array; sources: string[] } | null> {
  const R = 6378137, o = Math.PI * R, w = (2 * o) / 2 ** z;
  const bbox: Tile['bbox'] = [-o + x * w, o - (y + 1) * w, -o + (x + 1) * w, o - y * w];
  const n = DEM_TILE_PX, sr = { bboxSR: '3857', imageSR: '3857' };
  const sources: string[] = [];
  const nan = (g: Float32Array) => { let k = 0; for (let i = 0; i < g.length; i++) if (Number.isNaN(g[i])) k++; return k / g.length; };
  let grid = await demLayer(bbox, n, n, CUDEM_RULE, sr).catch(() => null);
  if (grid && nan(grid) < 0.999) sources.push('NOAA NCEI CUDEM 1/9 arc-second topobathy (NAVD88)');
  if (!grid || nan(grid) > 0.001) {
    const backup = await demLayer(bbox, n, n, NAVD88_RULE, sr).catch(() => null);
    if (backup && nan(backup) < 0.999) {
      if (!grid) grid = backup;
      else for (let i = 0; i < grid.length; i++) if (Number.isNaN(grid[i])) grid[i] = backup[i];
      sources.push('NOAA NCEI coastal DEMs (NAVD88)');
    }
  }
  if (!grid || nan(grid) > 0.98) return null;
  return { grid, sources };
}

export async function sceneImagery(tile: Tile, w = 2048, preferBasemap = false): Promise<ArrayBuffer | null> {
  // Square pixels in degrees: map services that ignore adjustAspectRatio then
  // have nothing to adjust, so the image covers exactly the box asked for.
  const h = Math.round((w * (tile.bbox[3] - tile.bbox[1])) / (tile.bbox[2] - tile.bbox[0]));
  // NAIP is sharper but a slow dynamic mosaic; the USGS basemap is pre-tiled
  // and ~3× faster, which suits the coarse first-paint block.
  const sources = [[NAIP, { format: 'jpg', compressionQuality: '85' }], [USGS_IMAGERY, { format: 'jpg' }]] as const;
  for (const [service, extra] of preferBasemap ? [...sources].reverse() : sources) {
    try {
      const res = await exportBytes(service, tile.bbox, w, h, extra);
      if (!(res.headers.get('content-type') ?? '').includes('image')) continue;
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 20_000) return buf;
    } catch {
      // try the next source
    }
  }
  return null;
}


/** One NAIP close-up tile (Web Mercator z/x/y, 512 px JPEG, ~0.5 m/px at z17). */
export function naipTileUrl(z: number, x: number, y: number) {
  const R = 6378137, w = (2 * Math.PI * R) / 2 ** z, o = Math.PI * R;
  const bbox = [-o + x * w, o - (y + 1) * w, -o + (x + 1) * w, o - y * w].map((v) => v.toFixed(2)).join(',');
  return `${NAIP}?${new URLSearchParams({ bbox, bboxSR: '3857', imageSR: '3857', size: '512,512', format: 'jpg', compressionQuality: '80', f: 'image' })}`;
}
/** Outside NAIP's coverage the service returns a tiny blank image. */
export const NAIP_BLANK_BYTES = 3000;
