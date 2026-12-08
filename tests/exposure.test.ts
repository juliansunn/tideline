import { describe, expect, it } from 'vitest';
import { exposureAt, rayClear } from '../src/sim/exposure';

// A toy coast at ~37° N: open ocean west of -122.5; a bay east of it walled
// off by a peninsula (-122.5..-122.3) except a 1 km gap at 37.80..37.81.
const oceanAt = (lon: number, lat: number) => {
  if (lon < -122.5) return true;
  if (lon < -122.3) return lat > 37.8 && lat < 37.809; // the peninsula, with its narrow gate
  return true; // the bay
};

describe('swell exposure', () => {
  it('an open coast sees the swell', () => {
    expect(rayClear(-122.6, 37.5, 270, oceanAt)).toBe(true);
    expect(exposureAt(-122.6, 37.5, 270, oceanAt)).toBe(1);
  });
  it('a bay behind a peninsula is shadowed, and a narrow gate counts for nothing', () => {
    expect(rayClear(-122.2, 37.5, 270, oceanAt)).toBe(false);
    expect(exposureAt(-122.2, 37.5, 290, oceanAt)).toBe(0);
    expect(exposureAt(-122.2, 37.805, 270, oceanAt)).toBe(0); // looking straight through the gate
  });
  it('half a fan open (a beach facing along the swell) is still wide open', () => {
    const halfOpen = (lon: number, lat: number) => lat < 37.5 || lon < -122.5;
    expect(exposureAt(-122.4, 37.49, 270, halfOpen)).toBe(1);
  });
  it('the swell from the land side never arrives', () => {
    expect(exposureAt(-122.6, 37.5, 90, oceanAt)).toBe(0);
  });
  it("can't tell without the map", () => {
    expect(exposureAt(-122.6, 37.5, 270, () => null)).toBeNull();
  });
});
