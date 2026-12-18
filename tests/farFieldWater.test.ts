import { expect, test } from 'vitest';
import { bakeWater, FarField } from '../src/sim/farField';

test('majority ocean coverage removes even high DEM returns and preserves bathymetry', () => {
  const elev = new Float32Array([22, 15, -14, 23, 1900, -1]);
  bakeWater(elev, {
    ocean: Uint8Array.of(255, 128, 255, 127, 0, 0),
    lake: Uint8Array.of(0, 0, 0, 0, 255, 0),
  });
  expect([...elev.slice(0, 5)]).toEqual([0, 0, -14, 23, 1900]);
  expect(elev[5]).toBeGreaterThan(1.5); // mapped dry land behind a levee
});

test('a missing mask favors sea near the waterline without flattening hills', () => {
  const elev = new Float32Array([-3, 4, 11]);
  bakeWater(elev, null);
  expect([...elev]).toEqual([-3, 0, 11]);
});

test('new ocean replaces a raised coarse surface immediately during the loading blend', () => {
  const ring = (height: number) => ({
    shown: true, loaded: true, morph: 1, n: 1, grid: 101,
    elev: new Float32Array(256 * 256).fill(height),
    box: [-10, -10, 10, 10], merc: [0.45, 0.45, 0.55, 0.55],
  });
  const fine = { ...ring(0), morph: 0.25, par: ring(18) };
  const field = Object.assign(Object.create(FarField.prototype), { rise: 0, rings: [fine] }) as FarField;
  expect(field.heightAt(0, 0)).toBe(0);
});
