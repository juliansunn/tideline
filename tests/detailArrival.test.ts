import { expect, it } from 'vitest';
import * as THREE from 'three';
import { Detail } from '../src/sim/detail';
import { FLAT, ABS, PIER, packSolids } from '../src/sim/solids';
import { latOfY, lonOfX } from '../src/sim/terrain/tiles';

it('activates walls, roofs and piers at full size and waits for replacement trees independently', () => {
  const block = (x: number, flags: number) => ({
    ring: [[-10, -10], [10, -10], [10, 10], [-10, 10]].map(([dx, dz]) => ({ x: x + dx, z: 500 + dz })),
    bottom: 0, top: 10, ground: 0, ax: x, az: 500, flags,
  });
  const solids = packSolids({ w: 1900, h: 1900,
    solids: [block(500, FLAT), block(600, ABS | PIER | FLAT)], trees: [700, 500, 0, 20, 1, 1] });
  const tile = { solids, fade: 0.49, treeFade: 0, scale: [1, 1] };
  // One z14 tile. Exercise the real Detail queries without compiling GPU materials.
  const farField = { scale: { x: 1, y: 1 }, toLocal: () => [0, 0],
    lonLat: () => [lonOfX(2638.5, 14), latOfY(6380.5, 14)] };
  const d: Detail = Object.assign(Object.create(Detail.prototype), {
    enabled: true, scene: { farField, exag: 1, groundAt: () => 0 }, tiles: new Map([['2638/6380', tile]]),
  });
  expect(d.hitAt(500, 5, 500)).toBeNull();
  expect(d.roofAt(500, 500, 15)).toBeNull();
  tile.fade = 0.5;
  expect(d.hitAt(500, 5, 500)).toBe('building');
  expect(d.roofAt(500, 500, 15)).toBe(10);
  expect(d.hitAt(600, 5, 500)).toBe('pier');
  tile.fade = 1;
  expect(d.hitAt(700, 10, 500)).toBeNull();
  tile.treeFade = 0.5;
  expect(d.hitAt(700, 10, 500)).toBe('tree');
  expect(d.hitAt(700, 10, 500, false)).toBeNull();
});

it('restores the main tree range after reflection without changing already coarse trees', () => {
  const uReflPass = { value: 0 };
  const detail = Object.assign(Object.create(Detail.prototype), { scene: { shared: { uReflPass } } });
  const g = new THREE.BufferGeometry();
  g.setIndex([0, 1, 2, 3, 4, 5, 0, 1, 2]);
  g.userData = { fullIndices: 6, coarseMirror: true };
  g.setDrawRange(0, 6);
  const draw = { geometry: g, onBeforeRender() {}, onAfterRender() {} };
  detail.installTreeMirror(draw);
  const full = { start: 0, count: 6 }, coarse = { start: 6, count: 3 };
  draw.onBeforeRender();
  expect(g.drawRange).toEqual(full);
  draw.onAfterRender();
  uReflPass.value = 1;
  draw.onBeforeRender();
  expect(g.drawRange).toEqual(coarse);
  draw.onAfterRender();
  expect(g.drawRange).toEqual(full);
  g.setDrawRange(6, 3);
  draw.onBeforeRender();
  draw.onAfterRender();
  expect(g.drawRange).toEqual(coarse);
});
