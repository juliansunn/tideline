import { FetchError } from '@/data/net';
import { regionFrom } from '@/data/regions';
import { tideWindow } from '@/data/tides';

export async function GET(request: Request) {
  const region = regionFrom(new URL(request.url));
  if (!region) return Response.json({ error: 'unknown_region' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  try {
    const payload = await tideWindow(region.tide_station);
    // Predictions change slowly: cache at the CDN for 3 h, serve stale for a day.
    return Response.json(payload, { headers: { 'Cache-Control': 'public, s-maxage=10800, stale-while-revalidate=86400' } });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'upstream_unavailable', message: err.message }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
