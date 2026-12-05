import { permanentRedirect } from 'next/navigation';

// The 2D national map was retired: zoom out in the 3D world instead.
export default function MapPage() {
  permanentRedirect('/');
}
