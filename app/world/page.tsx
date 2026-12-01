import { notFound } from 'next/navigation';
import WorldView from '@/components/WorldView';

// Phase A prototype: one seamless globe, from the whole US down to a beach.
// Local and preview deploys only until it replaces the 2D map.
export default function Page() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <WorldView />;
}
