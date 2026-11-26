import { parseLatLon } from '@/data/geo';
import { sceneImagery, sceneTile } from '@/data/scene';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const p = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!p) return Response.json({ error: 'bad_coordinates' }, { status: 400 });
  const img = await sceneImagery(sceneTile(p.lat, p.lon));
  if (!img) return new Response('no imagery', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=3600' } });
  return new Response(img, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400, s-maxage=2592000, immutable' } });
}
