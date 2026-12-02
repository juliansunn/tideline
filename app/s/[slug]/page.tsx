import { notFound, permanentRedirect } from 'next/navigation';
import { REGIONS } from '@/data/regions';
import { exploreHref } from '@/lib/lastSpot';

// Curated regions now open in explore, centred on their camera target.
export default async function SpotPage({ params }: { params: Promise<{ slug: string }> }) {
  const r = REGIONS[(await params).slug];
  if (!r) notFound();
  permanentRedirect(exploreHref(r.camera.target[1], r.camera.target[0], r.name));
}
