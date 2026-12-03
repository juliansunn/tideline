import { parseLatLon } from '@/data/geo';
import { gridTile, sceneImagery, sceneTile } from '@/data/scene';

//   ?lat=&lon=            the on-demand scene around a point (2048 px wide)
//   ?band=&i=&j=          one explore-grid tile (1536 px wide)
//   ?band=&i=&j=&coarse=1 the 3×3 block around it (1536 px wide)
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams;
  let img: ArrayBuffer | null;
  if (q.has('band')) {
    const [band, i, j] = ['band', 'i', 'j'].map((k) => Number(q.get(k)));
    if (![band, i, j].every(Number.isInteger) || Math.abs(band) > 90) return Response.json({ error: 'bad_tile' }, { status: 400 });
    const coarse = q.get('coarse') === '1';
    img = await sceneImagery(gridTile(band, i, j, coarse ? 3 : 1), 1536, coarse);
  } else {
    const p = parseLatLon(q.get('lat'), q.get('lon'));
    if (!p) return Response.json({ error: 'bad_coordinates' }, { status: 400 });
    img = await sceneImagery(sceneTile(p.lat, p.lon));
  }
  if (!img) return new Response('no imagery', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=3600' } });
  return new Response(img, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400, s-maxage=2592000, immutable' } });
}
