import { describe, expect, it } from 'vitest';
import { buildGrid, sampleCurrent } from '../src/sim/currents';

// 2x2 cells at 0.1°: u = 10, 20 / 30, 40 cm/s, v = 0 except the last cell.
const grid = buildGrid({ lat0: 36, dlat: 0.1, nlat: 2, lon0: -122, dlon: 0.1, nlon: 2, time: '', cells: [0, 10, 0, 1, 20, 0, 2, 30, 0, 3, 40, 100] });

describe('sampleCurrent', () => {
  it('interpolates between cells (m/s)', () => {
    const [u, v] = sampleCurrent([grid], 36.05, -121.95)!;
    expect(u).toBeCloseTo(0.25);
    expect(v).toBeCloseTo(0.25);
  });
  it('is null outside coverage', () => {
    expect(sampleCurrent([grid], 35, -121.95)).toBeNull();
  });
  it('uses the nearest cell where a neighbour has no data', () => {
    const holey = buildGrid({ lat0: 36, dlat: 0.1, nlat: 2, lon0: -122, dlon: 0.1, nlon: 2, time: '', cells: [0, 10, 0, 1, 20, 0, 2, 30, 0] });
    const [u, v] = sampleCurrent([holey], 36.01, -121.99)!;
    expect(u).toBeCloseTo(0.1);
    expect(v).toBeCloseTo(0);
    expect(sampleCurrent([holey], 36.09, -121.91)).toBeNull();
  });
});
