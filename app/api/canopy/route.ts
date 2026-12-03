import { canopyUrl } from '@/sim/canopy';

// NLCD tree canopy cover for one z14 tile (?x=&y=), proxied: the USFS image
// service doesn't allow cross-origin reads. Grayscale PNG of percent values.
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const x = Number(q.get('x')), y = Number(q.get('y'));
  if (![x, y].every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** 14)) return Response.json({ error: 'bad_tile' }, { status: 400 });
  try {
    const r = await fetch(canopyUrl(x, y), { signal: AbortSignal.timeout(15000) });
    const type = r.headers.get('content-type') ?? '';
    if (!r.ok || !type.startsWith('image/')) return new Response('no canopy', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=3600' } });
    return new Response(await r.arrayBuffer(), { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400, s-maxage=2592000' } });
  } catch {
    return new Response('canopy unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
