import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Viewer from '@/components/Viewer';

function parse(coords: string) {
  const [a, b] = decodeURIComponent(coords).split(',').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lon: b };
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ name?: string }> }): Promise<Metadata> {
  const { name } = await searchParams;
  return { title: `Tideline · Explore ${name ? name.slice(0, 80) : 'the coast'}` };
}

// Explore mode: a streamed, stitched 3×3 window of tiles you can travel across.
export default async function Explore({ params, searchParams }: { params: Promise<{ coords: string }>; searchParams: Promise<{ name?: string }> }) {
  const { coords } = await params;
  const { name } = await searchParams;
  const p = parse(coords);
  if (!p) notFound();
  return <Viewer explore={{ lat: p.lat, lon: p.lon, name: name?.slice(0, 80) }} />;
}
