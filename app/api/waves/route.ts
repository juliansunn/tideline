import { latestWaves } from '@/data/ndbc';
import { FetchError } from '@/data/net';
import { regionFrom } from '@/data/regions';

export async function GET(request: Request) {
  const region = regionFrom(new URL(request.url));
  if (!region) return Response.json({ error: 'unknown_region' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  try {
    const reading = await latestWaves(region.buoys);
    const payload = { ...reading, shelter: region.shelter, beach_slope: region.beach_slope };
    // Buoys report every 30-60 min: cache 15 min at the CDN, serve stale for 2 h.
    return Response.json(payload, { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=7200' } });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'upstream_unavailable', message: err.message }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
