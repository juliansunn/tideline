import { notFound, permanentRedirect } from 'next/navigation';
import { REGIONS } from '@/data/regions';
import { exploreHref } from '@/lib/lastSpot';

// Curated regions now open in the 3D world, centred on the spot.
export default async function SpotPage({ params }: { params: Promise<{ slug: string }> }) {
  const r = REGIONS[(await params).slug];
  if (!r) notFound();
  permanentRedirect(exploreHref(r.lat, r.lon, r.name));
}
