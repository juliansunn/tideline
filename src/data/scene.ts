// On-demand 3D scenes for any US tidal coast point: a fixed-size tile of
// land + seafloor elevation (NOAA NCEI DEM mosaic, CUDEM 1/9" first, any
// NAVD88 coastal DEM for gaps), aerial imagery (USGS NAIP, else the USGS
// imagery basemap) and the tide datums that tie the two to the tide curve.
// Tiles snap to a 0.005° grid so nearby picks share cached tiles.

import type { Datums } from '@/sim/types';
import { BUOYS, GAUGES, STATIONS, isGauge, stationById } from './catalog';
import { approxMhhw, stationDatums } from './coops';
import { nearest } from './geo';
import { FetchError, USER_AGENT, getJSON } from './net';
import { tideWindow } from './tides';

const DEM = 'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_all/ImageServer/exportImage';
const NAIP = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage';
const USGS_IMAGERY = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export';
const CUDEM_RULE = { where: "Name LIKE 'ncei19%'" };
const NAVD88_RULE = { where: "VerticalDatum = 'NAVD 88'" };
const NODATA = -99999;

export const SCENE = { halfX: 3000, halfZ: 2000, width: 960, height: 640 }; // metres, cells
const MAX_STATION_KM = 60;
const MAX_BUOY_KM = 120;
const M_PER_DEG = 111_132;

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

async function exportBytes(service: string, bbox: Tile['bbox'], w: number, h: number, extra: Record<string, string>): Promise<Response> {
  const params = new URLSearchParams({
    bbox: bbox.join(','), bboxSR: '4326', imageSR: '4326', size: `${w},${h}`, f: 'image', ...extra,
  });
  const res = await fetch(`${service}?${params}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new FetchError(`${new URL(service).host} returned HTTP ${res.status}`);
  return res;
}

async function demLayer(bbox: Tile['bbox'], w: number, h: number, rule: object): Promise<Float32Array> {
  const res = await exportBytes(DEM, bbox, w, h, {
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
export async function sceneElevation(tile: Tile): Promise<{ grid: Float32Array; sources: string[] }> {
  const { width: w, height: h } = SCENE;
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

export async function sceneImagery(tile: Tile): Promise<ArrayBuffer | null> {
  const w = 2048;
  const h = Math.round((w * SCENE.height) / SCENE.width);
  for (const [service, extra] of [[NAIP, { format: 'jpg', compressionQuality: '85' }], [USGS_IMAGERY, { format: 'jpg' }]] as const) {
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

async function timeZone(lat: number, lon: number): Promise<string> {
  try {
    const body = (await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=auto&forecast_days=1&daily=sunrise`, { retries: 1 })) as { timezone?: string };
    return body.timezone ?? 'UTC';
  } catch {
    return 'UTC';
  }
}

/** NAVD88 relative to MLLW: the station's own, else the nearest gauge that publishes it. */
async function navd88Offset(stationId: string, lat: number, lon: number): Promise<{ value: number; from: string } | null> {
  const candidates = [stationId, ...nearest(GAUGES, lat, lon, 5).filter((g) => g.distanceKm < 100).map((g) => g.id)];
  for (const id of [...new Set(candidates)]) {
    if (!isGauge(id)) continue;
    const d = await stationDatums(id).catch(() => null);
    if (d && Number.isFinite(d.navd88)) return { value: d.navd88, from: id };
  }
  return null;
}

export type SceneManifest = {
  id: string; name: string; bbox: Tile['bbox']; target: [number, number];
  width: number; height: number; cell_m: [number, number];
  tide_station: string; tide_station_name: string; datums: Datums; datum_source: string;
  buoys: string[]; time_zone: string; terrain: string; imagery: string;
};

export async function sceneManifest(lat: number, lon: number): Promise<SceneManifest> {
  // Prefer open-coast, harmonic stations: a gauge up a river or inside a harbour
  // has a smaller, later tide than the beach next to it.
  const sheltered = /inside|river|creek|slough|canal|marsh|bayou|upstream|bridge/i;
  const [s] = nearest(STATIONS, lat, lon, 12)
    .filter((x) => x.distanceKm <= MAX_STATION_KM)
    .map((x) => ({ ...x, score: x.distanceKm * (x.type === 'R' ? 1 : 1.3) * (sheltered.test(x.name) ? 2.5 : 1) + 1 }))
    .sort((a, b) => a.score - b.score);
  if (!s)
    throw new FetchError('3D scenes need a NOAA tide station within 60 km; this point has none');
  const tile = sceneTile(lat, lon);
  const [tz, window] = await Promise.all([timeZone(tile.lat, tile.lon), tideWindow(s.id)]);
  let datums: Datums | null = isGauge(s.id) ? await stationDatums(s.id).catch(() => null) : null;
  let source = datums ? `NOAA ${s.id} datum sheet` : '';
  if (!datums) {
    const mhhw = approxMhhw(window.turns);
    const ref = s.ref && stationById(s.ref) ? await stationDatums(s.ref).catch(() => null) : null;
    datums = ref
      ? { mhhw, mhw: mhhw * (ref.mhw / ref.mhhw), msl: mhhw * (ref.msl / ref.mhhw), mlw: mhhw * (ref.mlw / ref.mhhw), navd88: NaN }
      : { mhhw, mhw: mhhw * 0.9, msl: mhhw / 2, mlw: mhhw * 0.15, navd88: NaN };
    source = ref ? `scaled from reference station ${s.ref}` : 'estimated from predicted highs';
  }
  if (!Number.isFinite(datums.navd88)) {
    const off = await navd88Offset(s.id, lat, lon);
    if (off) {
      datums = { ...datums, navd88: off.value };
      source += `; NAVD88 from ${off.from}`;
    } else {
      datums = { ...datums, navd88: datums.msl };
      source += '; NAVD88 assumed at mean sea level (approximate)';
    }
  }
  const q = `lat=${tile.lat}&lon=${tile.lon}`;
  return {
    id: `at-${tile.lat}-${tile.lon}`,
    name: s.name,
    bbox: tile.bbox,
    target: [lon, lat],
    width: SCENE.width,
    height: SCENE.height,
    cell_m: tile.cell,
    tide_station: s.id,
    tide_station_name: s.name,
    datums,
    datum_source: source,
    buoys: nearest(BUOYS, lat, lon, 3).filter((b) => b.distanceKm <= MAX_BUOY_KM).map((b) => b.id),
    time_zone: tz,
    terrain: `/api/scene/terrain?${q}`,
    imagery: `/api/scene/imagery?${q}`,
  };
}
