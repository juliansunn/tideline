import { expect, test } from 'vitest';
import { MAP_INLAND, MAP_LAND, MAP_NONE, MAP_OCEAN } from '../src/sim/flood';
import { shapeOcean } from '../src/sim/terrarium';

test('deck and surface returns become a continuous shelf only in mapped ocean', () => {
  const map = Uint8Array.of(MAP_NONE, MAP_INLAND, MAP_LAND, MAP_OCEAN, MAP_OCEAN, MAP_OCEAN, MAP_OCEAN);
  const heights = Float32Array.of(0, -7, 0.25, 2, 0, 18, -1);
  shapeOcean(heights, map, 7, 15);
  expect([...heights.slice(0, 3)]).toEqual([-15, -7, 0.25]);
  for (let i = 3; i < 6; i++) expect(heights[i]).toBeCloseTo(-(i - 2.5) * 0.6);
  expect(heights[6]).toBe(-1);
});

test('padded tiles agree with the full shelf, including diagonal shore distances', () => {
  const map = new Uint8Array(100 * 5).fill(MAP_OCEAN);
  map[4 * 100 + 70] = MAP_LAND;
  const whole = new Float32Array(map.length);
  shapeOcean(whole, map, 100, 12);
  expect(whole[3 * 100 + 69]).toBeCloseTo(-(Math.SQRT2 - 0.5) * 0.48);
  expect(whole[0]).toBe(-15);
  for (const start of [0, 18]) {
    const part = new Float32Array(82 * 5);
    shapeOcean(part, Uint8Array.from(part, (_, i) => map[Math.floor(i / 82) * 100 + start + i % 82]), 82, 12);
    for (let y = 0; y < 5; y++) {
      const x = start ? 50 : 0;
      const offset = y * 82 + x - start;
      expect(part.slice(offset, offset + 50)).toEqual(whole.slice(y * 100 + x, y * 100 + x + 50));
    }
  }
});
