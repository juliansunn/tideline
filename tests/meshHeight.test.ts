import { describe, expect, it } from 'vitest';
import { gridMeshHeight } from '../src/sim/meshHeight';

describe('gridMeshHeight', () => {
  // 2×2 vertices: a=0 (0,0), b=10 (1,0), c=20 (0,1), d=100 (1,1).
  const v = (i: number, j: number) => [[0, 10], [20, 100]][j][i];
  it('hits the vertices', () => {
    expect(gridMeshHeight(0, 0, 2, 2, v)).toBe(0);
    expect(gridMeshHeight(1, 1, 2, 2, v)).toBe(100);
  });
  it('is linear on each triangle of the b–c split (not bilinear)', () => {
    expect(gridMeshHeight(0.5, 0.5, 2, 2, v)).toBeCloseTo(15); // on the diagonal: mean of b and c
    expect(gridMeshHeight(0.25, 0.25, 2, 2, v)).toBeCloseTo(7.5); // triangle a, b, c
    expect(gridMeshHeight(0.75, 0.75, 2, 2, v)).toBeCloseTo(0.25 * 20 + 0.25 * 10 + 0.5 * 100); // triangle b, c, d
  });
});
