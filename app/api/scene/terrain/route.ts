import { parseLatLon } from '@/data/geo';
import { FetchError } from '@/data/net';
import { SCENE, sceneElevation, sceneTile } from '@/data/scene';

// Elevation tiles never change: cache at the CDN for 30 days.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const p = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!p) return Response.json({ error: 'bad_coordinates' }, { status: 400 });
  const tile = sceneTile(p.lat, p.lon);
  try {
    const { grid, sources } = await sceneElevation(tile);
    return new Response(grid.buffer as ArrayBuffer, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400, s-maxage=2592000, immutable',
        'X-Grid': `${SCENE.width}x${SCENE.height}`,
        'X-Sources': sources.join('; '),
        'Access-Control-Expose-Headers': 'X-Grid, X-Sources',
      },
    });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'no_elevation', message: err.message }, { status: 404, headers: { 'Cache-Control': 'public, s-maxage=3600' } });
  }
}
