import { parseLatLon } from '@/data/geo';
import { FetchError } from '@/data/net';
import { sceneManifest } from '@/data/scene';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const p = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!p) return Response.json({ error: 'bad_coordinates' }, { status: 400 });
  try {
    const m = await sceneManifest(p.lat, p.lon);
    return Response.json(m, { headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=604800' } });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'no_scene', message: err.message }, { status: 404, headers: { 'Cache-Control': 'public, s-maxage=3600' } });
  }
}
