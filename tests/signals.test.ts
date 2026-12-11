import { describe, expect, it } from 'vitest';
import { parse, query, toLocal } from '../src/sim/signals';

describe('signals', () => {
  it('asks Overpass for lights, stop and give-way signs in the box', () => {
    const q = query(36.9, -122.1, 37, -122);
    expect(q).toContain('traffic_signals|stop|give_way');
    expect(q).toContain('(36.90000,-122.10000,37.00000,-122.00000)');
  });
  it('reads controls, skipping crosswalk-only lights', () => {
    const cs = parse({ elements: [
      { lat: 1, lon: 2, tags: { highway: 'traffic_signals' } },
      { lat: 1, lon: 2, tags: { highway: 'traffic_signals', crossing: 'traffic_signals' } },
      { lat: 1, lon: 2, tags: { highway: 'stop', stop: 'all' } },
      { lat: 1, lon: 2, tags: { highway: 'give_way' } },
      { lat: 1, lon: 2 },
    ] });
    expect(cs.map((c) => c.kind)).toEqual(['signal', 'stop', 'yield']);
    expect(cs[1].all).toBe(true);
  });
  it('puts them in the tile frame: x east, z south of its NW corner', () => {
    const [c] = toLocal([{ lon: -122.001, lat: 36.999, kind: 'stop', all: false }], -122.002, 37, 90000, 111000);
    expect(c.x).toBeCloseTo(90);
    expect(c.z).toBeCloseTo(111);
  });
});
