import { expect, test, vi } from 'vitest';
import { gridIndex, SCENE } from '../src/data/grid';
import { elevationJob } from '../src/sim/terrain/elevationJobs';

vi.mock('../src/data/elevation', () => ({
  gridTile: () => ({ bbox: [0, 0, 1, 1] }),
  surveyGrid: async (_box: number[], w: number, h: number) => {
    const grid = new Float32Array(w * h).fill(-10);
    grid[0] = NaN;
    return { grid, edge: new Uint8Array(grid.length).fill(8), sources: ['survey'] };
  },
}));

test('the window worker returns the blended survey and keeps the cached base intact', async () => {
  const base = new Float32Array(SCENE.width * SCENE.height).fill(-2);
  const result = await elevationJob({ kind: 'grid', ...gridIndex(36.962, -122.02), base });
  expect(result.elev![0]).toBe(-2);
  expect(result.elev![1]).toBe(-6);
  expect(base[1]).toBe(-2);
  expect(result.edge).toBeUndefined();
});
