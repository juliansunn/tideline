// NOAA CO-OPS: datums and observed water levels.

import type { Datums, TidePoint } from '@/sim/types';
import { FetchError, getJSON } from './net';

const FT = 0.3048;
const DATAGETTER = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';

/** Datums in metres above MLLW, or null if the station has none published. */
export async function stationDatums(id: string): Promise<Datums | null> {
  const body = (await getJSON(`https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/${id}/datums.json`, { retries: 1 })) as {
    units?: string;
    datums?: Array<{ name: string; value: number | null }>;
  };
  const list = body.datums ?? [];
  const scale = body.units === 'feet' ? FT : 1;
  const v = (name: string) => {
    const d = list.find((x) => x.name === name);
    return d && d.value !== null && Number.isFinite(d.value) ? d.value * scale : null;
  };
  const mllw = v('MLLW');
  const mhhw = v('MHHW');
  if (mllw === null || mhhw === null) return null;
  const rel = (name: string, fallback: number) => {
    const x = v(name);
    return x === null ? fallback : x - mllw;
  };
  return {
    mhhw: mhhw - mllw,
    mhw: rel('MHW', mhhw - mllw),
    msl: rel('MSL', (mhhw - mllw) / 2),
    mlw: rel('MLW', 0),
    navd88: rel('NAVD88', NaN),
  };
}

/** Observed water level (6-min) over the last `hours`, metres above `datum`. */
export async function observedWaterLevel(id: string, hours = 48, datum: 'MLLW' | 'LWD' | 'IGLD' = 'MLLW'): Promise<TidePoint[]> {
  const params = new URLSearchParams({
    product: 'water_level', application: 'tideline', station: id, range: String(hours),
    datum, units: 'metric', time_zone: 'gmt', format: 'json',
  });
  const body = (await getJSON(`${DATAGETTER}?${params}`, { retries: 1 })) as { error?: { message?: string }; data?: Array<{ t: string; v: string }> };
  if (body.error || !body.data) throw new FetchError(body.error?.message ?? 'No water level data');
  return body.data
    .filter((r) => r.v !== '')
    .map((r) => ({ t: Date.parse(r.t.replace(' ', 'T') + ':00Z') / 1000, h: Number(r.v) }));
}

/** Rough MHHW from predicted turns: the mean of each day's higher high. Used when no datum sheet exists. */
export function approxMhhw(turns: Array<{ t: number; h: number; kind: string }>): number {
  const byDay = new Map<number, number>();
  for (const t of turns) {
    if (t.kind !== 'H') continue;
    const day = Math.floor(t.t / 86400);
    byDay.set(day, Math.max(byDay.get(day) ?? -Infinity, t.h));
  }
  const highs = [...byDay.values()];
  return highs.length ? highs.reduce((a, b) => a + b, 0) / highs.length : Math.max(...turns.map((t) => t.h), 1);
}
