import { currents } from '@/data/currents';

// Hourly HF-radar grids: cache an hour at the CDN, serve stale while refreshing.
export async function GET() {
  const body = await currents();
  const cache = body.grids.length ? 'public, s-maxage=3600, stale-while-revalidate=7200' : 'public, s-maxage=300';
  return Response.json({ generated: Math.round(Date.now() / 1000), source: 'NOAA IOOS HF-Radar via CoastWatch ERDDAP', ...body }, { headers: { 'Cache-Control': cache } });
}
