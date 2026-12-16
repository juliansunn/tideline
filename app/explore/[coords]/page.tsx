import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import StreamViewer from '@/stream/StreamViewer';
import Viewer from '@/components/Viewer';
import { cleanName } from '@/lib/lastSpot';

function parse(coords: string) {
  const [a, b] = decodeURIComponent(coords).split(',').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lon: b };
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ name?: string; runtime?: string }> }): Promise<Metadata> {
  const { name } = await searchParams;
  const n = cleanName(name);
  return { title: n ? `Tideline · ${n}` : 'Tideline' };
}

// The 3D world, opened at a point.
export default async function Explore({ params, searchParams }: { params: Promise<{ coords: string }>; searchParams: Promise<{ name?: string; runtime?: string }> }) {
  const { coords } = await params;
  const { name, runtime } = await searchParams;
  const p = parse(coords);
  if (!p) notFound();
  if (runtime === 'stream') return <StreamViewer key={coords} lat={p.lat} lon={p.lon} name={cleanName(name)} />;
  return <Viewer lat={p.lat} lon={p.lon} name={cleanName(name)} />;
}
