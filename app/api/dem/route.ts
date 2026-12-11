import { gridBody } from '@/data/gridCodec';
import { DEM_TILE_PX, demTile } from '@/data/scene';

// NOAA land + seafloor elevation as quadtree terrain tiles: ?z=&x=&y= (Web
// Mercator, z 14–16), 256×256 float32 metres above NAVD88, rows from the
// north, NaN where no NOAA DEM covers. 404 where NOAA has nothing (the client
// keeps the coarser global heights). Elevation never changes: cached hard.
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const [z, x, y] = ['z', 'x', 'y'].map((k) => Number(q.get(k)));
  if (!Number.isInteger(z) || z < 14 || z > 16 || ![x, y].every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** z)) {
    return Response.json({ error: 'bad_tile' }, { status: 400 });
  }
  try {
    const t = await demTile(z, x, y);
    if (!t) return new Response('no NOAA elevation here', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=2592000' } });
    const enc = await gridBody(request, t.grid, DEM_TILE_PX);
    return new Response(enc.body, {
      headers: {
        ...enc.headers,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'public, max-age=604800, s-maxage=31536000, immutable',
        'X-Grid': `${DEM_TILE_PX}x${DEM_TILE_PX}`,
        'X-Sources': t.sources.join('; '),
        'Access-Control-Expose-Headers': 'X-Grid, X-Sources, X-Encoding',
      },
    });
  } catch {
    return new Response('elevation unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
