import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { DEFAULT_SPOT, LAST_SPOT_COOKIE, exploreHref, parseLastSpot } from '@/lib/lastSpot';

// Home is the explore view: where you last were, else Santa Cruz.
export default async function Home({ searchParams }: { searchParams: Promise<{ runtime?: string }> }) {
  const last = parseLastSpot((await cookies()).get(LAST_SPOT_COOKIE)?.value) ?? DEFAULT_SPOT;
  const href = exploreHref(last.lat, last.lon, last.name);
  const stream = (await searchParams).runtime === 'stream';
  redirect(stream ? href + (href.includes('?') ? '&' : '?') + 'runtime=stream' : href);
}
