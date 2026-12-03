// One bundle per spot: tide, water level, waves (model + nearest buoy),
// weather, alerts and moon, each fetched independently so one slow or failing
// source never blanks the rest.

import type { BuoyReading, Datums, TidePoint, TideWindow } from '@/sim/types';
import { moonName, moonPhase, tideCycle } from '@/sim/astro';
import { BUOYS, GAUGES, STATIONS, isGauge, stationById } from './catalog';
import { approxMhhw, observedWaterLevel, stationDatums } from './coops';
import { nearest } from './geo';
import { latestWaves } from './ndbc';
import { alerts, type Alert } from './nws';
import { marine, weather, type Marine, type Weather } from './openmeteo';
import { tideWindow } from './tides';

const MAX_TIDE_KM = 150;
const MAX_BUOY_KM = 150;

export type TideInfo = {
  station: { id: string; name: string; state: string; type: 'R' | 'S'; distanceKm: number; lat: number; lon: number };
  window: TideWindow;
  datums: Datums;
  datumSource: 'station' | 'reference' | 'approximate';
  observed: TidePoint[] | null;
};

export type LakeLevel = {
  gauge: { id: string; name: string; distanceKm: number };
  datum: 'LWD';
  observed: TidePoint[];
};

export type Conditions = {
  spot: { lat: number; lon: number; tz: string };
  tide: TideInfo | null;
  lake: LakeLevel | null;
  marine: Marine | null;
  buoy: (BuoyReading & { name: string; distanceKm: number }) | null;
  weather: Weather | null;
  alerts: Alert[];
  moon: { phase: number; name: string; cycle: 'spring' | 'neap' | null };
  errors: Record<string, string>;
  generatedAt: number;
};

async function tideFor(lat: number, lon: number): Promise<TideInfo | null> {
  const [s] = nearest(STATIONS, lat, lon);
  if (!s || s.distanceKm > MAX_TIDE_KM) return null;
  const window = await tideWindow(s.id, new Date(), 12, 168);
  let datums: Datums | null = null;
  let datumSource: TideInfo['datumSource'] = 'approximate';
  if (isGauge(s.id)) {
    datums = await stationDatums(s.id).catch(() => null);
    if (datums) datumSource = 'station';
  }
  if (!datums && s.ref && isGauge(s.ref) && stationById(s.ref)) {
    // A subordinate station's range differs from its reference, so only borrow MHHW's ratio to the range.
    const ref = await stationDatums(s.ref).catch(() => null);
    if (ref) {
      const mhhw = approxMhhw(window.turns);
      datums = { mhhw, mhw: mhhw * (ref.mhw / ref.mhhw), msl: mhhw * (ref.msl / ref.mhhw), mlw: mhhw * (ref.mlw / ref.mhhw), navd88: NaN };
      datumSource = 'reference';
    }
  }
  if (!datums) {
    const mhhw = approxMhhw(window.turns);
    datums = { mhhw, mhw: mhhw * 0.9, msl: mhhw / 2, mlw: mhhw * 0.15, navd88: NaN };
  }
  const observed = isGauge(s.id) ? await observedWaterLevel(s.id, 48).catch(() => null) : null;
  return {
    station: { id: s.id, name: s.name, state: s.state, type: s.type, distanceKm: s.distanceKm, lat: s.lat, lon: s.lon },
    window, datums, datumSource, observed,
  };
}

async function lakeFor(lat: number, lon: number): Promise<LakeLevel | null> {
  const [g] = nearest(GAUGES.filter((x) => x.greatLakes), lat, lon);
  if (!g || g.distanceKm > MAX_TIDE_KM) return null;
  const [s] = nearest(STATIONS, lat, lon);
  if (s && s.distanceKm < g.distanceKm) return null; // salt water is closer: tides apply
  return { gauge: { id: g.id, name: g.name, distanceKm: g.distanceKm }, datum: 'LWD', observed: await observedWaterLevel(g.id, 72, 'LWD') };
}

async function buoyFor(lat: number, lon: number) {
  const candidates = nearest(BUOYS, lat, lon, 3).filter((b) => b.distanceKm <= MAX_BUOY_KM);
  for (const b of candidates) {
    try {
      const reading = await latestWaves([b.id]);
      if (Date.now() / 1000 - reading.observed < 6 * 3600) return { ...reading, name: b.name, distanceKm: b.distanceKm };
    } catch {
      // try the next buoy
    }
  }
  return null;
}

export async function conditions(lat: number, lon: number): Promise<Conditions> {
  const errors: Record<string, string> = {};
  const settle = async <T>(name: string, p: Promise<T>, fallback: T): Promise<T> => {
    try {
      return await p;
    } catch (err) {
      errors[name] = err instanceof Error ? err.message : String(err);
      return fallback;
    }
  };
  const [lake, tide, m, buoy, wx, al] = await Promise.all([
    settle('lake', lakeFor(lat, lon), null),
    settle('tide', tideFor(lat, lon), null),
    settle('marine', marine(lat, lon), null),
    settle('buoy', buoyFor(lat, lon), null),
    settle('weather', weather(lat, lon), null),
    settle('alerts', alerts(lat, lon), [] as Alert[]),
  ]);
  const now = Date.now() / 1000;
  const phase = moonPhase(now);
  return {
    spot: { lat, lon, tz: wx?.tz ?? 'UTC' },
    tide: lake ? null : tide,
    lake,
    marine: m && m.hourly.some((h) => h.sea.h !== null) ? m : null,
    buoy,
    weather: wx,
    alerts: al,
    moon: { phase, name: moonName(phase), cycle: tideCycle(phase) },
    errors,
    generatedAt: now,
  };
}
