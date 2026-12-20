// Active NWS coastal hazard alerts, mapped onto the coast samples they cover.

import { parseCoast, type CoastFile } from './impact';
import { getJSON } from './net';

// Loaded on first use: the browser imports this module for storm alerts
// (stormAlertsNear) and shouldn't pull the coast catalogue along.
let coastPoints: Promise<ReturnType<typeof parseCoast>> | null = null;
const points = () => (coastPoints ??= import('../../public/catalog/coast.json').then((m) => parseCoast((m.default ?? m) as unknown as CoastFile)));

export const COASTAL_EVENTS = [
  'Storm Surge Warning', 'Storm Surge Watch', 'Hurricane Warning', 'Hurricane Watch', 'Tropical Storm Warning', 'Tropical Storm Watch',
  'Coastal Flood Warning', 'Coastal Flood Watch', 'Coastal Flood Advisory', 'Coastal Flood Statement',
  'High Surf Warning', 'High Surf Advisory', 'Beach Hazards Statement', 'Rip Current Statement', 'Lakeshore Flood Warning',
];
/** Higher = more severe; drives the colour on the map. */
export const eventRank = (e: string) => (/Surge|Hurricane/.test(e) ? 4 : /Warning/.test(e) ? 3 : /Watch|Advisory/.test(e) ? 2 : 1);

export type CoastAlert = { event: string; headline: string; ends: string | null; url: string; rank: number; points: number[] };

type Geom = { type: string; coordinates: unknown } | null;
type Feature = { id: string; geometry: Geom; properties: { event: string; headline: string | null; ends: string | null; expires: string | null; affectedZones?: string[] } };

export function rings(g: Geom): number[][][][] {
  if (!g) return [];
  if (g.type === 'Polygon') return [g.coordinates as number[][][]];
  if (g.type === 'MultiPolygon') return g.coordinates as number[][][][];
  return [];
}
function inside(poly: number[][][], lon: number, lat: number) {
  let c = false;
  for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c;
    }
  }
  return c;
}

const zoneCache = new Map<string, Promise<Geom>>();
const zone = (url: string) => {
  let p = zoneCache.get(url);
  if (!p) {
    p = getJSON(url, { retries: 1, timeoutMs: 15000 }).then((b) => (b as { geometry: Geom }).geometry ?? null, () => null);
    zoneCache.set(url, p);
  }
  return p;
};

