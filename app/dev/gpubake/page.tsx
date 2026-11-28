import { notFound } from 'next/navigation';
import Harness from './Harness';

// Test bench: GPU vs CPU refraction bake on real terrain (Santa Cruz).
// Available locally and on preview deploys, so it can be run on a phone.
export default function Page() {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return <Harness />;
}
