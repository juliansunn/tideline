import { expect, test } from 'vitest';
import { roofProfile } from '../src/sim/roofProfiles';

const ring = [{x:0,z:0}, {x:12,z:0}, {x:12,z:8}, {x:0,z:8}, {x:0,z:0}];

test.each(['dome','cone','onion','round','pyramidal'])('%s meets elevated walls and preserves the peak at both detail levels', shape => {
  for (const lite of [false, true]) {
    const {roof, gable, eave} = roofProfile(ring, shape, 9, 60, 75, lite)!;
    expect(eave).toBe(66);
    expect(roof.length % 9).toBe(0);
    expect(gable.length > 0).toBe(shape === 'round');
    const heights = roof.filter((_,i) => i%3 === 1);
    expect(Math.max(...heights)).toBeCloseTo(75);
    expect(Math.min(...heights)).toBeCloseTo(eave);
  }
});

test('rounded tile heights never push a dome through the supporting structure', () => {
  expect(roofProfile(ring, 'dome', 8, 238, 245, false)?.eave).toBe(238);
});

test('skip degenerate and unsupported footprints', () => {
  expect(roofProfile(ring, 'flat', 10, 0, 40, false)).toBeUndefined();
  expect(roofProfile(ring.map(p => ({...p, x:0})), 'dome', 10, 0, 40, false)).toBeUndefined();
});
