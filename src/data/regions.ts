// Regions come from the files tideline.build bakes into public/regions, so
// the Python pipeline stays the single source of truth for station, buoys and datums.

import santaCruz from '../../public/regions/santa-cruz/region.json';
import type { RegionInfo } from '@/sim/types';

export const REGIONS: Record<string, RegionInfo['region']> = {
  'santa-cruz': (santaCruz as unknown as RegionInfo).region,
};

export function regionFrom(url: URL) {
  const id = url.searchParams.get('region');
  return id ? REGIONS[id] ?? null : null;
}
