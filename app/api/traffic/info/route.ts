import { getJSON } from '@/data/net';

// Details for one aircraft (adsbdb.com, free): its type, owner and a photo
// by ICAO hex, and the usual route for its callsign. Routes are by flight
// number and can be out of date: the viewer checks them against where the
// plane is before showing one.
const ok = (s: string | null, re: RegExp) => (s && re.test(s) ? s : null);
const https = (u: unknown) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

type Airport = { iata_code?: string; icao_code?: string; name?: string; municipality?: string; latitude?: number; longitude?: number };
const airport = (a: Airport | undefined) => a && { code: a.iata_code || a.icao_code || '', name: a.name ?? '', city: a.municipality ?? '', lat: a.latitude ?? NaN, lon: a.longitude ?? NaN };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const hex = ok(url.searchParams.get('hex'), /^[0-9a-fA-F]{6}$/);
  const call = ok(url.searchParams.get('call'), /^[A-Za-z0-9]{2,8}$/);
  if (!hex && !call) return Response.json({ error: 'bad_request' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const opts = { timeoutMs: 6000, retries: 0 };
  const [a, r] = await Promise.all([
    hex ? getJSON(`https://api.adsbdb.com/v0/aircraft/${hex}`, opts).catch(() => null) : null,
    call ? getJSON(`https://api.adsbdb.com/v0/callsign/${call}`, opts).catch(() => null) : null,
  ]);
  const ac = (a as { response?: { aircraft?: Record<string, unknown> } } | null)?.response?.aircraft;
  const fr = (r as { response?: { flightroute?: { airline?: { name?: string }; origin?: Airport; destination?: Airport } } } | null)?.response?.flightroute;
  return Response.json({
    aircraft: ac ? { type: String(ac.type ?? ''), manufacturer: String(ac.manufacturer ?? ''), owner: String(ac.registered_owner ?? ''), reg: String(ac.registration ?? ''), thumb: https(ac.url_photo_thumbnail), photo: https(ac.url_photo) } : null,
    route: fr && fr.origin && fr.destination ? { airline: fr.airline?.name ?? '', origin: airport(fr.origin), destination: airport(fr.destination) } : null,
  }, { headers: { 'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=86400' } });
}