export async function coastAlerts(): Promise<CoastAlert[]> {
  const POINTS = await points();
  const body = (await getJSON(`https://api.weather.gov/alerts/active?status=actual&event=${encodeURIComponent(COASTAL_EVENTS.join(','))}`, { retries: 1 })) as { features?: Feature[] };
  const out: CoastAlert[] = [];
  for (const f of (body.features ?? []).slice(0, 120)) {
    const polys = rings(f.geometry);
    if (!polys.length) {
      const zs = (f.properties.affectedZones ?? []).slice(0, 12);
      for (const g of await Promise.all(zs.map(zone))) polys.push(...rings(g));
    }
    if (!polys.length) continue;
    let w = 180, s = 90, e = -180, n = -90;
    for (const p of polys) for (const [x, y] of p[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    const pts: number[] = [];
    POINTS.forEach((pt, i) => {
      if (pt.lon < w - 0.05 || pt.lon > e + 0.05 || pt.lat < s - 0.05 || pt.lat > n + 0.05) return;
      const a = (pt.normal * Math.PI) / 180, k = 0.02;
      const probes: Array<[number, number]> = [[pt.lon, pt.lat], [pt.lon + Math.sin(a) * k, pt.lat + Math.cos(a) * k], [pt.lon - Math.sin(a) * k, pt.lat - Math.cos(a) * k]];
      if (polys.some((p) => probes.some(([x, y]) => inside(p, x, y)))) pts.push(i);
    });
    if (!pts.length) continue;
    out.push({ event: f.properties.event, headline: f.properties.headline ?? f.properties.event, ends: f.properties.ends ?? f.properties.expires, url: f.id, rank: eventRank(f.properties.event), points: pts });
  }
  return out.sort((a, b) => b.rank - a.rank);
}

// ---------- Storm alerts around the 3D view (browser → api.weather.gov, CORS open) ----------

/** Surge, hurricane, tropical and marine-wind alerts: the ones the 3D view marks. */
export const STORM_EVENTS = [
  'Storm Surge Warning', 'Storm Surge Watch', 'Hurricane Warning', 'Hurricane Watch', 'Tropical Storm Warning', 'Tropical Storm Watch',
  'Hurricane Force Wind Warning', 'Hurricane Force Wind Watch', 'Storm Warning', 'Storm Watch', 'Gale Warning', 'Gale Watch',
  'Extreme Wind Warning', 'Special Marine Warning',
];
/** Higher = more severe: surge and hurricane, then tropical storm and storm-force wind, then gales; watches a step below their warnings. */
export const stormRank = (e: string) =>
  (/Surge|Hurricane Warning|Extreme Wind/.test(e) ? 5 : /Hurricane|Tropical Storm Warning|Storm Warning/.test(e) ? 4 : /Tropical|Storm Watch|Special Marine/.test(e) ? 3 : /Gale Warning/.test(e) ? 2 : 1);

export type StormAlert = {
  id: string;
  event: string;
  headline: string;
  area: string;
  description: string;
  instruction: string;
  sender: string;
  onset: string | null;
  ends: string | null;
  rank: number;
  /** Forecast surge (feet above ground) read from the text, if it gives one. */
  surgeFt: number | null;
  /** Outer rings of the area it covers, simplified: [lon, lat] points. */
  rings: number[][][];
  /** Its bounding box: [west, south, east, north]. */
  bbox: [number, number, number, number];
};

/** The forecast surge (ft) a storm surge / hurricane text gives: the top of
 *  the highest "N to M feet (above ground | of inundation)" or "up to N feet"
 *  range near the word surge or inundation; null if it says none. */
export function surgeFeet(text: string): number | null {
  if (!text || !/surge|inundation/i.test(text)) return null;
  let best: number | null = null;
  const re = /(?:up to\s+)?(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(?:feet|ft)\b([^.\n]{0,60})/gi;
  for (const m of text.matchAll(re)) {
    // The sentence it's in: "Seas 12 to 18 feet" after a line about surge isn't surge.
    const before = text.slice(Math.max(0, m.index - 100), m.index);
    const ctx = (before.slice(Math.max(before.lastIndexOf('.'), before.lastIndexOf('\n')) + 1) + m[3]).toLowerCase();
    if (!/surge|inundation|above ground/.test(ctx)) continue;
    if (/seas?\b|waves?\b|surf\b|swell/.test(m[3].toLowerCase())) continue;
    const v = Number(m[2] ?? m[1]);
    if (Number.isFinite(v) && v > 0 && v < 40) best = Math.max(best ?? 0, v);
  }
  return best;
}

/** Douglas–Peucker on a [lon, lat] ring (tolerance in degrees), keeping at most max points. */
export function simplifyRing(ring: number[][], tol: number, max = 400): number[][] {
  if (ring.length <= 4) return ring;
  // A closed ring ends where it starts: split it at the point farthest from there.
  const [x0, y0] = ring[0], [xl, yl] = ring[ring.length - 1];
  if (x0 === xl && y0 === yl) {
    let m = 1;
    for (let i = 1; i < ring.length - 1; i++) if (Math.hypot(ring[i][0] - x0, ring[i][1] - y0) > Math.hypot(ring[m][0] - x0, ring[m][1] - y0)) m = i;
    const a = simplifyRing(ring.slice(0, m + 1), tol, max), b = simplifyRing(ring.slice(m), tol, max);
    const out = [...a, ...b.slice(1)];
    return out.length > max ? simplifyRing(ring, tol * 2, max) : out;
  }
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = ring[a], [bx, by] = ring[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-12;
    let far = -1, fd = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((ring[i][0] - ax) * dy - (ring[i][1] - ay) * dx) / L;
      if (d > fd) { fd = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length > max ? simplifyRing(ring, tol * 2, max) : out;
}

/** Points to ask about around (lat, lon): the centre and a ring spacing km out
 *  (alerts are per zone: a land point doesn't get the marine zone just offshore). */
export function probePoints(lat: number, lon: number, km: number): Array<[number, number]> {
  const dLat = km / 111.3, dLon = km / (111.3 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const out: Array<[number, number]> = [];
  for (const j of [-1, 0, 1]) for (const i of [-1, 0, 1]) out.push([+(lat + j * dLat).toFixed(4), +(lon + i * dLon).toFixed(4)]);
  return out;
}

/** Lower is preferred among issuances of one alert: the latest one in force, else the soonest to come. */
const preference = (f: StormFeature, now = Date.now()) => {
  const s = Date.parse(f.properties.onset ?? f.properties.effective ?? '') || 0;
  return s <= now ? -s / 1e13 - 1 : s / 1e13;
};

type StormFeature = {
  id: string; geometry: Geom;
  properties: {
    id?: string; event: string; headline: string | null; areaDesc?: string; description?: string | null; instruction?: string | null;
    senderName?: string; onset?: string | null; effective?: string | null; ends: string | null; expires: string | null; affectedZones?: string[];
  };
};

const pointCache = new Map<string, { at: number; p: Promise<StormFeature[]> }>();
/** Active storm alerts for one point (cached 10 min). */
function stormAt(lat: number, lon: number): Promise<StormFeature[]> {
  const k = `${lat},${lon}`, hit = pointCache.get(k);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.p;
  const p = getJSON(`https://api.weather.gov/alerts/active?status=actual&point=${k}&event=${encodeURIComponent(STORM_EVENTS.join(','))}`, { retries: 1, timeoutMs: 15000 })
    .then((b) => (b as { features?: StormFeature[] }).features ?? [], () => [] as StormFeature[]);
  pointCache.set(k, { at: Date.now(), p });
  if (pointCache.size > 200) pointCache.delete(pointCache.keys().next().value!);
  return p;
}

/** Turns an NWS alert feature into a StormAlert (zone shapes fetched when it has none of its own); null without an area. */
export async function toStormAlert(f: StormFeature, zoneShape: (url: string) => Promise<Geom> = zone): Promise<StormAlert | null> {
  let polys = rings(f.geometry);
  if (!polys.length) {
    const zs = (f.properties.affectedZones ?? []).slice(0, 12);
    polys = (await Promise.all(zs.map(zoneShape))).flatMap(rings);
  }
  const outer = polys.map((p) => simplifyRing(p[0], 0.0015)).filter((r) => r.length >= 3);
  if (!outer.length) return null;
  let w = 180, s = 90, e = -180, n = -90;
  for (const r of outer) for (const [x, y] of r) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const p = f.properties, description = p.description ?? '', instruction = p.instruction ?? '';
  return {
    id: p.id ?? f.id, event: p.event, headline: p.headline ?? p.event, area: p.areaDesc ?? '', description, instruction,
    sender: p.senderName ?? 'National Weather Service', onset: p.onset ?? p.effective ?? null, ends: p.ends ?? p.expires, rank: stormRank(p.event),
    surgeFt: /Surge|Hurricane|Tropical/.test(p.event) ? surgeFeet(`${description}\n${instruction}`) : null,
    rings: outer, bbox: [w, s, e, n],
  };
}

/** Storm alerts in force or coming around a point, most severe first: one
 *  per event and area (a later issuance of the same warning replaces the
 *  earlier one). spacingKm: how far out the ring of probe points sits. */
export async function stormAlertsNear(lat: number, lon: number, spacingKm = 12): Promise<StormAlert[]> {
  const feats = (await Promise.all(probePoints(lat, lon, spacingKm).map(([a, b]) => stormAt(a, b)))).flat();
  const byKey = new Map<string, StormFeature>();
  for (const f of feats) {
    const k = f.properties.event + '|' + [...(f.properties.affectedZones ?? [f.id])].sort().join(',');
    const prev = byKey.get(k);
    if (!prev || preference(f) < preference(prev)) byKey.set(k, f);
  }
  const out = (await Promise.all([...byKey.values()].map((f) => toStormAlert(f)))).filter((a): a is StormAlert => !!a);
  return out.sort((a, b) => b.rank - a.rank || (Date.parse(a.onset ?? '') || 0) - (Date.parse(b.onset ?? '') || 0));
}
