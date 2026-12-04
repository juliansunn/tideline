import { notFound, permanentRedirect } from 'next/navigation';
import { exploreHref } from '@/lib/lastSpot';

// Spot pages were folded into the 3D world: tap a spot there for its conditions.
export default async function SpotPage({ params, searchParams }: { params: Promise<{ coords: string }>; searchParams: Promise<{ name?: string }> }) {
  const [a, b] = decodeURIComponent((await params).coords).split(',').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) notFound();
  permanentRedirect(exploreHref(a, b, (await searchParams).name));
}
