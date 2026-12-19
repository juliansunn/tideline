import { describe, expect, it } from 'vitest';
import { coarseTrees, treeFootprint } from '../src/sim/treeLod';

describe('tree geometry selection', () => {
  const pixelAngle = 2 * Math.tan(Math.PI / 8) / 750;

  it('simplifies trees below a high camera while retaining detail when zoomed in', () => {
    const footprint = treeFootprint(1, 1000, pixelAngle);
    expect(coarseTrees(footprint, false)).toBe(true);
    expect(coarseTrees(treeFootprint(1, 1000, pixelAngle / 2), true)).toBe(false);
  });

  it('allows for crowns above the ground estimate and hills above the camera', () => {
    expect(treeFootprint(300, 440, pixelAngle)).toBeCloseTo(500 * pixelAngle);
    expect(treeFootprint(300, -500, pixelAngle)).toBeCloseTo(300 * pixelAngle);
  });

  it('does not toggle geometry when hovering near the threshold', () => {
    expect(coarseTrees(0.95, false)).toBe(false);
    expect(coarseTrees(0.95, true)).toBe(true);
    expect(coarseTrees(0.8, true)).toBe(false);
  });
});
