import { parseLatLon } from '@/data/geo';
import { snapCentre, weatherGrid } from '@/data/weatherGrid';

// Cloud layers and rain over a ~110 km grid around a point (src/data/weatherGrid.ts).
export async function GET(request: Request) {
  const url = new URL(request.url);
  const at = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!at) return Response.json({ error: 'bad_coordinates' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const lat = snapCentre(at.lat), lon = snapCentre(at.lon);
  if (lat !== at.lat || lon !== at.lon) return Response.redirect(new URL(`/api/weather?lat=${lat}&lon=${lon}`, url), 308);
  try {
    const body = await weatherGrid(lat, lon);
    // Models update hourly: half an hour at the CDN, stale for another hour while it refreshes.
    return Response.json(body, { headers: { 'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=3600' } });
  } catch {
    return Response.json({ error: 'weather_unavailable' }, { status: 502, headers: { 'Cache-Control': 'public, s-maxage=120' } });
  }
}
