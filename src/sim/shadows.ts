// Sun shadows from the 3D detail (buildings, bridges, trees) onto everything
// near the eye: one orthographic depth map along the key light, centred ahead
// of the eye and snapped to its own texels so it doesn't shimmer as the eye
// moves. The terrain's own shadows are baked (lighting.ts); this adds what the
// heightmap can't know about. Casters draw with their own vertex shaders (the
// ground map, fades and curvature stay the same) and an empty fragment shader.
// Receivers call sunShadow() (shaders.ts COMMON).

import * as THREE from 'three';

const DEPTH_FS = /* glsl */ `
precision highp float;
out highp vec4 fragColor;
void main() { fragColor = vec4(1.0); }`;

/** Metres from the centre to the light's camera (its depth range is twice that). */
const BACK = 4000;

export class SunShadow {
  rt: THREE.WebGLRenderTarget;
  readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, BACK * 2);
  /** world → shadow map (uv, depth in 0..1) */
  readonly matrix = new THREE.Matrix4();
  /** Half the side of the square covered, metres. */
  radius = 1000;
  private depthMats = new WeakMap<THREE.Material, THREE.RawShaderMaterial>();
  private hidden: THREE.Object3D[] = [];
  private swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  private readonly bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  private readonly v = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly look = new THREE.Matrix4();

  constructor(public size: number) {
    this.rt = SunShadow.target(size);
  }

  private static target(size: number) {
    const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    depth.compareFunction = THREE.LessEqualCompare; // sampler2DShadow: hardware 2×2 compare + bilinear
    depth.minFilter = depth.magFilter = THREE.LinearFilter;
    return new THREE.WebGLRenderTarget(size, size, { depthTexture: depth, depthBuffer: true, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  }

  resize(size: number) {
    if (size === this.size) return;
    this.rt.dispose();
    this.size = size;
    this.rt = SunShadow.target(size);
  }

  get texture() {
    return this.rt.depthTexture!;
  }

  /** World metres per shadow-map texel. */
  get texel() {
    return (2 * this.radius) / this.size;
  }

  private depthMat(m: THREE.Material) {
    let d = this.depthMats.get(m);
    if (!d) {
      const src = m as THREE.RawShaderMaterial;
      d = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: src.vertexShader, fragmentShader: DEPTH_FS, uniforms: src.uniforms, side: src.side });
      this.depthMats.set(m, d);
    }
    return d;
  }

  /** Places the light's camera: looking along -toSun at centre, covering radius. */
  place(centre: THREE.Vector3, toSun: THREE.Vector3, radius: number) {
    this.radius = radius;
    const s = toSun;
    const upRef = Math.abs(s.y) > 0.98 ? this.v.set(1, 0, 0) : this.v.set(0, 1, 0);
    // A view basis that depends only on the sun: snap the centre to whole texels in it.
    this.look.lookAt(s, new THREE.Vector3(0, 0, 0), upRef);
    this.right.setFromMatrixColumn(this.look, 0);
    this.up.setFromMatrixColumn(this.look, 1);
    const t = this.texel;
    const cx = centre.dot(this.right), cy = centre.dot(this.up);
    const c = centre.clone()
      .addScaledVector(this.right, Math.round(cx / t) * t - cx)
      .addScaledVector(this.up, Math.round(cy / t) * t - cy);
    const cam = this.cam;
    cam.left = -radius; cam.right = radius; cam.top = radius; cam.bottom = -radius;
    cam.near = 1; cam.far = BACK * 2;
    cam.position.copy(c).addScaledVector(s, BACK);
    cam.quaternion.setFromRotationMatrix(this.look);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    this.matrix.multiplyMatrices(this.bias, cam.projectionMatrix).multiply(cam.matrixWorldInverse);
  }

  /** Draws the casters under root (meshes with userData.caster) into the depth map. */
  render(renderer: THREE.WebGLRenderer, root: THREE.Object3D) {
    root.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.userData.caster) {
        this.swapped.push([m, m.material]);
        m.material = this.depthMat(m.material as THREE.Material);
      } else this.hidden.push(m);
    });
    for (const o of this.hidden) o.visible = false;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.clear(false, true, false);
    renderer.render(root, this.cam);
    renderer.setRenderTarget(prev);
    for (const o of this.hidden) o.visible = true;
    for (const [m, mat] of this.swapped) m.material = mat;
    this.hidden.length = 0;
    this.swapped.length = 0;
  }

  dispose() {
    this.rt.dispose();
  }
}
