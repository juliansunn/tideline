import { describe, expect, it } from 'vitest';
import { advance, parseAdsb } from '../src/data/traffic';

describe('parseAdsb', () => {
  it('keeps positioned aircraft, converts units, marks ground', () => {
    const p = parseAdsb({
      now: 1_000_000,
      ac: [
        { hex: 'a1', flight: 'UAL1  ', t: 'B738', category: 'A3', lat: 37, lon: -122, alt_baro: 10000, gs: 100, track: 90, baro_rate: 600, seen_pos: 2 },
        { hex: 'a2', lat: 37.1, lon: -122.1, alt_baro: 'ground', gs: 5 },
        { hex: 'a3', alt_baro: 5000 }, // no position
      ],
    });
    expect(p.map((x) => x.id)).toEqual(['a1', 'a2']);
    expect(p[0].call).toBe('UAL1');
    expect(p[0].altM).toBeCloseTo(3048, 0);
    expect(p[0].gsMs).toBeCloseTo(51.44, 1);
    expect(p[0].vsMs).toBeCloseTo(3.048, 2);
    expect(p[0].t).toBe(998);
    expect(p[1].altM).toBeNull();
  });
});


describe('advance', () => {
  it('moves about the right distance', () => {
    const [lat, lon] = advance(0, 0, 100, 100, 10);
    expect(lat * 111_132).toBeCloseTo(1000, 0);
    expect(lon * 111_320).toBeCloseTo(1000, 0);
  });
});
