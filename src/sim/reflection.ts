// Planar reflection for water: the scene drawn once more, from the camera
// mirrored in the water's plane, into a smaller target the water shaders
// sample (waterShade in shaders.ts). One plane a frame: the lake or sea the
// camera looks at (Scene.waterPlane). The math is three's Reflector: a
// mirrored camera (no winding flip) and an oblique near plane at the water,
// so nothing under the surface draws into its reflection.

import * as THREE from 'three';

export class Reflection {
  readonly rt: THREE.WebGLRenderTarget;
  /** world → reflection texture uv (xy / w) */
  readonly texMatrix = new THREE.Matrix4();
  readonly cam = new THREE.PerspectiveCamera();
  private size = new THREE.Vector2();
  private n = new THREE.Vector3(0, 1, 0);
  private p = new THREE.Vector3();
  private eye = new THREE.Vector3();
  private look = new THREE.Vector3();
  private rot = new THREE.Matrix4();
  private plane = new THREE.Plane();
  private clip = new THREE.Vector4();
  private q = new THREE.Vector4();
  private v = new THREE.Vector3();
  private t = new THREE.Vector3();

  constructor() {
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, depthBuffer: true });
  }

  private lastRotation = new THREE.Quaternion();
  private lastProjection = new THREE.Matrix4();

  /** Compare with the last draw so drift never accumulates. Use the nearest
   * possible water distance and allow an eighth of a drawing-buffer pixel. */
  canReuse(view: THREE.PerspectiveCamera, planeY: number, height: number) {
    const distance = view.position.y - planeY;
    const pixel = 2 / (Math.max(1, height) * view.projectionMatrix.elements[5]);
    return distance > 0 && this.lastProjection.equals(view.projectionMatrix)
      && this.eye.distanceTo(view.position) / distance + this.lastRotation.angleTo(view.quaternion) < pixel / 8;
  }

  /** Set the mirrored camera for the plane y = planeY (the plane cut a
   *  little above it, so water drawn at that height doesn't reflect itself).
   *  False when the eye isn't above the plane. */
  setup(view: THREE.PerspectiveCamera, planeY: number, cut: number) {
    this.eye.setFromMatrixPosition(view.matrixWorld);
    if (this.eye.y <= planeY + cut) return false;
    this.lastRotation.copy(view.quaternion);
    this.lastProjection.copy(view.projectionMatrix);
    this.p.set(this.eye.x, planeY, this.eye.z);
    const v = this.v.copy(this.p).sub(this.eye).reflect(this.n).negate().add(this.p); // eye mirrored
    this.rot.extractRotation(view.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.rot).add(this.eye);
    const t = this.t.copy(this.p).sub(this.look).reflect(this.n).negate().add(this.p);
    const c = this.cam;
    c.position.copy(v);
    c.up.set(0, 1, 0).applyMatrix4(this.rot).reflect(this.n);
    c.lookAt(t);
    c.near = view.near;
    c.far = view.far;
    c.updateMatrixWorld();
    c.projectionMatrix.copy(view.projectionMatrix);
    c.projectionMatrixInverse.copy(view.projectionMatrixInverse);
    this.texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.texMatrix.multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    // Oblique near plane at the water (Lengyel).
    this.plane.setFromNormalAndCoplanarPoint(this.n, this.p.set(0, planeY + cut, 0)).applyMatrix4(c.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const e = c.projectionMatrix.elements;
    this.q.set((Math.sign(this.clip.x) + e[8]) / e[0], (Math.sign(this.clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    e[2] = this.clip.x;
    e[6] = this.clip.y;
    e[10] = this.clip.z + 1;
    e[14] = this.clip.w;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    return true;
  }

  /** Keep the ladder's density on standard displays. On HiDPI, avoid
   * paying for device pixels just to blur them away in the mip chain.
   * Return the mip correction that preserves the original blur footprint. */
  resize(r: THREE.WebGLRenderer, scale: number) {
    const s = r.getDrawingBufferSize(this.size);
    const density = Math.min(scale, scale / r.getPixelRatio(), 1024 / Math.max(1, s.y), 2048 / Math.max(1, s.x));
    const w = Math.max(1, Math.round(s.x * density)), h = Math.max(1, Math.round(s.y * density));
    if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);
    return Math.log2(density / scale);
  }

  dispose() { this.rt.dispose(); }
}
