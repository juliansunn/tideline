// Client-side place index: NOAA tide stations, water-level gauges and buoys,
// loaded lazily from /catalog. Search is a small token-prefix scorer: names are
// short and the list is ~4k entries, so no library is needed.

export type Place = { name: string; detail: string; lat: number; lon: number; kind: 'station' | 'gauge' | 'buoy' | 'place' };
export type MapPoints = {
  stations: Array<{ id: string; name: string; state: string; lat: number; lon: number; type: 'R' | 'S' }>;
  gauges: Array<{ id: string; name: string; state: string; lat: number; lon: number; greatLakes: boolean }>;
  buoys: Array<{ id: string; name: string; lat: number; lon: number }>;
};

let loading: Promise<MapPoints> | null = null;

export function loadCatalog(): Promise<MapPoints> {
  loading ??= Promise.all(['stations', 'gauges', 'buoys'].map((n) => fetch(`/catalog/${n}.json`).then((r) => r.json()))).then(
    ([s, g, b]: Array<{ rows: unknown[][] }>) => ({
      stations: s.rows.map(([id, name, state, lat, lon, type]) => ({ id, name, state, lat, lon, type }) as MapPoints['stations'][number]),
      gauges: g.rows.map(([id, name, state, lat, lon, gl]) => ({ id, name, state, lat, lon, greatLakes: gl === 1 }) as MapPoints['gauges'][number]),
      buoys: b.rows.map(([id, name, lat, lon]) => ({ id, name, lat, lon }) as MapPoints['buoys'][number]),
    }),
  );
  return loading;
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9 ]+/g, ' ');

let index: Array<{ place: Place; words: string[]; text: string }> | null = null;

function buildIndex(c: MapPoints) {
  const entries: Place[] = [
    ...c.stations.map((s) => ({ name: s.name, detail: `${s.state ? s.state + ' · ' : ''}NOAA tide station ${s.id}`, lat: s.lat, lon: s.lon, kind: 'station' as const })),
    ...c.gauges.filter((g) => g.greatLakes).map((g) => ({ name: g.name, detail: `${g.state ? g.state + ' · ' : ''}Great Lakes gauge ${g.id}`, lat: g.lat, lon: g.lon, kind: 'gauge' as const })),
    ...c.buoys.map((b) => ({ name: b.name || `Buoy ${b.id}`, detail: `Buoy ${b.id}`, lat: b.lat, lon: b.lon, kind: 'buoy' as const })),
  ];
  return entries.map((place) => {
    const text = norm(`${place.name} ${place.detail}`);
    return { place, text, words: text.split(/\s+/).filter(Boolean) };
  });
}

/** Every query token must prefix some word; exact and leading matches rank higher. */
/** Great-circle distance in km (haversine). */
export function kmApprox(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** near: favour entries close to it (up to +2 within ~1000 km). */
export async function searchLocal(query: string, limit = 8, near?: { lat: number; lon: number }): Promise<Place[]> {
  const q = norm(query).split(/\s+/).filter(Boolean);
  if (!q.length) return [];
  index ??= buildIndex(await loadCatalog());
  const scored: Array<[number, Place]> = [];
  for (const e of index) {
    let score = 0;
    let ok = true;
    for (const tok of q) {
      const i = e.words.findIndex((w) => w.startsWith(tok));
      if (i < 0) {
        ok = false;
        break;
      }
      score += (e.words[i] === tok ? 3 : 1) + (i === 0 ? 2 : 0);
    }
    if (!ok) continue;
    if (e.place.kind === 'station') score += 1;
    if (near) score += 2 * Math.max(0, 1 - kmApprox(near, e.place) / 1000);
    scored.push([score - e.text.length / 200, e.place]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, p]) => p);
}

export function parseCoords(q: string): { lat: number; lon: number } | null {
  const m = q.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
