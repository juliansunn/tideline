import { expect, test } from 'vitest';
import { FarField } from '../src/sim/farField';

test('settled terrain retains its centre and meets the outer mesh at the seam', () => {
  const ring = (height: number, span: number) => ({
    shown: true, loaded: true, morph: 1, n: 1, grid: 101,
    elev: new Float32Array(256 * 256).fill(height),
    box: [-10, -10, 10, 10],
    merc: [0.5 - span, 0.5 - span, 0.5 + span, 0.5 + span],
  });
  // One degree either side of the centre along the equator.
  const fine = ring(100, 1 / 360);
  const outer = ring(20, 4 / 360);
  const field = Object.assign(Object.create(FarField.prototype), { rise: 0, rings: [fine, outer] }) as FarField;
  expect(field.heightAt(1, 0)).toBeCloseTo(100);
  Object.assign(fine, { par: outer });
  expect(field.heightAt(0, 0)).toBeCloseTo(100);
  expect(field.heightAt(0.74, 0)).toBeGreaterThan(20);
  expect(field.heightAt(0.74, 0)).toBeLessThan(100);
  expect(field.heightAt(1, 0)).toBeCloseTo(20);
});
