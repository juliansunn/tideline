// Weather over the area, not just the spot: Open-Meteo's forecast (the
// best model per place: HRRR / ICON-D2 / GFS blends) at a 5 x 5 grid of
// points 0.25 degrees apart (~110 km across), in one request. Low, mid and
// high cloud cover and precipitation per hour drive the cloud deck and rain
// (src/sim/weatherField.ts). Packed as bytes: about 7 kB of numbers for
// three days, cached at the CDN for half an hour.

import { getJSON } from './net';

/** Points per side, and their spacing (degrees). */
export const GRID_N = 5;
export const GRID_STEP = 0.25;
/** Centres are snapped to this (degrees), so nearby requests share one CDN entry. */
export const GRID_SNAP = 0.25;

export type WeatherGrid = {
  /** south-west point (degrees) */
  lat0: number; lon0: number;
  step: number; n: number;
  /** unix seconds of each hour */
  times: number[];
  /** per hour, n*n points row-major from the south-west, 4 bytes each:
   *  low, mid, high cloud cover (%) and precipitation (0.1 mm/h, capped at 25.5 mm/h) */
  data: number[][];
};

const VARS = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'precipitation'] as const;
type Point = { hourly: Record<string, Array<number | null>> & { time: number[] } };

export const snapCentre = (x: number) => Math.round(x / GRID_SNAP) * GRID_SNAP;

export function gridPoints(lat: number, lon: number) {
  const h = (GRID_N - 1) / 2;
  const lat0 = +(lat - h * GRID_STEP).toFixed(4), lon0 = +(lon - h * GRID_STEP).toFixed(4);
  const lats: number[] = [], lons: number[] = [];
  for (let j = 0; j < GRID_N; j++) for (let i = 0; i < GRID_N; i++) { lats.push(+(lat0 + j * GRID_STEP).toFixed(4)); lons.push(+(lon0 + i * GRID_STEP).toFixed(4)); }
  return { lat0, lon0, lats, lons };
}

/** Open-Meteo's multi-location answer (an array, in request order) → a WeatherGrid. */
export function packGrid(lat0: number, lon0: number, points: Point[]): WeatherGrid {
  const times = points[0]?.hourly.time ?? [];
  const clamp = (v: number | null | undefined, k: number) => Math.max(0, Math.min(255, Math.round((v ?? 0) * k)));
  const data = times.map((_, t) => {
    const row: number[] = [];
    for (const p of points) {
      const at = (v: string) => p.hourly[v]?.[t] ?? 0;
      row.push(clamp(at(VARS[0]), 1), clamp(at(VARS[1]), 1), clamp(at(VARS[2]), 1), clamp(at(VARS[3]), 10));
    }
    return row;
  });
  return { lat0, lon0, step: GRID_STEP, n: GRID_N, times, data };
}

export async function weatherGrid(lat: number, lon: number): Promise<WeatherGrid> {
  const { lat0, lon0, lats, lons } = gridPoints(lat, lon);
  const params = new URLSearchParams({
    latitude: lats.join(','), longitude: lons.join(','), hourly: VARS.join(','),
    past_days: '1', forecast_days: '2', timeformat: 'unixtime',
  });
  const body = await getJSON(`https://api.open-meteo.com/v1/forecast?${params}`, { retries: 1, timeoutMs: 12000 });
  return packGrid(lat0, lon0, (Array.isArray(body) ? body : [body]) as Point[]);
}
