import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { REGIONS } from '@/data/regions';
import Viewer from '@/components/Viewer';

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(REGIONS).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const region = REGIONS[slug];
  return { title: region ? `Tideline · ${region.name}` : 'Tideline' };
}

export default async function SpotPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!REGIONS[slug]) notFound();
  return <Viewer regionId={slug} />;
}
