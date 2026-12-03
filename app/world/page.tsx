import { notFound } from 'next/navigation';
import WorldView from '@/components/WorldView';

// Globe prototype (parked): kept for reference, not shipped to production.
export default function Page() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <WorldView />;
}
