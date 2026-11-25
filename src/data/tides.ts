// NOAA CO-OPS tide predictions.
//
// Harmonic stations publish a 6-minute curve. Subordinate stations such as
// Santa Cruz only publish the high and low turning points, so we join those
// with a half cosine, the standard way tide tables are read between turns.

import type { TidePoint, TideTurn, TideWindow } from '@/sim/types';
import { FetchError, getJSON } from './net';

const NOAA_URL = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';

type NoaaRow = { t: string; v: string; type?: string };
type Parsed = { t: number; h: number; kind?: 'H' | 'L' };

const parseGmt = (s: string) => Date.parse(s.replace(' ', 'T') + ':00Z') / 1000;

/** NOAA JSON -> rows sorted by time. Throws on NOAA errors. */
export function parsePredictions(payload: unknown): Parsed[] {
  const body = payload as { error?: { message?: string }; predictions?: NoaaRow[] };
  if (body?.error) throw new FetchError(String(body.error.message ?? 'NOAA returned an error').slice(0, 200));
  const rows = body?.predictions;
  if (!Array.isArray(rows) || rows.length < 2) throw new FetchError('NOAA returned no predictions');
  return rows
    .map((row) => {
      const item: Parsed = { t: parseGmt(row.t), h: Number(row.v) };
      if (row.type === 'H' || row.type === 'L') item.kind = row.type;
      return item;
    })
    .sort((a, b) => a.t - b.t);
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replaceAll('-', '');

async function fetchPredictions(station: string, start: Date, end: Date, interval: 'hilo' | '6') {
  const params = new URLSearchParams({
    product: 'predictions',
    application: 'tideline',
    station,
    begin_date: ymd(start),
    end_date: ymd(end),
    datum: 'MLLW',
    time_zone: 'gmt',
    units: 'metric',
    interval,
    format: 'json',
  });
  return parsePredictions(await getJSON(`${NOAA_URL}?${params}`));
}

export function heightBetweenTurns(turns: TideTurn[], t: number): number | null {
  if (turns.length < 2 || t < turns[0].t || t > turns[turns.length - 1].t) return null;
  let lo = 0;
  let hi = turns.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (turns[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = turns[lo];
  const b = turns[hi];
  if (t === a.t || b.t === a.t) return a.h;
  if (t === b.t) return b.h;
  const f = (t - a.t) / (b.t - a.t);
  return a.h + ((b.h - a.h) * (1 - Math.cos(Math.PI * f))) / 2;
}

export function curveFromTurns(turns: TideTurn[], stepS = 360): TidePoint[] {
  if (turns.length < 2) return [];
  const out: TidePoint[] = [];
  for (let t = turns[0].t; t <= turns[turns.length - 1].t; t += stepS) {
    out.push({ t, h: Math.round(heightBetweenTurns(turns, t)! * 1e4) / 1e4 });
  }
  return out;
}

/** Turning points plus a 6-minute curve covering [now - before, now + after]. */
export async function tideWindow(station: string, now = new Date(), beforeH = 24, afterH = 96): Promise<TideWindow> {
  const start = new Date(now.getTime() - (beforeH + 24) * 3600e3);
  const end = new Date(now.getTime() + (afterH + 24) * 3600e3);
  const hilo = await fetchPredictions(station, start, end, 'hilo');
  const turns: TideTurn[] = hilo.map((r) => ({ t: r.t, h: r.h, kind: r.kind ?? '' }));
  let curve: TidePoint[];
  let method: string;
  try {
    curve = (await fetchPredictions(station, start, end, '6')).map(({ t, h }) => ({ t, h }));
    method = 'NOAA 6-minute predictions';
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    curve = curveFromTurns(turns);
    method = 'NOAA high/low predictions, cosine-interpolated';
  }
  const lo = now.getTime() / 1000 - beforeH * 3600;
  const hi = now.getTime() / 1000 + afterH * 3600;
  return {
    station,
    datum: 'MLLW',
    units: 'm',
    method,
    start: lo,
    end: hi,
    turns: turns.filter((x) => lo - 86400 <= x.t && x.t <= hi + 86400),
    curve: curve.filter((p) => lo - 3600 <= p.t && p.t <= hi + 3600),
  };
}
