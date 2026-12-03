import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { DEFAULT_SPOT, LAST_SPOT_COOKIE, exploreHref, parseLastSpot } from '@/lib/lastSpot';

// Home is the explore view: where you last were, else Santa Cruz.
export default async function Home() {
  const last = parseLastSpot((await cookies()).get(LAST_SPOT_COOKIE)?.value) ?? DEFAULT_SPOT;
  redirect(exploreHref(last.lat, last.lon, last.name));
}
