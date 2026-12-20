import { expect, test, vi } from 'vitest';
import { HALO, mergeSurveys } from '../src/data/bathymetry';
import { surveyGrid } from '../src/data/elevation';
import { blendCoast } from '../src/sim/terrain/coastal';
import { isSea } from '../src/sim/terrain/waterMask';
import { MAP_NONE, MAP_OCEAN, findOceanSeeds, flood } from '../src/sim/flood';
import { shapeOcean } from '../src/sim/terrarium';

test('a NOAA overlap eases bathymetry without moving dry land or filling holes', () => {
  const grid = new Float32Array(40).fill(-120);
  grid[0] = grid[1] = NaN;
  grid[39] = 4;
  const backup = new Float32Array(40).fill(-60);
  backup[0] = NaN;
  mergeSurveys(grid, backup, 40);
  expect(grid[0]).toBeNaN();
  expect(grid[1]).toBe(-60);
  expect(grid[2]).toBeGreaterThan(-61);
  expect(grid[9]).toBe(-90);
  expect(grid[17]).toBe(-120);
  expect(grid[39]).toBe(4);
});

test('adjacent tiles see the same survey edge even when only one has holes', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    const q = new URL(url).searchParams;
    const [w, h] = q.get('size')!.split(',').map(Number);
    const [x] = q.get('bbox')!.split(',').map(Number);
    const heights = Float32Array.from({ length: w * h }, (_, i) => x + i % w < 20 ? -90 : -99999);
    return new Response(heights);
  });
  try {
    const tile = async (x: number) => {
      const { grid, edge } = await surveyGrid([x, 0, x + 16, 1], 16, 1);
      return blendCoast(new Float32Array(16).fill(-50), grid, 16, edge);
    };
    const a = await tile(0), b = await tile(16);
    expect(a[0]).toBe(-90);
    expect(a[20 - HALO / 2]).toBe(-70);
    expect(a[15]).toBeLessThan(b[0]);
    expect(b[0] - a[15]).toBeLessThan(4);
    expect(b[4]).toBe(-50);
  } finally { vi.unstubAllGlobals(); }
});

test('coarse deep ocean is retained with and without mapped water', () => {
  const depths = Float32Array.of(-80, -900, -10950);
  shapeOcean(depths, Uint8Array.of(MAP_OCEAN, MAP_NONE, MAP_OCEAN), 3, 15);
  expect([...depths]).toEqual([-80, -900, -10950]);
});

test('falling sea cuts off a basin, leaves lakes alone, and follows the tide', () => {
  const e = Float32Array.of(2,2,2,2,2, -20,-5,-10,-10,2, 2,2,2,2,2);
  const mask = (level: number) => flood(e, 5, 3, findOceanSeeds(e, 5, 3, level - 0.5), level, 0, 0).wet;
  expect(mask(-4)).toBe(4);
  expect(mask(-6)).toBe(1);
  expect(mask(-11000)).toBe(0);
  expect(mask(1)).toBe(4);
  expect(isSea(-6, 1, 0, 1.5, -7, -6.5)).toBe(false);
  expect(isSea(-6, 1, 0, 1.5, -7, -5.5)).toBe(true);
  expect(isSea(-20, 0, 1, 1.5, -7, -6.5)).toBe(false);
  expect(isSea(-20, 0, 0, 1.5, -7, -6.5)).toBe(false);
});
