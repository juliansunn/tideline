import { describe, expect, it } from 'vitest';
import { advance, parseAdsb, parseAis } from '../src/data/traffic';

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

describe('parseAis', () => {
  it('reads a position report, treating 511 heading and 102.3 speed as unknown', () => {
    const u = parseAis({
      MessageType: 'PositionReport',
      MetaData: { MMSI: 368207620, ShipName: 'EXAMPLE  ' },
      Message: { PositionReport: { Latitude: 25.76, Longitude: -80.19, Sog: 102.3, Cog: 86.7, TrueHeading: 511 } },
    }, 50);
    expect(u).toMatchObject({ id: '368207620', name: 'EXAMPLE', lat: 25.76, lon: -80.19, sogMs: 0, cog: 86.7, heading: 86.7, t: 50 });
  });
  it('reads type and length from static data', () => {
    const u = parseAis({ MessageType: 'ShipStaticData', MetaData: { MMSI: 1 }, Message: { ShipStaticData: { Type: 70, Name: 'BOX', Dimension: { A: 150, B: 30, C: 10, D: 12 } } } });
    expect(u).toMatchObject({ id: '1', kind: 70, lenM: 180, name: 'BOX' });
    expect(u?.lat).toBeUndefined();
  });
  it('ignores junk', () => {
    expect(parseAis(null)).toBeNull();
    expect(parseAis({ MessageType: 'PositionReport', MetaData: {} })).toBeNull();
  });
});

describe('advance', () => {
  it('moves about the right distance', () => {
    const [lat, lon] = advance(0, 0, 100, 100, 10);
    expect(lat * 111_132).toBeCloseTo(1000, 0);
    expect(lon * 111_320).toBeCloseTo(1000, 0);
  });
});
