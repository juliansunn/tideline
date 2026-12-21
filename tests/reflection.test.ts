import { expect, test } from 'vitest';
import * as THREE from 'three';
import { Reflection } from '../src/sim/reflection';

test('reflection reuse tolerates subpixel drift relative to the last draw only', () => {
  const r = new Reflection(), view = new THREE.PerspectiveCamera();
  view.position.y = 1000;
  view.lookAt(0, 0, -2000);
  view.updateMatrixWorld();
  expect(r.setup(view, 0, 0.6)).toBe(true);
  view.position.y += 0.01;
  expect(r.canReuse(view, 0, 1000)).toBe(true);
  view.position.y += 1;
  expect(r.canReuse(view, 0, 1000)).toBe(false);
  view.position.y = 1000;
  view.rotateY(0.01);
  expect(r.canReuse(view, 0, 1000)).toBe(false);
  view.rotateY(-0.01);
  view.zoom = 2;
  view.updateProjectionMatrix();
  expect(r.canReuse(view, 0, 1000)).toBe(false);
  view.position.y = 1;
  view.updateMatrixWorld();
  expect(r.setup(view, 0, 0.6)).toBe(true);
  view.position.y += 0.01;
  expect(r.canReuse(view, 0, 1000)).toBe(false);
  r.dispose();
});
