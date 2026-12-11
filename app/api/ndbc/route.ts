import { USER_AGENT } from '@/data/net';

// NDBC realtime2 buoy files (?f=46236.txt | 46236.spec), passed through as
// text: NDBC doesn't allow cross-origin reads, so the browser can't fetch them
// itself. Small, and shared at the CDN: buoys report every 30-60 min. NDBC's
// status is kept (many buoys have no .spec: 404), so the client's retries and
// fallbacks behave as they did against NDBC itself.
export async function GET(request: Request) {
  const f = new URL(request.url).searchParams.get('f') ?? '';
  if (!/^[A-Za-z0-9]{3,8}\.(txt|spec)$/.test(f)) return new Response('bad file', { status: 400, headers: { 'Cache-Control': 'no-store' } });
  try {
    const r = await fetch(`https://www.ndbc.noaa.gov/data/realtime2/${f}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    const cache = r.ok ? 'public, s-maxage=600, stale-while-revalidate=3600' : r.status === 404 ? 'public, s-maxage=3600' : 'public, s-maxage=60';
    return new Response(r.ok ? await r.text() : null, { status: r.status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': cache } });
  } catch {
    return new Response('buoy unavailable', { status: 502, headers: { 'Cache-Control': 'public, s-maxage=60' } });
  }
}
