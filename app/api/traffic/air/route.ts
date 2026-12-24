import { parseLatLon, snap } from '@/data/geo';
import { AirLimited, planesCached } from '@/data/traffic';

// Aircraft around a point (adsb.lol, ODbL). ?lat&lon&r (nautical miles).
// restS in the reply: adsb.lol's limit is reached, and resets in that many seconds.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const at = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!at) return Response.json({ error: 'bad_coordinates' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  // Snapped, so nearby viewers share a cached reply.
  const r = Math.max(10, Math.min(100, Math.round(Number(url.searchParams.get('r') || 40) / 10) * 10));
  try {
    const { planes, stale, restS } = await planesCached(snap(at.lat), snap(at.lon), r);
    return Response.json({ t: Date.now() / 1000, planes, ...(stale ? { stale: true } : {}), ...(restS ? { restS } : {}) }, { headers: { 'Cache-Control': `public, s-maxage=${stale ? 15 : 10}, stale-while-revalidate=10` } });
  } catch (err) {
    if (err instanceof AirLimited)
      return Response.json({ error: 'air_limited', restS: err.retryS, planes: [] }, { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(err.retryS) } });
    return Response.json({ error: 'air_unavailable', planes: [] }, { status: 503, headers: { 'Cache-Control': 'public, s-maxage=15', 'Retry-After': '15' } });
  }
}
