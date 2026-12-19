import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { FarShadow, SunShadow } from '../src/sim/shadows';

const sun = new THREE.Vector3(0.6, 0.8, 0);
const renderer = {
  getRenderTarget: () => null,
  setRenderTarget() {},
  clear() {},
  render() {},
} as unknown as THREE.WebGLRenderer;

describe('far sun shadows', () => {
  test('covers a town 3 km from the centre beyond the near map', () => {
    const near = new SunShadow(2048);
    const far = new FarShadow();
    const root = new THREE.Group();
    const building = new THREE.Mesh(new THREE.BoxGeometry(12, 10, 8), new THREE.RawShaderMaterial());
    building.geometry.computeBoundingSphere();
    building.userData.caster = true;
    building.position.z = 3000;
    root.add(building);
    near.place(new THREE.Vector3(), sun, 1800);
    near.render(renderer, root, 0);
    far.update(renderer, root, 0, new THREE.Vector3(), sun);
    expect(near.drawn).toBe(0);
    expect(far.drawn).toBe(1);
    const uvz = building.position.clone().applyMatrix4(far.matrix);
    for (const x of uvz.toArray()) expect(Math.min(x, 1 - x)).toBeGreaterThan(0.08);
    near.dispose();
    far.dispose();
  });

  test('holds the projection until refresh and snaps motion to whole texels', () => {
    const far = new FarShadow(), root = new THREE.Group(), centre = new THREE.Vector3();
    far.update(renderer, root, 0, centre, sun);
    const initial = far.matrix.clone();
    for (let i = 1; i <= 11; i++) {
      centre.z += 10;
      far.update(renderer, root, i, centre, sun);
      expect(far.matrix.equals(initial)).toBe(true);
    }
    far.update(renderer, root, 12, centre, sun);
    expect(far.draws).toBe(2);
    const dx = (far.matrix.elements[12] - initial.elements[12]) * far.size;
    expect(Math.abs(dx)).toBeGreaterThan(1);
    expect(dx).toBeCloseTo(Math.round(dx), 8);
    far.dispose();
  });

  test('slow pans never schedule both passes on the same frame after startup', () => {
    const far = new FarShadow(), root = new THREE.Group(), centre = new THREE.Vector3();
    far.update(renderer, root, 0, centre, sun);
    let near = 0;
    for (let frame = 1; frame <= 60; frame++) {
      const before = far.draws;
      centre.x++;
      far.update(renderer, root, frame, centre, sun);
      if (far.nearDue()) {
        expect(far.draws).toBe(before);
        near++;
      }
    }
    expect(near).toBe(20);
    expect(far.draws).toBe(6);
    far.dispose();
  });

  test('small pans keep the far texture until terrain or eye coverage changes', () => {
    const far = new FarShadow(), root = new THREE.Group(), centre = new THREE.Vector3();
    const eye = new THREE.Vector3();
    expect(far.size).toBe(1024);
    for (let i = 0; i <= 60; i++) {
      centre.x = eye.x = i;
      far.update(renderer, root, 1, centre, sun, eye);
    }
    expect(far.draws).toBe(1);
    for (let i = 0; i < 12; i++) far.update(renderer, root, 2, centre, sun, eye);
    expect(far.draws).toBe(2);
    eye.z += 100;
    for (let i = 0; i < 12; i++) far.update(renderer, root, 2, centre, sun, eye);
    expect(far.draws).toBe(3);
    far.dispose();
  });

  test('distant trees track changes in coverage without redrawing for each thinned instance', () => {
    const far = new FarShadow(), root = new THREE.Group(), centre = new THREE.Vector3();
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.userData.full = 1000;
    const trees = new THREE.Mesh(geometry, new THREE.RawShaderMaterial());
    trees.userData.caster = 'tile';
    root.add(trees);
    for (let i = 0; i <= 24; i++) {
      geometry.instanceCount = 1000 - i;
      far.update(renderer, root, 0, centre, sun);
    }
    expect(far.draws).toBe(1);
    root.remove(trees);
    for (let i = 0; i < 12; i++) far.update(renderer, root, 0, centre, sun);
    expect(far.draws).toBe(2);
    expect(far.drawn).toBe(0);
    far.dispose();
  });

  test('jumps and fast sun movement bypass throttling, unchanged frames remain cached', () => {
    const far = new FarShadow(), root = new THREE.Group(), centre = new THREE.Vector3();
    for (let i = 0; i < 13; i++) far.update(renderer, root, 0, centre, sun);
    expect(far.draws).toBe(1);
    centre.x += 1000;
    far.update(renderer, root, 0, centre, sun);
    expect(far.draws).toBe(2);
    far.update(renderer, root, 0, centre, new THREE.Vector3(0, 1, 0));
    expect(far.draws).toBe(3);
    far.dispose();
  });
});
