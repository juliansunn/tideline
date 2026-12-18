import { afterEach, expect, test, vi } from 'vitest';
import { gridDLon, gridIndex, GRID_DLAT } from '../src/data/grid';
import { World, TILE } from '../src/sim/world';
import { Workers, type TileResult } from '../src/sim/terrain/workers';

vi.mock('../src/sim/terrarium', () => ({
  terrariumGrid: async (_box: number[], w: number, h: number) => new Float32Array(w * h).fill(6),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each([false, true])('NOAA cannot delay the sketch or visible heights (stream=%s)', async stream => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) });
  const result = Promise.withResolvers<TileResult>();
  const jobs = vi.spyOn(Workers.prototype, 'run').mockImplementation(async m => m.kind === 'grid' ? result.promise : {});
  const { band, i, j } = gridIndex(36.962, -122.02);
  const world = new World({
    band, ci: i, cj: j, dLon: gridDLon(band), dLat: GRID_DLAT,
    res: 2, imgW: 64, latRef: 36.962, navd88: 0,
  });
  world.simulationOnly = stream;
  await world.sketch();
  expect(jobs.mock.calls.some(([m]) => m.kind === 'grid')).toBe(false);
  world.start(1);
  const center = (world.H / 2) * world.W + world.W / 2;
  expect(world.elev[center]).toBe(7);
  await vi.advanceTimersByTimeAsync(0);
  expect(world.tileReady()).toEqual(Array(9).fill(1));
  expect(world.refining).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(90000);
  expect(world.elev[center]).toBe(7);
  world.setDatum(2);
  result.resolve({ elev: new Float32Array(TILE.w * TILE.h).fill(-4), sources: ['NOAA'] });
  await vi.advanceTimersByTimeAsync(0);
  expect(world.elev[center]).toBe(-2);
  expect(world.refining).toBe(0);
  world.dispose();
});
