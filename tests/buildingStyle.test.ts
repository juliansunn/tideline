import { expect, test } from 'vitest';
import { buildingStyle, FootprintTags, towerSlope } from '../src/sim/buildingStyle';
import { pitchedRoof } from '../src/sim/detailBuild';

test('specific use beats subtype, zoning and size', () => {
  expect(buildingStyle({ class: 'church', subtype: 'commercial', facade_material: 'brick', num_floors: 2 }, 'industrial', 160, 7, 1))
    .toEqual({ type: 5, material: 1, floor: 35 });
  expect(buildingStyle({ subtype: 'residential' }, 'retail', 500, 16, 1).type).toBe(1);
  expect(buildingStyle({}, 'industrial', 160, 7, 1).type).toBe(4);
});

test('unmapped footprints use area, aspect ratio and height', () => {
  expect(buildingStyle({}, null, 160, 6, 1).type).toBe(0);
  expect(buildingStyle({}, null, 600, 6, 1).type).toBe(3);
  expect(buildingStyle({}, null, 600, 6, 5).type).toBe(4);
  expect(buildingStyle({}, null, 600, 60, 1).type).toBe(2);
});

test.each(['pyramidal', 'skillion', 'mansard'])('%s roof reaches the intended peak', shape => {
  const { roof } = pitchedRoof({ cx: 0, cz: 0, ux: 1, uz: 0, a: 8, b: 4 }, 6, 0.5, true, 0.35, shape);
  expect(Math.max(...roof.filter((_, i) => i % 3 === 1))).toBeCloseTo(8);
  expect(roof.length % 9).toBe(0);
});

test('only unambiguous exact footprint bounds inherit Overture tags', () => {
  const index = new FootprintTags();
  index.add([2, 3, 20, 30], { class: 'church' });
  expect(index.match(2, 3, 20, 30)?.class).toBe('church');
  expect(index.match(2, 3, 20, 31)).toBeUndefined();
  index.add([2, 3, 20, 30], { class: 'house' });
  expect(index.match(2, 3, 20, 30)).toBeUndefined();
});

test('tower facets slope down along the mapped compass bearing, above the podium', () => {
  const points = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 0, z: 10 }];
  const tags = { roof_shape: 'skillion', roof_direction: 90, roof_height: 362 };
  const slope = towerSlope(points, tags, 34, 417)!;
  expect(slope.height(0, 0)).toBeCloseTo(417);
  expect(slope.height(5, 0)).toBeCloseTo(236);
  expect(slope.height(10, 0)).toBeCloseTo(55);
  expect(towerSlope(points, tags, 60, 417)).toBeUndefined();
  expect(towerSlope(points, { ...tags, roof_direction: undefined }, 34, 417)).toBeUndefined();
});
