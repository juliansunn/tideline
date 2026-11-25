import { redirect } from 'next/navigation';

// The national map lands here in M1. Until then, open the one region we have.
export default function Home() {
  redirect('/s/santa-cruz');
}
