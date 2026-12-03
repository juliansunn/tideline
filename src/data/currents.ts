// Surface ocean currents from the US HF-radar network (NOAA IOOS, via the
// CoastWatch ERDDAP server): hourly, ~6 km grids out to ~150 km offshore.
// One request per region returns the whole grid: every 6 km cell on the
// West Coast, about one per 10 km elsewhere (flow particles in explore mode).
import { getJSON } from './net';

const ERDDAP = 'https://coastwatch.pfeg.noaa.gov/erddap/griddap';
type Region = { id: string; lat: [number, number]; lon: [number, number]; lon360: boolean; stride: number; fallback?: Region };
const REGIONS: Region[] = [
  // West Coast: the 6 km grid, or every 3rd cell of the 2 km one while the
  // 6 km dataset is away (ERDDAP drops datasets for a while when reloading).
  { id: 'ucsdHfrW6', lat: [30.25, 49.99], lon: [-130.36, -115.81], lon360: false, stride: 1,
    fallback: { id: 'ucsdHfrW2', lat: [30.25, 49.99], lon: [-130.36, -115.81], lon360: false, stride: 3 } },
  // East Coast + Gulf: the 2 km grid (the 6 km one isn't always served), every 5th cell.
  { id: 'ucsdHfrE2', lat: [21.7, 46.49], lon: [-97.88, -57.2], lon360: false, stride: 5 },
  { id: 'ucsdHfrP6_Lon0360', lat: [14.5, 21.99], lon: [289.5, 298.97], lon360: true, stride: 3 },
];

/** A regular grid, row-major from lat0 (south) going north. Only cells with
 *  data are listed: cells = [index, u, v, index, u, v, …], u/v in cm/s. */
export type CurrentGrid = { lat0: number; dlat: number; nlat: number; lon0: number; dlon: number; nlon: number; time: string; cells: number[] };

type Table = { table: { columnNames: string[]; rows: Array<[string, number, number, number | null, number | null]> } };

async function region(r: Region): Promise<CurrentGrid | null> {
  const ax = `[(last-1)][(${r.lat[0]}):${r.stride}:(${r.lat[1]})][(${r.lon[0]}):${r.stride}:(${r.lon[1]})]`;
  const body = (await getJSON(`${ERDDAP}/${r.id}.json?water_u${ax},water_v${ax}`, { timeoutMs: 60000, retries: 1 })) as Table;
  const rows = body.table.rows;
  if (!rows.length) return null;
  const lats = [...new Set(rows.map((x) => x[1]))].sort((a, b) => a - b);
  const lons = [...new Set(rows.map((x) => x[2]))].sort((a, b) => a - b);
  const nlat = lats.length, nlon = lons.length;
  const cells: number[] = [];
  const li = new Map(lats.map((x, i) => [x, i])), oi = new Map(lons.map((x, i) => [x, i]));
  for (const [, la, lo, uu, vv] of rows) {
    if (uu == null || vv == null || !Number.isFinite(uu) || !Number.isFinite(vv)) continue;
    cells.push(li.get(la)! * nlon + oi.get(lo)!, Math.round(uu * 100), Math.round(vv * 100));
  }
  const shift = r.lon360 ? -360 : 0;
  return {
    lat0: lats[0], dlat: nlat > 1 ? (lats[nlat - 1] - lats[0]) / (nlat - 1) : 1, nlat,
    lon0: lons[0] + shift, dlon: nlon > 1 ? (lons[nlon - 1] - lons[0]) / (nlon - 1) : 1, nlon,
    time: rows[0][0], cells,
  };
}

export async function currents(): Promise<{ grids: CurrentGrid[]; errors: string[] }> {
  const res = await Promise.allSettled(REGIONS.map((r) => region(r).catch((e) => (r.fallback ? region(r.fallback) : Promise.reject(e)))));
  const grids: CurrentGrid[] = [];
  const errors: string[] = [];
  res.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value) grids.push(r.value);
    else errors.push(REGIONS[i].id);
  });
  return { grids, errors };
}
