// Static catalogs built by scripts/build-catalog.ts. Shared by the server
// (nearest-station lookups) and the client (map and search).

import stationsFile from '../../public/catalog/stations.json';
import gaugesFile from '../../public/catalog/gauges.json';
import buoysFile from '../../public/catalog/buoys.json';

export type Station = { id: string; name: string; state: string; lat: number; lon: number; type: 'R' | 'S'; ref: string };
export type Gauge = { id: string; name: string; state: string; lat: number; lon: number; greatLakes: boolean };
export type Buoy = { id: string; name: string; lat: number; lon: number };

type Rows = { rows: unknown[][] };

export const STATIONS: Station[] = (stationsFile as Rows).rows.map(([id, name, state, lat, lon, type, ref]) =>
  ({ id, name, state, lat, lon, type, ref }) as Station);
export const GAUGES: Gauge[] = (gaugesFile as Rows).rows.map(([id, name, state, lat, lon, gl]) =>
  ({ id, name, state, lat, lon, greatLakes: gl === 1 }) as Gauge);
export const BUOYS: Buoy[] = (buoysFile as Rows).rows.map(([id, name, lat, lon]) => ({ id, name, lat, lon }) as Buoy);

const gaugeIds = new Set(GAUGES.map((g) => g.id));
export const isGauge = (id: string) => gaugeIds.has(id);
export const stationById = (id: string) => STATIONS.find((s) => s.id === id) ?? null;
