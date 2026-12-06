import { describe, expect, it } from 'vitest';
import { litShare } from '../src/sim/sky';

describe('litShare', () => {
  const at = (h: number, lon = 0) => litShare(Date.UTC(2026, 11, 4, 0) / 1000 + h * 3600, lon);
  it('most windows lit in the evening, few in the small hours, never most', () => {
    expect(at(20)).toBeGreaterThan(at(3) * 4);
    for (let h = 0; h < 24; h += 0.5) { expect(at(h)).toBeGreaterThan(0); expect(at(h)).toBeLessThanOrEqual(0.3); }
  });
  it('follows local time by longitude', () => {
    expect(at(4, -120)).toBeCloseTo(at(20), 9); // 04:00 UTC is 20:00 at 120° W
  });
});
