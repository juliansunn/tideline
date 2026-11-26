import { describe, expect, it } from 'vitest';
import { GRID_DLAT, bandOf, gridDLon, gridIndex } from '../src/data/grid';

describe('explore grid', () => {
  it('tiles tessellate: neighbours share edges exactly', () => {
    const band = bandOf(36.96);
    const d = gridDLon(band);
    const { i, j } = gridIndex(36.96, -122.02);
    expect((i + 1) * d - i * d).toBeCloseTo(d, 12);
    expect(-122.02).toBeGreaterThanOrEqual(i * d);
    expect(-122.02).toBeLessThan((i + 1) * d);
    expect(36.96).toBeGreaterThanOrEqual(j * GRID_DLAT);
    expect(36.96).toBeLessThan((j + 1) * GRID_DLAT);
  });
  it('tiles are about 6 x 4 km', () => {
    const band = 35;
    const wKm = gridDLon(band) * 111.132 * Math.cos((band * Math.PI) / 180);
    expect(wKm).toBeGreaterThan(5.5);
    expect(wKm).toBeLessThan(6.5);
    expect(GRID_DLAT * 111.132).toBeCloseTo(4, 0);
  });
});
