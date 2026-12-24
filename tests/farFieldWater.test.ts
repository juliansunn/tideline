import { expect, test } from 'vitest';
import { Vector2, Vector4 } from 'three';
import { Scene } from '../src/sim/scene';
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

test('keeps water continuous across successive window shifts and local after a distant jump', () => {
  const far = Object.assign(Object.create(FarField.prototype), { origin: new Vector4(), scale: new Vector2() });
  const offset = new Vector2();
  const scene = Object.assign(Object.create(Scene.prototype), {
    far, extent: [18000, 12000], width: 2880, height: 1920, uniforms: { uOceanOffset: { value: offset } },
  }) as Scene;
  for (let i = 0; i <= 40; i++) {
    const west = -122 + i * 0.06;
    scene.setGeo([west, 37, west + 0.18, 37.108]);
    expect(offset.x).toBeCloseTo((18000 / 2879) * 960 * i); // a tile is 960 whole cells
  }
  scene.setGeo([-156, 19.6, -155.82, 19.708]);
  expect(offset.length()).toBeCloseTo(0);
});
