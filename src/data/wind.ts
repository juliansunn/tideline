// Wind measured now near a spot: the nearest NWS observation station with a
// fresh reading, or failing that a nearby buoy's anemometer. Forecast wind
// (Open-Meteo) is smooth and often hours off on sea breezes and offshore
// mornings, which is what decides whether surf is clean or blown out.

import type { WindObs } from '@/sim/types';
import { getJSON, getText } from './net';
import { parseNdbcWind } from './ndbc';

const MAX_KM = 30;
const MAX_AGE_S = 2 * 3600;

const km = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const D = Math.PI / 180, a = Math.sin(((lat2 - lat1) * D) / 2) ** 2 + Math.cos(lat1 * D) * Math.cos(lat2 * D) * Math.sin(((lon2 - lon1) * D) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
};

type Feature = { geometry: { coordinates: [number, number] }; properties: { stationIdentifier: string; name: string } };
type Obs = { properties: { timestamp: string; windSpeed: { value: number | null; unitCode: string }; windDirection: { value: number | null } } };

/** An NWS observation in m/s (they report km/h, sometimes m/s or knots). */
export function nwsWind(o: Obs): { ms: number; from: number | null; observed: number } | null {
  const p = o.properties, v = p.windSpeed?.value;
  if (v == null) return null;
  const unit = p.windSpeed.unitCode ?? '';
  const ms = unit.endsWith('km_h-1') ? v / 3.6 : unit.endsWith('kn') ? v * 0.5144 : v;
  return { ms, from: ms < 0.3 ? null : p.windDirection?.value ?? null, observed: Date.parse(p.timestamp) / 1000 };
}

async function fromNws(lat: number, lon: number): Promise<WindObs | null> {
  const pt = (await getJSON(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, { retries: 1 })) as { properties: { observationStations: string } };
  const list = (await getJSON(pt.properties.observationStations, { retries: 1 })) as { features: Feature[] };
  const near = list.features
    .map((f) => ({ id: f.properties.stationIdentifier, name: f.properties.name, d: km(lat, lon, f.geometry.coordinates[1], f.geometry.coordinates[0]) }))
    .filter((s) => s.d <= MAX_KM)
    .sort((a, b) => a.d - b.d)
    .slice(0, 4);
  const now = Date.now() / 1000;
  const got = await Promise.all(near.map((s) =>
    getJSON(`https://api.weather.gov/stations/${s.id}/observations/latest`, { retries: 0, timeoutMs: 8000 }).then((o) => nwsWind(o as Obs)).catch(() => null)));
  for (let i = 0; i < near.length; i++) {
    const w = got[i];
    if (w && now - w.observed < MAX_AGE_S) return { ...w, source: `${near[i].name} (${near[i].id})`, distanceKm: Math.round(near[i].d * 10) / 10 };
  }
  return null;
}

async function fromBuoys(buoys: Array<{ id: string; distanceKm: number }>): Promise<WindObs | null> {
  const now = Date.now() / 1000;
  for (const b of buoys) {
    const w = parseNdbcWind(await getText(`https://www.ndbc.noaa.gov/data/realtime2/${b.id}.txt`, { retries: 0 }).catch(() => ''));
    if (w && now - w.observed < MAX_AGE_S) return { ...w, source: `buoy ${b.id}`, distanceKm: Math.round(b.distanceKm) };
  }
  return null;
}

/** Live wind near (lat, lon), or null. Never throws. */
export async function latestWind(lat: number, lon: number, buoys: Array<{ id: string; distanceKm: number }>): Promise<WindObs | null> {
  return (await fromNws(lat, lon).catch(() => null)) ?? (await fromBuoys(buoys).catch(() => null));
}
