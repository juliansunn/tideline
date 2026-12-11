// Place search (src/data/geocode.ts). The app calls Nominatim from the
// browser now; kept for scripts. The CDN caches for a week.
import { geocode } from '@/data/geocode';

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get('q') ?? '';
  try {
    const results = await geocode(q);
    return Response.json({ results }, { headers: { 'Cache-Control': 'public, s-maxage=604800, stale-while-revalidate=86400' } });
  } catch {
    return Response.json({ results: [], error: 'geocoder_unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
