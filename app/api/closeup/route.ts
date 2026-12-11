import { NAIP_BLANK_BYTES, naipTileUrl } from '@/data/elevation';

// Close-up aerial imagery: one z17 Web Mercator tile from USGS NAIP (~0.5 m/px
// at 512 px). The app now fetches NAIP directly (src/sim/closeup.ts); this
// route stays for self-hosters and scripts.
const Z = 17;

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const x = Number(q.get('x')), y = Number(q.get('y'));
  if (![x, y].every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** Z)) return Response.json({ error: 'bad_tile' }, { status: 400 });
  try {
    const r = await fetch(naipTileUrl(Z, x, y), { signal: AbortSignal.timeout(60000) });
    const type = r.headers.get('content-type') ?? '';
    const buf = r.ok && type.startsWith('image/') ? await r.arrayBuffer() : null;
    if (!buf || buf.byteLength < NAIP_BLANK_BYTES) return new Response('no imagery', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=86400' } });
    return new Response(buf, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800, s-maxage=31536000, immutable' } });
  } catch {
    return new Response('imagery unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
