import { conditions } from '@/data/conditions';
import { parseLatLon, snap } from '@/data/geo';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const at = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!at) return Response.json({ error: 'bad_coordinates' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  // Snap to a ~5 km grid so nearby requests share one CDN entry.
  const lat = snap(at.lat);
  const lon = snap(at.lon);
  if (lat !== at.lat || lon !== at.lon) {
    return Response.redirect(new URL(`/api/conditions?lat=${lat}&lon=${lon}`, url), 308);
  }
  const body = await conditions(lat, lon);
  // Buoys and models refresh every 15-60 min; keep 15 min at the CDN, serve stale for an hour.
  const failed = Object.keys(body.errors).length > 0;
  const cache = failed ? 'public, s-maxage=120' : 'public, s-maxage=900, stale-while-revalidate=3600';
  return Response.json(body, { headers: { 'Cache-Control': cache } });
}
