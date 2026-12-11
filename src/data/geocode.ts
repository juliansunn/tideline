// Place search fallback for anything the built-in index doesn't know
// (Nominatim). Its policy: max 1 req/s, identify the app, no per-keystroke
// autocomplete. The search box debounces and only calls this after local
// results; in a browser the page's Referer identifies the app.
import { getJSON } from './net';

type Hit = { lat: string; lon: string; display_name: string; name?: string; type?: string; class?: string };
export type GeoResult = { name: string; detail: string; lat: number; lon: number; kind: string };

export async function geocode(query: string): Promise<GeoResult[]> {
  const q = query.trim();
  if (q.length < 3 || q.length > 120) return [];
  const params = new URLSearchParams({ q, format: 'jsonv2', countrycodes: 'us,pr,vi,gu,as,mp', limit: '6', addressdetails: '0' });
  const hits = (await getJSON(`https://nominatim.openstreetmap.org/search?${params}`, { retries: 0, timeoutMs: 8000 })) as Hit[];
  return hits.map((h) => ({ name: h.name || h.display_name.split(',')[0], detail: h.display_name, lat: Number(h.lat), lon: Number(h.lon), kind: h.type ?? h.class ?? 'place' }));
}
