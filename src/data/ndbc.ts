// Wave buoys: NDBC realtime2 standard meteorological files (CDIP buoys are
// published there under their NDBC ids).

import type { BuoyReading, Partition } from '@/sim/types';
import { FetchError, getText } from './net';

const NDBC_URL = 'https://www.ndbc.noaa.gov/data/realtime2/';

const num = (v: string | undefined): number | null => {
  if (v === undefined || v === 'MM' || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Most recent row with a wave height, or null. */
export function parseNdbc(text: string): Omit<BuoyReading, 'buoy'> | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length || !lines[0].startsWith('#')) throw new FetchError('Unexpected NDBC file format');
  const header = lines[0].replace(/^#+/, '').trim().split(/\s+/);
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    const cells = line.trim().split(/\s+/);
    if (cells.length < header.length) continue;
    const row = Object.fromEntries(header.map((k, i) => [k, cells[i]]));
    const hs = num(row.WVHT);
    if (hs === null) continue;
    const observed = Date.UTC(+row.YY, +row.MM - 1, +row.DD, +row.hh, +row.mm) / 1000;
    return {
      observed,
      hs,
      period: num(row.DPD) || num(row.APD),
      direction: num(row.MWD),
      water_temp_c: num(row.WTMP),
      wind_speed: num(row.WSPD),
      wind_dir: num(row.WDIR),
    };
  }
  return null;
}

/** Most recent row with a wind reading (wave-only rows have none), or null. */
export function parseNdbcWind(text: string): { observed: number; ms: number; from: number | null } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length || !lines[0].startsWith('#')) return null;
  const header = lines[0].replace(/^#+/, '').trim().split(/\s+/);
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    const cells = line.trim().split(/\s+/);
    if (cells.length < header.length) continue;
    const row = Object.fromEntries(header.map((k, i) => [k, cells[i]]));
    const ms = num(row.WSPD);
    if (ms === null) continue;
    return { observed: Date.UTC(+row.YY, +row.MM - 1, +row.DD, +row.hh, +row.mm) / 1000, ms, from: ms < 0.3 ? null : num(row.WDIR) };
  }
  return null;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const bearing = (v: string | undefined): number | null => {
  const n = num(v);
  if (n !== null) return n;
  const i = COMPASS.indexOf(v ?? '');
  return i < 0 ? null : i * 22.5;
};

/** Most recent row of a spectral summary (.spec): swell and wind sea apart. */
export function parseSpec(text: string): { observed: number; swell: Partition | null; wind_sea: Partition | null } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length || !lines[0].startsWith('#')) return null;
  const header = lines[0].replace(/^#+/, '').trim().split(/\s+/);
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    const cells = line.trim().split(/\s+/);
    if (cells.length < header.length) continue;
    const row = Object.fromEntries(header.map((k, i) => [k, cells[i]]));
    const part = (h: string, p: string, d: string): Partition | null => {
      const H = num(row[h]), P = num(row[p]), D = bearing(row[d]);
      return H !== null && P !== null && D !== null && H > 0.05 && P > 1 ? { h: H, period: P, from: D } : null;
    };
    const swell = part('SwH', 'SwP', 'SwD'), wind_sea = part('WWH', 'WWP', 'WWD');
    if (!swell && !wind_sea) continue;
    return { observed: Date.UTC(+row.YY, +row.MM - 1, +row.DD, +row.hh, +row.mm) / 1000, swell, wind_sea };
  }
  return null;
}

/** First buoy in the list with a recent wave height and period (with its swell
 *  and wind sea apart, when it publishes a spectral summary). */
export async function latestWaves(buoys: string[]): Promise<BuoyReading> {
  const errors: string[] = [];
  for (const buoy of buoys) {
    try {
      const [obs, spec] = await Promise.all([
        getText(`${NDBC_URL}${buoy}.txt`).then(parseNdbc),
        getText(`${NDBC_URL}${buoy}.spec`, { retries: 0 }).then(parseSpec).catch(() => null),
      ]);
      // The spectral summary only counts if it's from about the same time.
      const parts = spec && obs && Math.abs(spec.observed - obs.observed) < 3 * 3600 ? { swell: spec.swell, wind_sea: spec.wind_sea } : {};
      if (obs?.period) return { buoy, ...obs, ...parts };
      errors.push(`${buoy}: no recent wave reading`);
    } catch (err) {
      if (!(err instanceof FetchError)) throw err;
      errors.push(`${buoy}: ${err.message}`);
    }
  }
  throw new FetchError(errors.join('; ') || 'No buoys configured');
}
