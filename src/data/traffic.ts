// Live aircraft around a point from adsb.lol (ADS-B, open data, ODbL), cut
// down to what the scene draws; the browser dead-reckons between fixes.
// Live ships (aisstream.io) were removed: it shuts down on 2026-12-31 and no
// free source covers the US coast (#77). Boats come from the typical model.

import { getJSON } from './net';

const KT = 0.514444; // m/s per knot
const FT = 0.3048;

/** An aircraft at its last fix. altM: metres above sea level, null on the ground. */
export type Plane = {
  id: string; call: string; type: string; cat: string; reg: string; squawk: string;
  lat: number; lon: number; altM: number | null;
  /** Ground speed (m/s), track (degrees from north, clockwise), climb (m/s). */
  gsMs: number; track: number; vsMs: number;
  /** When the position was taken (unix s). */
  t: number;
};


const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** adsb.lol's /v2/point reply → planes with a position. */
export function parseAdsb(body: unknown): Plane[] {
  const b = body as { ac?: Array<Record<string, unknown>>; now?: number } | null;
  const now = (num(b?.now) ?? Date.now()) / 1000;
  const out: Plane[] = [];
  for (const a of b?.ac ?? []) {
    const lat = num(a.lat), lon = num(a.lon);
    if (lat === null || lon === null) continue;
    const ground = a.alt_baro === 'ground';
    const ft = num(a.alt_geom) ?? num(a.alt_baro);
    if (!ground && ft === null) continue;
    out.push({
      id: String(a.hex ?? ''),
      call: String(a.flight ?? a.r ?? '').trim(),
      type: String(a.t ?? ''),
      cat: String(a.category ?? ''),
      reg: String(a.r ?? ''),
      squawk: String(a.squawk ?? ''),
      lat, lon,
      altM: ground ? null : ft! * FT,
      gsMs: (num(a.gs) ?? 0) * KT,
      track: num(a.track) ?? num(a.true_heading) ?? num(a.mag_heading) ?? 0,
      vsMs: ((num(a.geom_rate) ?? num(a.baro_rate) ?? 0) * FT) / 60,
      t: now - (num(a.seen_pos) ?? 0),
    });
  }
  return out;
}

/** Upstream etiquette for adsb.lol: replies are kept a few seconds and shared
 *  by everyone asking about the same snapped place, identical asks share one
 *  request, requests are spaced out, and a 429 or failure backs off (serving
 *  the last reply meanwhile). The CDN does the same in production; this also
 *  covers next dev and a cold CDN. */
const AIR_FRESH_MS = 4000, AIR_KEEP_MS = 120_000, AIR_GAP_MS = 1100;
type AirEntry = { t: number; planes: Plane[] };
const airCache = new Map<string, AirEntry>();
const airInflight = new Map<string, Promise<Plane[]>>();
let airNext = 0, airBackoffUntil = 0, airFails = 0;

export async function planesCached(lat: number, lon: number, nm: number): Promise<{ planes: Plane[]; stale: boolean }> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${Math.round(nm)}`;
  const now = Date.now();
  for (const [k, e] of airCache) if (now - e.t > AIR_KEEP_MS) airCache.delete(k);
  const had = airCache.get(key);
  if (had && now - had.t < AIR_FRESH_MS) return { planes: had.planes, stale: false };
  if (now < airBackoffUntil) {
    if (had) return { planes: had.planes, stale: true };
    throw new Error('backing off');
  }
  let p = airInflight.get(key);
  if (!p) {
    p = (async () => {
      const wait = airNext - Date.now();
      airNext = Math.max(Date.now(), airNext) + AIR_GAP_MS;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        const planes = await planesNear(lat, lon, nm);
        airFails = 0;
        airCache.set(key, { t: Date.now(), planes });
        return planes;
      } catch (err) {
        if (process.env.NODE_ENV === 'development') console.warn('Live planes request failed', err);
        // 15 s, 30 s, 60 s ... up to 5 min.
        airFails++;
        airBackoffUntil = Date.now() + Math.min(300_000, 15_000 * 2 ** (airFails - 1));
        throw err;
      } finally {
        airInflight.delete(key);
      }
    })();
    airInflight.set(key, p);
  }
  try {
    return { planes: await p, stale: false };
  } catch (err) {
    if (had) return { planes: had.planes, stale: true };
    throw err;
  }
}

/** Aircraft within r nautical miles (≤ 250) of a point. */
export async function planesNear(lat: number, lon: number, nm: number): Promise<Plane[]> {
  const r = Math.max(1, Math.min(250, Math.round(nm)));
  return parseAdsb(await getJSON(`https://api.adsb.lol/v2/point/${lat.toFixed(3)}/${lon.toFixed(3)}/${r}`, { timeoutMs: 8000, retries: 0 }));
}

/** Move a fix along its velocity: dt seconds at vN north, vE east (m/s). */
export function advance(lat: number, lon: number, vN: number, vE: number, dt: number): [number, number] {
  return [lat + (vN * dt) / 111_132, lon + (vE * dt) / (111_320 * Math.cos((lat * Math.PI) / 180))];
}
