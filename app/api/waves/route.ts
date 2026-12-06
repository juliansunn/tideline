import { BUOYS } from '@/data/catalog';
import { latestWaves } from '@/data/ndbc';
import { FetchError } from '@/data/net';
import { latestWind } from '@/data/wind';

const known = new Map(BUOYS.map((b) => [b.id, b]));

const km = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const D = Math.PI / 180, a = Math.sin(((lat2 - lat1) * D) / 2) ** 2 + Math.cos(lat1 * D) * Math.cos(lat2 * D) * Math.sin(((lon2 - lon1) * D) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
};

/** ?buoys=a,b,c (nearest first) and optionally &lat=&lon= for live wind near the spot. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const buoys = (url.searchParams.get('buoys') ?? '').split(',').filter((b) => known.has(b)).slice(0, 4);
  if (!buoys.length) return Response.json({ error: 'unknown_buoys' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
  const spot = Number.isFinite(lat) && Number.isFinite(lon) && url.searchParams.has('lat') && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const near = buoys.map((id) => { const b = known.get(id)!; return { id, distanceKm: spot ? km(lat, lon, b.lat, b.lon) : 0 }; });
  try {
    const [reading, wind] = await Promise.all([latestWaves(buoys), spot ? latestWind(lat, lon, near) : null]);
    const payload = { ...reading, shelter: 0.85, beach_slope: 0.05, wind_obs: wind };
    // Buoys report every 30-60 min, stations hourly: cache 10 min at the CDN, serve stale for 1 h.
    return Response.json(payload, { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' } });
  } catch (err) {
    if (!(err instanceof FetchError)) throw err;
    return Response.json({ error: 'upstream_unavailable', message: err.message }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
