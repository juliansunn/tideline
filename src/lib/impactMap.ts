// Builds the coast impact layers for the national map: coast segments coloured
// by surf, tidepool stations coloured by the day's lowest daylight low, and
// NWS coastal alerts painted onto the shore. Data comes from /catalog/coast.json
// and the /api/coast/* routes.

import type * as GeoJSON from 'geojson';
import { h0FromBreaking, parseCoast, readSurf, SURF_STOPS, TIDEPOOL_STOPS, type CoastFile, type CoastPoint, type SurfData } from '../data/impact';
import { stockdon } from '../sim/physics';
import type { Turn } from './tidePredict';
import type { CoastAlert } from '../data/coastAlerts';
import { sunPosition } from '../sim/sky';

export type { CoastPoint, SurfData, Turn, CoastAlert };
export type CoastTides = { generated: number; stations: Array<{ id: string; name: string; state: string; lat: number; lon: number }>; turns: Turn[][] };
export const FT = 0.3048;

let coastP: Promise<{ points: CoastPoint[]; file: CoastFile }> | null = null;
export const loadCoast = () =>
  (coastP ??= fetch('/catalog/coast.json').then((r) => r.json()).then((file: CoastFile) => ({ points: parseCoast(file), file })));
export const loadSurf = () => fetch('/api/coast/surf').then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('surf ' + r.status)))).then(readSurf);
export const loadAlerts = () => fetch('/api/coast/alerts').then((r) => r.json() as Promise<{ alerts: CoastAlert[] }>);

const KM = 111.32;
function km(a: CoastPoint, b: CoastPoint) {
  return Math.hypot((b.lon - a.lon) * KM * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * KM);
}

/** One short line per sample, from halfway to its neighbours, id = sample index. */
export function coastSegments(points: CoastPoint[]): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  const mid = (a: CoastPoint, b: CoastPoint) => [(a.lon + b.lon) / 2, (a.lat + b.lat) / 2];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const prev = i > 0 && !p.start && km(points[i - 1], p) < 12 ? points[i - 1] : null;
    const next = i + 1 < points.length && !points[i + 1].start && km(p, points[i + 1]) < 12 ? points[i + 1] : null;
    const coords = [prev ? mid(prev, p) : [p.lon, p.lat], [p.lon, p.lat], next ? mid(p, next) : [p.lon, p.lat]];
    if (!prev && !next) coords[2] = [p.lon + 0.01 * Math.sin(((p.normal + 90) * Math.PI) / 180), p.lat + 0.01 * Math.cos(((p.normal + 90) * Math.PI) / 180)];
    features.push({ type: 'Feature', id: i, geometry: { type: 'LineString', coordinates: coords }, properties: {} });
  }
  return { type: 'FeatureCollection', features };
}

export function tideStationPoints(t: CoastTides): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: t.stations.map(({ id, name, state, lat, lon }, i) => ({ type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { id, name, state } })),
  };
}

const stops = (s: Array<[number, string]>) => s.flatMap(([v, c]) => [v, c]);
/** feature-state v: surf feet (-1 no data). */
export const surfColor = ['case', ['<', ['coalesce', ['feature-state', 'v'], -1], 0], '#24303b', ['interpolate', ['linear'], ['feature-state', 'v'], ...stops(SURF_STOPS)]];
/** Wave runup scale (ft above the tide) for the storm view. */
export const RUNUP_STOPS: Array<[number, string]> = [[0, '#2a3946'], [4, '#2f5d73'], [8, '#4c9bb0'], [12, '#9fd6df'], [18, '#f2fbfc']];
/** feature-state a: alert rank 1-4; otherwise r: local wave runup (ft). */
export const stormColor = ['case',
  ['>=', ['coalesce', ['feature-state', 'a'], 0], 4], '#d63fd0',
  ['>=', ['coalesce', ['feature-state', 'a'], 0], 3], '#ef4b3f',
  ['>=', ['coalesce', ['feature-state', 'a'], 0], 2], '#f39237',
  ['>=', ['coalesce', ['feature-state', 'a'], 0], 1], '#e8c547',
  ['interpolate', ['linear'], ['coalesce', ['feature-state', 'r'], 0], ...stops(RUNUP_STOPS)]];
