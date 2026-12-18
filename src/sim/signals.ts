// Real traffic lights and stop signs for the traffic layer (cars.ts), from
// OpenStreetMap through the public Overpass API: the vector tiles the roads
// come from (OpenMapTiles schema) leave these nodes out. One small query per
// detail tile, one at a time (Overpass allows few parallel requests per
// client), kept in the browser's Cache Storage for a month so a revisit
// doesn't ask again. Failures back off and the traffic layer keeps its
// guesses (cars.ts junctionsOf) meanwhile.

/** A junction control as mapped: where (lon, lat) and what. */
export type Control = { lon: number; lat: number; kind: 'signal' | 'stop' | 'yield'; all: boolean };
/** The same in a tile's frame (metres: x east, z south from its NW corner). */
export type LocalControl = { x: number; z: number; kind: Control['kind']; all: boolean };

const ENDPOINT = 'https://overpass-api.de/api/interpreter';
const CACHE = 'tideline-signals-v1';
const MAX_AGE_MS = 30 * 86400_000;
/** After a failure, wait this long before asking Overpass again (doubles each time). */
const BACKOFF_MS = 20_000, BACKOFF_MAX_MS = 600_000;

/** The Overpass query for a box (south, west, north, east). */
export function query(s: number, w: number, n: number, e: number) {
  const b = [s, w, n, e].map((v) => v.toFixed(5)).join(',');
  return `[out:json][timeout:20];(node["highway"~"^(traffic_signals|stop|give_way)$"](${b}););out;`;
}

/** Overpass JSON → controls. */
export function parse(json: unknown): Control[] {
  const data = json as { remark?: string; elements?: Array<{ lat?: number; lon?: number; tags?: Record<string, string> }> };
  // Overpass can return HTTP 200 and partial data after a query timeout.
  if (!Array.isArray(data?.elements) || data.remark) throw new Error('Incomplete Overpass response');
  const els = data.elements;
  const out: Control[] = [];
  for (const el of els) {
    const h = el.tags?.highway;
    if (el.lat == null || el.lon == null || !Number.isFinite(el.lat) || !Number.isFinite(el.lon)) continue;
    if (h !== 'traffic_signals' && h !== 'stop' && h !== 'give_way') continue;
    // Lights for a mid-block crosswalk aren't a junction's.
    if (h === 'traffic_signals' && el.tags?.crossing && !el.tags?.traffic_signals) continue;
    const kind = h === 'traffic_signals' ? 'signal' : h === 'stop' ? 'stop' : 'yield';
    out.push({ lon: el.lon, lat: el.lat, kind, all: kind === 'stop' && el.tags?.stop === 'all' });
  }
  return out;
}

let chain: Promise<unknown> = Promise.resolve();
let wait = 0, backoff = BACKOFF_MS;

async function fromCache(url: string): Promise<unknown | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const hit = await (await caches.open(CACHE)).match(url);
    if (!hit) return null;
    const at = Number(hit.headers.get('x-saved-at') ?? 0);
    return Date.now() - at < MAX_AGE_MS ? await hit.json() : null;
  } catch { return null; }
}

async function toCache(url: string, json: unknown) {
  if (typeof caches === 'undefined') return;
  try {
    await (await caches.open(CACHE)).put(url, new Response(JSON.stringify(json), { headers: { 'content-type': 'application/json', 'x-saved-at': String(Date.now()) } }));
  } catch { /* storage full or blocked: fine */ }
}

/** The controls in a box, or null if Overpass couldn't be asked (try again later).
 *  wanted() is checked before the request starts: false drops it. */
export function controlsIn(s: number, w: number, n: number, e: number, wanted: () => boolean): Promise<Control[] | null> {
  const url = `${ENDPOINT}?data=${encodeURIComponent(query(s, w, n, e))}`;
  const run = async (): Promise<Control[] | null> => {
    const cached = await fromCache(url);
    if (cached) {
      try { return parse(cached); } catch { /* replace invalid cached data */ }
    }
    if (!wanted() || Date.now() < wait) return null;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(25_000) });
      if (!r.ok) throw new Error(String(r.status));
      const json = await r.json();
      const controls = parse(json);
      backoff = BACKOFF_MS;
      void toCache(url, json);
      return controls;
    } catch {
      wait = Date.now() + backoff;
      backoff = Math.min(BACKOFF_MAX_MS, backoff * 2);
      return null;
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => null);
  return p;
}

/** Controls into a tile's frame (lon0, lat0 its NW corner; sx, sy metres per degree). */
export function toLocal(cs: Control[], lon0: number, lat0: number, sx: number, sy: number): LocalControl[] {
  return cs.map((c) => ({ x: (c.lon - lon0) * sx, z: (lat0 - c.lat) * sy, kind: c.kind, all: c.all }));
}
