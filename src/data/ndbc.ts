// Wave buoys: NDBC realtime2 standard meteorological files (CDIP buoys are
// published there under their NDBC ids).

import type { BuoyReading } from '@/sim/types';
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

/** First buoy in the list with a recent wave height and period. */
export async function latestWaves(buoys: string[]): Promise<BuoyReading> {
  const errors: string[] = [];
  for (const buoy of buoys) {
    try {
      const obs = parseNdbc(await getText(`${NDBC_URL}${buoy}.txt`));
      if (obs?.period) return { buoy, ...obs };
      errors.push(`${buoy}: no recent wave reading`);
    } catch (err) {
      if (!(err instanceof FetchError)) throw err;
      errors.push(`${buoy}: ${err.message}`);
    }
  }
  throw new FetchError(errors.join('; ') || 'No buoys configured');
}
