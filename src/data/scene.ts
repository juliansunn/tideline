// On-demand 3D scenes for any US tidal coast point: a fixed-size tile of
// land + seafloor elevation (NOAA NCEI DEM mosaic, CUDEM 1/9" first, any
// NAVD88 coastal DEM for gaps), aerial imagery (USGS NAIP, else the USGS
// imagery basemap) and the tide datums that tie the two to the tide curve.
// Tiles snap to a 0.005° grid so nearby picks share cached tiles.

import type { Datums } from '@/sim/types';
import { BUOYS, GAUGES, STATIONS, isGauge, stationById } from './catalog';
import { approxMhhw, stationDatums } from './coops';
import { nearest } from './geo';
import { FetchError, getJSON } from './net';
import { tideWindow } from './tides';
import { SCENE } from './grid';

export { SCENE };
export { DEM_TILE_PX, demTile, fillGaps, gridTile, sceneElevation, sceneImagery, sceneTile, type Tile } from './elevation';
import { sceneTile, type Tile } from './elevation';

const MAX_STATION_KM = 60;
const MAX_BUOY_KM = 120;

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
