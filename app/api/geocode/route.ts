// Place search fallback for anything the built-in index doesn't know.
// Nominatim's policy: max 1 req/s, identify the app, cache results. The client
// debounces and only calls this after local results; the CDN caches for a week.

import { getJSON } from '@/data/net';

type Hit = { lat: string; lon: string; display_name: string; name?: string; type?: string; class?: string };

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get('q')?.trim() ?? '';
  if (q.length < 3 || q.length > 120) return Response.json({ results: [] }, { headers: { 'Cache-Control': 'public, s-maxage=86400' } });
  const params = new URLSearchParams({ q, format: 'jsonv2', countrycodes: 'us,pr,vi,gu,as,mp', limit: '6', addressdetails: '0' });
  try {
    const hits = (await getJSON(`https://nominatim.openstreetmap.org/search?${params}`, { retries: 0, timeoutMs: 8000 })) as Hit[];
    const results = hits.map((h) => ({ name: h.name || h.display_name.split(',')[0], detail: h.display_name, lat: Number(h.lat), lon: Number(h.lon), kind: h.type ?? h.class ?? 'place' }));
    return Response.json({ results }, { headers: { 'Cache-Control': 'public, s-maxage=604800, stale-while-revalidate=86400' } });
  } catch {
    return Response.json({ results: [], error: 'geocoder_unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
