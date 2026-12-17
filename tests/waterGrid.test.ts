import { describe, expect, test } from 'vitest';
import { gridBottom } from '../src/sim/scene';

const tanHalf = Math.tan((45 * Math.PI) / 360);

describe('gridBottom: the water grid reaches under crests near the eye', () => {
  test('flat sea, level or downward views keep the usual margin', () => {
    expect(gridBottom(0.2, tanHalf, 50, 0)).toBe(1.12);
    expect(gridBottom(1.5, tanHalf, 50, 20)).toBe(1.12);
    expect(gridBottom(0.2, tanHalf, 5000, 20)).toBeCloseTo(1.12, 1);
  });
  test('the first row lifted to crest height still starts below the screen', () => {
    for (const pitch of [0, 0.1, 0.2, 0.5, 0.8]) {
      const h = 52, crest = 24;
      const below = pitch + Math.atan(gridBottom(pitch, tanHalf, h, crest) * tanHalf);
      const lifted = Math.atan((Math.tan(below) * (h - crest)) / h);
      expect(lifted).toBeGreaterThan(pitch + Math.atan(tanHalf));
    }
  });
});
