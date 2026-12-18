import { describe, expect, it } from 'vitest';
import { fromPhoton } from '../src/data/geocode';

const f = (name: string, lon: number, lat: number, osm_key: string, extra: Record<string, string> = {}) =>
  ({ geometry: { coordinates: [lon, lat] as [number, number] }, properties: { name, osm_key, osm_value: osm_key === 'place' ? 'town' : 'road', country: 'France', ...extra } });

describe('fromPhoton', () => {
  it('ranks places above roads, keeps order otherwise, and drops near-duplicates', () => {
    const out = fromPhoton([
      f('Hossegor', -1.2, 43.66, 'highway'), // ~16 km off: kept, ranked last
      f('Hossegor', -1.397, 43.665, 'place', { state: 'Nouvelle-Aquitaine' }),
      f('Hossegor', -1.3971, 43.6651, 'place'), // same spot: dropped
      f('Seignosse', -1.37, 43.69, 'place'),
      { geometry: { coordinates: [0, 0] as [number, number] }, properties: { osm_key: 'place' } },
    ]);
    expect(out.map((r) => [r.name, r.kind])).toEqual([['Hossegor', 'town'], ['Seignosse', 'town'], ['Hossegor', 'road']]);
    expect(out[0]).toMatchObject({ lat: 43.665, lon: -1.397, detail: 'Nouvelle-Aquitaine, France' });
  });

  it('puts exact (accent-folded) name matches ahead of prefix matches', () => {
    const out = fromPhoton([f('Nazareth', -122, 37, 'place'), f('Nazaré', -9.07, 39.6, 'place')], 'nazare');
    expect(out.map((r) => r.name)).toEqual(['Nazaré', 'Nazareth']);
  });
});
