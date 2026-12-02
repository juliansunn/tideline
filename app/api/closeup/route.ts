// Close-up aerial imagery: one z17 Web Mercator tile from USGS NAIP (~0.5 m/px
// at 512 px). NAIP's export is slow when cold (tens of seconds), so tiles are
// cached hard at the edge: the first look waits, later ones are instant.
const NAIP = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage';
const Z = 17;
const R = 6378137;

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const x = Number(q.get('x')), y = Number(q.get('y'));
  if (![x, y].every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** Z)) return Response.json({ error: 'bad_tile' }, { status: 400 });
  const w = (2 * Math.PI * R) / 2 ** Z, o = Math.PI * R;
  const bbox = [-o + x * w, o - (y + 1) * w, -o + (x + 1) * w, o - y * w].map((v) => v.toFixed(2)).join(',');
  const url = `${NAIP}?${new URLSearchParams({ bbox, bboxSR: '3857', imageSR: '3857', size: '512,512', format: 'jpg', compressionQuality: '80', f: 'image' })}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
    const type = r.headers.get('content-type') ?? '';
    const buf = r.ok && type.startsWith('image/') ? await r.arrayBuffer() : null;
    // Outside NAIP's coverage the service returns a tiny blank image.
    if (!buf || buf.byteLength < 3000) return new Response('no imagery', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=86400' } });
    return new Response(buf, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800, s-maxage=31536000, immutable' } });
  } catch {
    return new Response('imagery unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
