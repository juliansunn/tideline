import { describe, expect, it } from 'vitest';
import { moonPhaseName } from '../src/sim/sky';
import { moonPhase } from '../src/sim/astro';

describe('moon phase names', () => {
  it('names the quarters', () => {
    expect(moonPhaseName(0)).toBe('New moon, 0% lit');
    expect(moonPhaseName(0.5)).toBe('Full moon, 100% lit');
    expect(moonPhaseName(0.25)).toMatch(/^First quarter, 50% lit$/);
    expect(moonPhaseName(0.37)).toMatch(/^Waxing gibbous/);
  });
  it('agrees with the almanac on a known full moon (2026-11-24 14:53 UTC)', () => {
    const p = moonPhase(Date.UTC(2026, 10, 24, 14, 53) / 1000);
    expect(Math.abs(p - 0.5)).toBeLessThan(0.03);
  });
});
