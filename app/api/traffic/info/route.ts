import { aircraftInfo } from '@/data/aircraftInfo';

// Details for one aircraft (src/data/aircraftInfo.ts). The app calls adsbdb
// from the browser now; kept for scripts.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const info = await aircraftInfo(url.searchParams.get('hex'), url.searchParams.get('call'));
  if (!info) return Response.json({ error: 'bad_request' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  return Response.json(info, { headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=86400' } });
}
