import { notFound, permanentRedirect } from 'next/navigation';
import { exploreHref } from '@/lib/lastSpot';

// The single-scene 3D view was folded into explore.
export default async function Scene3D({ params, searchParams }: { params: Promise<{ coords: string }>; searchParams: Promise<{ name?: string }> }) {
  const [a, b] = decodeURIComponent((await params).coords).split(',').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) notFound();
  permanentRedirect(exploreHref(a, b, (await searchParams).name));
}
