import { expect, it } from 'vitest';
import * as THREE from 'three';
import { RainShafts } from '../src/sim/rainShafts';
import type { Scene } from '../src/sim/scene';

it('tracks wet grid cells, skips dry frames and hides on low rungs', () => {
  const layers = new THREE.Group();
  const shafts = new RainShafts({ layers } as Scene, {});
  const mesh = layers.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>;
  const grid = { n: 5, step: 0.25, lon0: 0, lat0: 0, times: [], data: [], storms: [] };
  const frame = new Float32Array(100);
  shafts.update(true, grid, frame, 0);
  expect(mesh.visible).toBe(false);
  frame[12 * 4 + 3] = 3;
  shafts.update(true, grid, frame, 60);
  expect(mesh.visible).toBe(true);
  expect(mesh.geometry.instanceCount).toBe(1);
  expect(mesh.geometry.getAttribute('aCell').getX(0)).toBe(0.5);
  shafts.update(false, grid, frame, 60);
  expect(mesh.visible).toBe(false);
  shafts.update(true, grid, frame, 60);
  expect(mesh.visible).toBe(true);
  // Radar cells: one shaft each, where the cell is.
  const cells = [{ lon: 0.37, lat: 0.81, rainMm: 12, peakMm: 30, low: 0.9, mid: 0.4 }, { lon: 0.5, lat: 0.5, rainMm: 1, peakMm: 3, low: 0, mid: 0 }];
  shafts.update(true, grid, frame, 61, cells);
  expect(mesh.geometry.instanceCount).toBe(1);
  expect(mesh.geometry.getAttribute('aCell').getX(0)).toBeCloseTo(0.37);
  expect(mesh.geometry.getAttribute('aCell').getZ(0)).toBe(1);
  shafts.update(true, grid, frame, 62, null);
  expect(mesh.geometry.getAttribute('aCell').getX(0)).toBe(0.5);
  shafts.dispose();
  expect(layers.children).toHaveLength(0);
});