export const RUNUP_KEY = RUNUP_STOPS;
export const tidepoolColor = ['interpolate', ['linear'], ['coalesce', ['feature-state', 'low'], 9], ...stops(TIDEPOOL_STOPS)];

export const SURF_KEY = SURF_STOPS;
export const TIDEPOOL_KEY = TIDEPOOL_STOPS;
export const STORM_KEY: Array<[string, string]> = [['#d63fd0', 'Surge / hurricane'], ['#ef4b3f', 'Warning'], ['#f39237', 'Watch / advisory'], ['#e8c547', 'Statement']];

/** Surf in feet at a step, or -1 for no data. */
export const surfFt = (s: SurfData, step: number, i: number) => {
  const v = s.heights[step * s.header.points + i];
  return v === 255 ? -1 : v / 10 / FT;
};

/** Max surf over steps [a, b). */
export function maxSurfFt(s: SurfData, a: number, b: number, i: number) {
  let m = -1;
  for (let k = Math.max(0, a); k < Math.min(b, s.header.steps); k++) m = Math.max(m, surfFt(s, k, i));
  return m;
}

/** Beach slope assumed for coast-wide runup (no per-beach survey): a
 *  moderate sandy foreshore. Steeper beaches run up higher. */
export const COAST_SLOPE = 0.06;

/** Wave runup (ft above the still water, Stockdon R2%) on this stretch of
 *  shore at a step: from its own surf height and the dominant period, so
 *  exposed shore runs higher than sheltered. -1 for no data. */
export function runupFt(s: SurfData, step: number, i: number) {
  const ft = surfFt(s, step, i);
  const period = s.period[step * s.header.nodes + s.node[i]];
  if (ft < 0 || !period) return -1;
  return stockdon(h0FromBreaking(ft * FT, period), period, COAST_SLOPE).r2 / FT;
}

/** Max runup over steps [a, b). */
export function maxRunupFt(s: SurfData, a: number, b: number, i: number) {
  let m = -1;
  for (let k = Math.max(0, a); k < Math.min(b, s.header.steps); k++) m = Math.max(m, runupFt(s, k, i));
  return m;
}

/** A surf report style range: 4.6 ft -> "3–5 ft". */
export function surfRange(ft: number) {
  if (ft < 0) return 'No data';
  if (ft < 1) return 'Flat';
  if (ft < 2) return '1–2 ft';
  const hi = Math.round(ft * 1.1);
  return `${Math.max(1, Math.round(ft * 0.75))}–${hi} ft`;
}

const localDay = (t: number) => new Date(t * 1000).toDateString();

/** Tide height (ft) between turns, half-cosine like a tide table. */
function heightAt(turns: Turn[], t: number): number | null {
  for (let k = 0; k + 1 < turns.length; k++) {
    const a = turns[k], b = turns[k + 1];
    if (a[0] <= t && t <= b[0]) {
      const f = (t - a[0]) / (b[0] - a[0]);
      return (a[1] + ((b[1] - a[1]) * (1 - Math.cos(Math.PI * f))) / 2) / 100;
    }
  }
  return null;
}

export type DayLow = { t: number; ft: number; low: Turn | null };
/** Lowest water while it is light (sun above -3°) on the local day holding
 *  `t`, plus that day's lowest low whether or not it is in daylight. */
export function daylightLow(turns: Turn[], t: number, lat: number, lon: number): DayLow | null {
  if (turns.length < 2) return null;
  const d = new Date(t * 1000);
  d.setHours(0, 0, 0, 0);
  const start = d.getTime() / 1000;
  let best: DayLow | null = null;
  for (let s = start; s < start + 86400; s += 900) {
    if (sunPosition(s, lat, lon).alt <= -3) continue;
    const h = heightAt(turns, s);
    if (h !== null && (!best || h < best.ft)) best = { t: s, ft: h, low: null };
  }
  if (!best) return null;
  const day = localDay(t);
  for (const x of turns) if (x[2] === 0 && localDay(x[0]) === day && (!best.low || x[1] < best.low[1])) best.low = x;
  return best;
}
