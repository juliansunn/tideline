import { BUOYS } from '@/data/catalog';
import { latestWaves } from '@/data/ndbc';
import { FetchError } from '@/data/net';
import { regionFrom } from '@/data/regions';

const known = new Set(BUOYS.map((b) => b.id));

export async function GET(request: Request) {
  const url = new URL(request.url);
  const region = regionFrom(url);
  const listed = (url.searchParams.get('buoys') ?? '').split(',').filter((b) => known.has(b)).slice(0, 4);
  const buoys = region ? region.buoys : listed;
  if (!buoys.length) return Response.json({ error: 'unknown_region' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  try {
    const reading = await latestWaves(buoys);
    const payload = { ...reading, shelter: region?.shelter ?? 0.85, beach_slope: region?.beach_slope ?? 0.05 };
    // Buoys report every 30-60 min: cache 15 min at the CDN, serve stale for 2 h.
    return Response.json(payload, { headers: { 'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=7200' } });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'upstream_unavailable', message: err.message }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
