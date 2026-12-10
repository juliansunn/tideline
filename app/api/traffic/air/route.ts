import { parseLatLon, snap } from '@/data/geo';
import { planesCached } from '@/data/traffic';

// Aircraft around a point (adsb.lol, ODbL). ?lat&lon&r (nautical miles).
export async function GET(request: Request) {
  const url = new URL(request.url);
  const at = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!at) return Response.json({ error: 'bad_coordinates' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  // Snapped, so nearby viewers share a cached reply.
  const r = Math.max(10, Math.min(100, Math.round(Number(url.searchParams.get('r') || 40) / 10) * 10));
  try {
    const { planes, stale } = await planesCached(snap(at.lat), snap(at.lon), r);
    return Response.json({ t: Date.now() / 1000, planes, ...(stale ? { stale: true } : {}) }, { headers: { 'Cache-Control': `public, s-maxage=${stale ? 15 : 4}, stale-while-revalidate=10` } });
  } catch {
    return Response.json({ error: 'air_unavailable', planes: [] }, { status: 503, headers: { 'Cache-Control': 'public, s-maxage=15', 'Retry-After': '15' } });
  }
}
