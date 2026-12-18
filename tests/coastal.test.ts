import { afterEach, expect, test, vi } from 'vitest';
import { coastalGrid } from '../src/data/elevation';
import { blendCoast, coastalCandidate } from '../src/sim/terrain/coastal';

const coast: [number, number, number, number] = [-122.07, 36.94, -121.99, 36.98];

afterEach(() => vi.unstubAllGlobals());

test('skip distant regions and high terrain, keep low and uncertain US coasts', () => {
  for (const [lat, lon] of [[35.68,139.76], [-33.9,18.4], [-22.9,-43.2], [46.58,12.01]]) {
    expect(coastalCandidate([lon, lat, lon + .1, lat + .1])).toBe(false);
  }
  expect(coastalCandidate([-120.1,38.9,-120,39], Float32Array.of(1897, 1901))).toBe(false);
  expect(coastalCandidate(coast)).toBe(true);
  expect(coastalCandidate(coast, Float32Array.of(204, -12))).toBe(true);
});

test('prefer measured depths and retain holes through both NOAA layers', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(Float32Array.of(-7, -99999, NaN, 8)))
    .mockResolvedValueOnce(new Response(Float32Array.of(1, 0, -99999, 9)));
  vi.stubGlobal('fetch', fetch);
  const { grid, sources } = await coastalGrid(coast, 2, 2);
  expect([...grid]).toEqual([-7, 0, NaN, 8]);
  expect(sources).toHaveLength(2);
});

test('empty surveys and failed services are distinguishable', async () => {
  vi.stubGlobal('fetch', async () => new Response(Float32Array.of(-99999)));
  expect((await coastalGrid(coast, 1, 1)).sources).toEqual([]);
  vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
  await expect(coastalGrid(coast, 1, 1)).rejects.toThrow();
});

test('survey edges and holes meet global terrain without steps or lost interior depths', () => {
  const base = new Float32Array(17 * 17).fill(3);
  const detail = new Float32Array(base.length).fill(-5);
  const mid = 8 * 17;
  detail[mid + 8] = NaN;
  const result = blendCoast(base, detail, 17);
  expect([...result.slice(mid, mid + 17)]).toEqual([3,1,-1,-3,-5,-3,-1,1,3,1,-1,-3,-5,-3,-1,1,3]);
  expect(result[mid + 8 + 17]).toBe(1);
  expect(result[mid + 8 - 17]).toBe(1);
  expect(base.every(h => h === 3)).toBe(true);
});
