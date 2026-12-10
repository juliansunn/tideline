import { parseLatLon } from '@/data/geo';
import { aisHub } from '@/data/traffic';

// Ships around a point (aisstream.io AIS; needs AISSTREAM_API_KEY). The
// server keeps one live subscription and returns what it has heard so far,
// so the first replies for a new place are sparse and fill in over minutes.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const at = parseLatLon(url.searchParams.get('lat'), url.searchParams.get('lon'));
  if (!at) return Response.json({ error: 'bad_coordinates' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const hub = aisHub();
  if (!hub) return Response.json({ error: 'no_key', ships: [] }, { headers: { 'Cache-Control': 'public, s-maxage=300' } });
  const ships = hub.near(at.lat, at.lon);
  return Response.json({ t: Date.now() / 1000, ships, ...(hub.error && !ships.length ? { error: hub.error } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
}
