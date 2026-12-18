// Worldwide place search for anything the built-in index doesn't know.
// Photon (photon.komoot.io, OSM data) is built for search-as-you-type: prefix
// matches ("hosseg" finds Hossegor) and a location bias, so places near the
// camera rank first. Nominatim is the fallback if Photon is down (its policy:
// max 1 req/s, no autocomplete, so it only runs when Photon fails).
import { getJSON } from './net';

export type GeoResult = { name: string; detail: string; lat: number; lon: number; kind: string };
export type Near = { lat: number; lon: number };

const PHOTON = 'https://photon.komoot.io';

type Feature = {
  geometry: { coordinates: [number, number] };
  properties: { name?: string; osm_key?: string; osm_value?: string; city?: string; county?: string; state?: string; country?: string; street?: string };
};
type NomHit = { lat: string; lon: string; display_name: string; name?: string; type?: string; class?: string };

// Places, beaches and harbours lead; streets, shops and buildings that share a
// name sink. Within a tier the input order holds (nearby results come first).
const RANK: Record<string, number> = { place: 0, natural: 0, leisure: 0, tourism: 0, boundary: 0, waterway: 0, landuse: 1, amenity: 1 };

/** Cuts the TLS handshake (~0.5 s) off the first search: call when the search box gains focus. */
export function warmGeocoder() {
  if (typeof document === 'undefined' || document.querySelector(`link[href="${PHOTON}"]`)) return;
  const link = Object.assign(document.createElement('link'), { rel: 'preconnect', href: PHOTON, crossOrigin: 'anonymous' });
  document.head.appendChild(link);
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();

/** query: names that equal it (ignoring case and accents: "nazare" = Nazaré) rank above prefix matches. */
export function fromPhoton(features: Feature[], query = ''): GeoResult[] {
  const seen = new Set<string>();
  const q = fold(query);
  return features
    .map((f, i) => ({ f, i, r: RANK[f.properties.osm_key ?? ''] ?? 2, x: q && fold(f.properties.name ?? '') === q ? 0 : 1 }))
    .sort((a, b) => a.r - b.r || a.x - b.x || a.i - b.i)
    .flatMap(({ f }) => {
      const p = f.properties;
      if (!p.name) return [];
      const [lon, lat] = f.geometry.coordinates;
      const where = [p.city, p.county, p.state, p.country].filter((s, i, a) => s && s !== p.name && a.indexOf(s) === i);
      const key = `${p.name}|${Math.round(lat * 20)}|${Math.round(lon * 20)}`; // same name within ~5 km
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ name: p.name, detail: where.join(', ') || p.country || '', lat, lon, kind: p.osm_value ?? p.osm_key ?? 'place' }];
    });
}

const cache = new Map<string, GeoResult[]>();

async function photon(q: string, near: Near | undefined, signal?: AbortSignal): Promise<Feature[]> {
  const params = new URLSearchParams({ q, limit: '8' });
  if (near) {
    params.set('lat', near.lat.toFixed(3));
    params.set('lon', near.lon.toFixed(3));
    params.set('zoom', '9'); // bias radius: regional, not street-level
    params.set('location_bias_scale', '0.3'); // lower = closeness counts more than fame
  }
  const res = await fetch(`${PHOTON}/api/?${params}`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Photon HTTP ${res.status}`);
  return ((await res.json()) as { features: Feature[] }).features;
}

async function nominatim(q: string): Promise<GeoResult[]> {
  const params = new URLSearchParams({ q, format: 'jsonv2', limit: '6', addressdetails: '0' });
  const hits = (await getJSON(`https://nominatim.openstreetmap.org/search?${params}`, { retries: 0, timeoutMs: 8000 })) as NomHit[];
  return hits.map((h) => ({ name: h.name || h.display_name.split(',')[0], detail: h.display_name.split(',').slice(1).join(',').trim(), lat: Number(h.lat), lon: Number(h.lon), kind: h.type ?? h.class ?? 'place' }));
}

export async function geocode(query: string, opts: { near?: Near; signal?: AbortSignal } = {}): Promise<GeoResult[]> {
  const q = query.trim();
  if (q.length < 2 || q.length > 120) return [];
  const { near, signal } = opts;
  // Bias point rounded to ~50 km so panning doesn't defeat the cache.
  const key = `${q.toLowerCase()}|${near ? `${near.lat.toFixed(0)},${near.lon.toFixed(0)}` : ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let out: GeoResult[];
  try {
    // Two lookups in parallel, same latency as one: biased toward the camera
    // (nearby matches first) and unbiased (famous places anywhere), merged. One
    // biased query alone buries "Nazaré" under Californian "Nazareth Court".
    const [close, world] = await Promise.all([near ? photon(q, near, signal) : [], photon(q, undefined, signal)]);
    out = fromPhoton([...close, ...world], q);
  } catch (err) {
    if (signal?.aborted) throw err;
    out = await nominatim(q);
  }
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}
