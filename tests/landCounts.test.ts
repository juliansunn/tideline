import { expect, test } from 'vitest';
import { Engine } from '../src/sim/engine';
import { countLand, erodeLand, MAP_INLAND, MAP_LAND, MAP_OCEAN, SHORE_BUFFER_M } from '../src/sim/flood';

const reference = (map: Uint8Array) => ({
  land: map.filter(v => v === MAP_LAND).length,
  ocean: map.filter(v => v === MAP_OCEAN).length,
});

test('counts solid runs, mixed cells and trailing bytes in any row slice', () => {
  const map = Uint8Array.of(1, 1, 1, 1, 2, 2, 2, 2, 0, 3, 1, 2, 0, 0, 0, 0, 1, 2, 3);
  for (let start = 0; start <= map.length; start++) {
    for (let end = start; end <= map.length; end++) {
      const band = map.subarray(start, end);
      expect(countLand(band)).toEqual(reference(band));
    }
  }
});

test('land snapshot, sea classification and shore mask agree after narrow and wide edits', () => {
  const width = 51, height = 20;
  const land = new Uint8Array(width * height).fill(MAP_LAND);
  const engine = {
    info: { terrain: { width, height } }, cellM: SHORE_BUFFER_M, land, landVer: 0,
    landSeen: null, landCore: null, openSea: true, landCounts: { land: 0, ocean: 0 },
  };
  const check = () => {
    Engine.prototype['refreshLand'].call(engine as unknown as Engine);
    const counts = reference(land);
    expect(engine.landCounts).toEqual(counts);
    expect(engine.landSeen).toEqual(land);
    expect(engine.openSea).toBe(!counts.land || counts.ocean > land.length * 0.002);
    expect(engine.landCore).toEqual(counts.land ? erodeLand(land, width, height, 1) : null);
  };
  check();
  land.fill(MAP_OCEAN, width, width + 2);
  check();
  land[width + 2] = MAP_OCEAN;
  check();
  land.fill(MAP_INLAND, width, 11 * width);
  check();
  land.fill(0);
  check();
  land.fill(MAP_LAND, 19 * width);
  check();
  const version = engine.landVer;
  check();
  expect(engine.landVer).toBe(version);
});
