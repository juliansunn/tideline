import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import SpotView from '@/components/SpotView';
import { coordLabel } from '@/lib/format';

type Props = { params: Promise<{ coords: string }>; searchParams: Promise<{ name?: string }> };

function parse(coords: string) {
  const [a, b] = decodeURIComponent(coords).split(',').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lon: b };
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const at = parse((await params).coords);
  const { name } = await searchParams;
  return { title: `Tideline · ${name ?? (at ? coordLabel(at.lat, at.lon) : 'Spot')}` };
}

export default async function SpotPage({ params, searchParams }: Props) {
  const at = parse((await params).coords);
  if (!at) notFound();
  const { name } = await searchParams;
  return <SpotView lat={at.lat} lon={at.lon} name={name?.slice(0, 80)} />;
}
