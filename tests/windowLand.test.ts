import { afterEach, expect, test, vi } from 'vitest';
import { TILE, World } from '../src/sim/world';
import { MAP_INLAND } from '../src/sim/flood';
import { MASK_PX } from '../src/sim/terrain/waterMask';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// East of the 3×3 window. The fallback DEM already decoded the water tiles.
function setup() {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillRect() {}, drawImage() {} }) }) });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => cb(0));
  const world = new World({
    band: 0, ci: 0, cj: 0, dLon: 0.04, dLat: 0.04,
    res: 2, imgW: 64, latRef: 0, navd88: 0,
  });
  const mask = {
    ocean: new Uint8Array(MASK_PX ** 2),
    lake: new Uint8Array(MASK_PX ** 2).fill(255),
    image: { close() {} } as ImageBitmap,
  };
  const heights = new Float32Array(TILE.w * TILE.h).fill(24);
  heights.fill(-20, 3 * heights.length / 4);
  world['full'].set('2,0', heights);
  for (const x of [4097, 4098]) for (const y of [4095, 4096]) {
    world['masks'].set(`13/${x}/${y}`, Promise.resolve(mask));
  }
  world.landFrom = vi.fn(async () => mask);
  world.onChange = vi.fn();
  return world;
}

test('an incoming mask is ready on the first shifted frame, including lake heights', async () => {
  const w = setup();
  await w.prepareLand(1, 0);
  expect(w.land.some(Boolean)).toBe(false);
  expect(w.onChange).not.toHaveBeenCalled();
  expect(w.landFrom).not.toHaveBeenCalled();
  vi.spyOn(w, 'schedule').mockImplementation(() => {});
  w['coarse'].set('1,0', new Float32Array(360 * 240));
  w.shift(1, 0);
  const bed = (2 * w.th - 1) * w.W + 2 * w.tw;
  expect(w.land[bed]).toBe(MAP_INLAND);
  expect(w.elev[bed]).toBe(24);
  w.dispose();
});

test('incomplete coverage leaves the normal fetch path available', async () => {
  const w = setup();
  w['masks'].delete('13/4097/4095');
  await w.prepareLand(1, 0);
  expect(w.landFrom).not.toHaveBeenCalled();
  expect(w['landTiles'].has('2,0')).toBe(false);
  await w['loadLand'](2, 0);
  expect(w.landFrom).toHaveBeenCalledTimes(1);
  expect(w['landTiles'].get('2,0')?.[0]).toBe(MAP_INLAND);
  w.dispose();
});

test('a window shift during preparation discards the partial result', async () => {
  const w = setup();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { w.ci++; cb(0); });
  await w.prepareLand(1, 0);
  expect(w['landTiles'].size).toBe(0);
  expect(w.onChange).not.toHaveBeenCalled();
  w.dispose();
});
