import { afterEach, expect, test, vi } from 'vitest';
import { World } from '../src/sim/world';
import { MAP_LAND, MAP_OCEAN } from '../src/sim/flood';
import { MASK_PX } from '../src/sim/terrain/waterMask';

vi.mock('../src/sim/terrarium', () => ({
  terrariumGrid: async (_box: number[], w: number, h: number, z: number) => {
    if (z !== 12) return null; // Keep the sketch in place.
    const heights = new Float32Array(w * h).fill(22);
    heights.fill(0.25, w * (h / 2));
    return heights;
  },
}));

afterEach(() => vi.unstubAllGlobals());

test('a late ocean mask submerges a cliff-smeared sketch and restores low mapped land', async () => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) });
  const world = new World({
    band: 0, ci: 0, cj: 0, dLon: 0.04, dLat: 0.04,
    res: 2, imgW: 64, latRef: 0, navd88: 1,
  });
  world.simulationOnly = true;
  await world.sketch();
  world.start(1, false);
  const ocean = world.th * world.W + world.tw;
  const land = (world.th * 2 - 1) * world.W + world.tw * 2 - 1;
  expect(world.elev[ocean]).toBe(23);
  expect(world.elev[land]).toBeLessThan(0);
  world.landFrom = async () => ({
    ocean: Uint8Array.from({ length: MASK_PX ** 2 }, (_, i) => i % MASK_PX < MASK_PX / 2 ? 255 : 0),
    lake: new Uint8Array(MASK_PX ** 2),
    image: { close() {} } as ImageBitmap,
  });
  world.schedule();
  await vi.waitFor(() => expect(world.land[ocean]).toBe(MAP_OCEAN));
  expect(world.elev[ocean]).toBeLessThan(0);
  expect(world.land[land]).toBe(MAP_LAND);
  expect(world.elev[land]).toBe(1.25);
  world.rebuild();
  expect(world.elev[ocean]).toBeLessThan(0);
  world.dispose();
});
