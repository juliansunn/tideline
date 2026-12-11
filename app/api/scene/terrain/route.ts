import { parseLatLon } from '@/data/geo';
import { FetchError } from '@/data/net';
import { gridBody } from '@/data/gridCodec';
import { SCENE, gridTile, sceneElevation, sceneTile } from '@/data/scene';

// Elevation tiles never change: cache at the CDN for 30 days.
//   ?lat=&lon=            the on-demand scene around a point (960×640)
//   ?band=&i=&j=          one explore-grid tile (960×640)
//   ?band=&i=&j=&coarse=1 the 3×3 block around it at 1/8 resolution (360×240)
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams;
  let tile, w = SCENE.width, h = SCENE.height;
  if (q.has('band')) {
    const [band, i, j] = ['band', 'i', 'j'].map((k) => Number(q.get(k)));
    if (![band, i, j].every(Number.isInteger) || Math.abs(band) > 90) return Response.json({ error: 'bad_tile' }, { status: 400 });
    const coarse = q.get('coarse') === '1';
    tile = gridTile(band, i, j, coarse ? 3 : 1);
    if (coarse) { w = (SCENE.width * 3) / 8; h = (SCENE.height * 3) / 8; }
  } else {
    const p = parseLatLon(q.get('lat'), q.get('lon'));
    if (!p) return Response.json({ error: 'bad_coordinates' }, { status: 400 });
    tile = sceneTile(p.lat, p.lon);
  }
  try {
    const { grid, sources } = await sceneElevation(tile, w, h);
    const enc = await gridBody(request, grid, w);
    return new Response(enc.body, {
      headers: {
        ...enc.headers,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400, s-maxage=2592000, immutable',
        'X-Grid': `${w}x${h}`,
        'X-Sources': sources.join('; '),
        'Access-Control-Expose-Headers': 'X-Grid, X-Sources, X-Encoding',
      },
    });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'no_elevation', message: err.message }, { status: 404, headers: { 'Cache-Control': 'public, s-maxage=3600' } });
  }
}
