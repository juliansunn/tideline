import { FetchError } from '@/data/net';
import { wavesNear } from '@/data/waves';

/** ?buoys=a,b,c (nearest first) and optionally &lat=&lon= for live wind near the spot.
 *  The app computes this in the browser now (src/data/waves.ts); kept for scripts. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const buoys = (url.searchParams.get('buoys') ?? '').split(',');
  const has = url.searchParams.has('lat');
  try {
    const payload = await wavesNear(buoys, has ? Number(url.searchParams.get('lat')) : undefined, has ? Number(url.searchParams.get('lon')) : undefined);
    return Response.json(payload, { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' } });
  } catch (err) {
    if (err instanceof Error && err.message === 'unknown_buoys') return Response.json({ error: 'unknown_buoys' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'upstream_unavailable', message: err.message }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
