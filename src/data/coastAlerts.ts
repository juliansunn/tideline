// Active NWS coastal hazard alerts, mapped onto the coast samples they cover.

import coastFile from '../../public/catalog/coast.json';
import { parseCoast, type CoastFile } from './impact';
import { getJSON } from './net';

const POINTS = parseCoast(coastFile as unknown as CoastFile);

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

function rings(g: Geom): number[][][][] {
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
