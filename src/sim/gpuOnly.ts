// Static data the GPU has a copy of needn't stay in JS memory too: these free
// the CPU copy right after the upload. Only for data that is never updated.
import type * as THREE from 'three';

/** Every attribute (and the index) of a geometry. Bounding volumes need the
 *  data, so the sphere is set (or computed) first. */
export function gpuOnly(g: THREE.BufferGeometry, sphere?: THREE.Sphere) {
  if (sphere) g.boundingSphere = sphere;
  else if (!g.boundingSphere) g.computeBoundingSphere();
  const drop = function (this: THREE.BufferAttribute) { (this as { array: unknown }).array = null; };
  for (const a of Object.values(g.attributes)) (a as THREE.BufferAttribute).onUpload(drop);
  g.index?.onUpload(drop);
  return g;
}

/** A data texture whose contents are uploaded once (or whose data is handed
 *  over fresh each time it changes). */
export function gpuOnlyTex<T extends THREE.DataTexture>(t: T) {
  t.onUpdate = () => { (t.image as { data: unknown }).data = null; };
  return t;
}
