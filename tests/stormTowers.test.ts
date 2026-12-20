import { expect, test } from 'vitest';
import * as THREE from 'three';
import type { Scene } from '../src/sim/scene';
import { StormTowers } from '../src/sim/stormTowers';

test('storm cores switch between instanced deck and volume without stale towers', () => {
  const layers = new THREE.Group();
  const uniforms: Record<string, THREE.IUniform> = {};
  const towers = new StormTowers({ layers } as Scene, uniforms);
  const mesh = layers.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>;
  const cells = [{ x: 30, z: -10, strength: 0.5 }];
  towers.update(cells, false);
  expect(mesh.visible).toBe(true);
  expect(mesh.geometry.instanceCount).toBe(1);
  towers.update(cells, true);
  expect(mesh.visible).toBe(false);
  expect(uniforms.uTowerCount.value).toBe(1);
  expect(uniforms.uTowers.value[0].toArray()).toEqual([30, -10, 0.5]);
  towers.update([], false);
  expect(mesh.visible).toBe(false);
  expect(uniforms.uTowerCount.value).toBe(0);
  towers.dispose();
  expect(layers.children).toHaveLength(0);
});
