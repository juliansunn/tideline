// Live traffic around a point: aircraft from adsb.lol (ADS-B, open data,
// ODbL) and ships from aisstream.io (AIS, needs AISSTREAM_API_KEY). Both are
// cut down to what the scene draws; the browser dead-reckons between fixes.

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

/** A ship at its last fix. kind: the AIS ship type (0 unknown); lenM 0 unknown. */
export type Ship = {
  id: string; name: string; kind: number; lenM: number;
  lat: number; lon: number;
  /** Speed over ground (m/s), course over ground and heading (degrees from north). */
  sogMs: number; cog: number; heading: number;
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

/** One aisstream message → an update for one ship (null: nothing to use). */
export function parseAis(msg: unknown, now = Date.now() / 1000): (Partial<Ship> & { id: string }) | null {
  const m = msg as { MessageType?: string; MetaData?: Record<string, unknown>; Message?: Record<string, Record<string, unknown>> } | null;
  const meta = m?.MetaData, type = m?.MessageType;
  if (!meta || !type) return null;
  const id = String(meta.MMSI ?? '');
  if (!id) return null;
  const body = m.Message?.[type] ?? {};
  const name = String(meta.ShipName ?? '').trim();
  const out: Partial<Ship> & { id: string } = { id };
  if (name) out.name = name;
  if (type === 'PositionReport' || type === 'StandardClassBPositionReport' || type === 'ExtendedClassBPositionReport') {
    const lat = num(body.Latitude) ?? num(meta.latitude) ?? num(meta.Latitude);
    const lon = num(body.Longitude) ?? num(meta.longitude) ?? num(meta.Longitude);
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    const sog = num(body.Sog), cog = num(body.Cog), hdg = num(body.TrueHeading);
    out.lat = lat;
    out.lon = lon;
    out.sogMs = sog !== null && sog < 102.2 ? sog * KT : 0; // 102.3: not available
    out.cog = cog !== null && cog < 360 ? cog : 0;
    out.heading = hdg !== null && hdg < 360 ? hdg : out.cog; // 511: not available
    out.t = now;
    return out;
  }
  // Class A static data, or class B's part B: type and size.
  const stat = type === 'ShipStaticData' ? body : type === 'StaticDataReport' ? (body.ReportB as Record<string, unknown> | undefined) : undefined;
  if (stat) {
    const kind = num(stat.Type) ?? num(stat.ShipType);
    if (kind !== null) out.kind = kind;
    const d = stat.Dimension as Record<string, unknown> | undefined;
    const len = (num(d?.A) ?? 0) + (num(d?.B) ?? 0);
    if (len > 0 && len < 500) out.lenM = len;
    const n = String(stat.Name ?? (body.ReportA as Record<string, unknown> | undefined)?.Name ?? '').trim();
    if (n) out.name = n;
    return out;
  }
  if (type === 'StaticDataReport') {
    const n = String((body.ReportA as Record<string, unknown> | undefined)?.Name ?? '').trim();
    if (n) out.name = n;
    return out;
  }
  return null;
}

/** Box half-size (degrees) around each place asked about. */
export const SEA_BOX = 0.75;
const BOX_SNAP = 0.5;
/** Places asked about in the last WANT_MS stay subscribed (aisstream takes several boxes). */
const WANT_MS = 5 * 60_000;
const MAX_BOXES = 4;
/** Ships not heard from in this long are dropped (ships at anchor report every ~3 min). */
const SHIP_TTL_S = 20 * 60;

/** One aisstream connection for this server process, subscribed to the boxes
 *  around the places browsers have asked about recently. Ships accumulate
 *  between requests; with no asks for WANT_MS it disconnects. */
class AisHub {
  private ships = new Map<string, Ship>();
  private wants = new Map<string, number>();
  private ws: WebSocket | null = null;
  private sent = '';
  private lastSend = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryAt = 0;
  error = '';

  constructor(private key: string) {}

  /** Subscribe around a point (snapped), and return the ships near it. */
  near(lat: number, lon: number): Ship[] {
    const now = Date.now();
    const c = [Math.round(lat / BOX_SNAP) * BOX_SNAP, Math.round(lon / BOX_SNAP) * BOX_SNAP];
    this.wants.set(c.join(','), now);
    for (const [k, t] of this.wants) if (now - t > WANT_MS) this.wants.delete(k);
    while (this.wants.size > MAX_BOXES) this.wants.delete(this.wants.keys().next().value!);
    this.sync();
    const out: Ship[] = [], cut = now / 1000 - SHIP_TTL_S;
    for (const [id, s] of this.ships) {
      if (s.t < cut) { this.ships.delete(id); continue; }
      if (Number.isFinite(s.lat) && Math.abs(s.lat - lat) < SEA_BOX && Math.abs(s.lon - lon) < SEA_BOX / Math.max(0.3, Math.cos((lat * Math.PI) / 180))) out.push(s);
    }
    return out;
  }

  private boxes() {
    return [...this.wants.keys()].sort().map((k) => {
      const [la, lo] = k.split(',').map(Number);
      const dLon = SEA_BOX / Math.max(0.3, Math.cos((la * Math.PI) / 180));
      return [[la - SEA_BOX, lo - dLon], [la + SEA_BOX, lo + dLon]];
    });
  }

  /** Connect, re-subscribe (at most once a second), or disconnect when idle. */
  private sync() {
    if (this.timer) return;
    if (!this.wants.size) { this.ws?.close(); this.ws = null; return; }
    if (!this.ws) {
      if (Date.now() < this.retryAt) return;
      this.connect();
      return;
    }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    const sub = JSON.stringify(this.boxes());
    if (sub === this.sent) return;
    const wait = this.lastSend + 1100 - Date.now();
    if (wait > 0) { this.timer = setTimeout(() => { this.timer = null; this.sync(); }, wait); return; }
    this.send(sub);
  }

  private send(sub: string) {
    this.sent = sub;
    this.lastSend = Date.now();
    this.ws!.send(JSON.stringify({
      APIKey: this.key,
      BoundingBoxes: JSON.parse(sub),
      FilterMessageTypes: ['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport', 'ShipStaticData', 'StaticDataReport'],
    }));
  }

  private connect() {
    const ws = new WebSocket('wss://stream.aisstream.io/v0/stream');
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.sent = '';
    ws.onopen = () => this.send(JSON.stringify(this.boxes()));
    ws.onmessage = (e) => {
      let msg: unknown;
      try { msg = JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data as ArrayBuffer)); } catch { return; }
      const err = (msg as { error?: string }).error;
      if (err) { this.error = err; return; }
      const u = parseAis(msg);
      if (!u) return;
      const had = this.ships.get(u.id);
      if (!had && u.lat === undefined) {
        // Static data before any position: keep it for when one arrives.
        this.ships.set(u.id, { name: '', kind: 0, lenM: 0, lat: NaN, lon: NaN, sogMs: 0, cog: 0, heading: 0, t: Date.now() / 1000, ...u });
        return;
      }
      this.ships.set(u.id, { ...(had ?? { name: '', kind: 0, lenM: 0, lat: NaN, lon: NaN, sogMs: 0, cog: 0, heading: 0, t: 0 }), ...u });
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.retryAt = Date.now() + 10_000; // a bad key or a dropped line: don't hammer
    };
    ws.onerror = () => { this.error ||= 'connection failed'; };
  }
}

const HUB = Symbol.for('tideline.aisHub');
/** The process's AIS hub (kept across dev reloads), or null without a key. */
export function aisHub(): AisHub | null {
  const key = process.env.AISSTREAM_API_KEY;
  if (!key) return null;
  const g = globalThis as unknown as Record<symbol, AisHub | undefined>;
  return (g[HUB] ??= new AisHub(key));
}

/** Move a fix along its velocity: dt seconds at vN north, vE east (m/s). */
export function advance(lat: number, lon: number, vN: number, vE: number, dt: number): [number, number] {
  return [lat + (vN * dt) / 111_132, lon + (vE * dt) / (111_320 * Math.cos((lat * Math.PI) / 180))];
}
