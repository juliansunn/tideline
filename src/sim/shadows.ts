// Sun shadows from the 3D detail (buildings, bridges, trees, boats) onto everything
// near the eye: orthographic depth maps along the key light, centred ahead
// of the eye and snapped to its own texels so it doesn't shimmer as the eye
// moves. The terrain's own shadows are baked (lighting.ts); this adds what the
// heightmap can't know about. Casters draw with their own vertex shaders (the
// ground map, fades and curvature stay the same) and an empty fragment shader.
// Receivers call sunShadow() (shaders.ts COMMON).
// Cheap when nothing moves: casters outside the light's box aren't drawn, and
// the pass is skipped when the box, the sun and every caster drawn are as
// they were last time (render's key).

import * as THREE from 'three';

const DEPTH_FS = /* glsl */ `
precision highp float;
out highp vec4 fragColor;
void main() { fragColor = vec4(1.0); }`;

/** Metres from the centre to the light's camera (its depth range is twice that). */
const BACK = 4000;
/** Only the light's camera sees this layer: casters join it while drawn. */
const LAYER = 7;

/** Each caster material's depth-only twin (same vertex shader and uniforms). */
const depthMats = new WeakMap<THREE.Material, THREE.RawShaderMaterial>();
export function depthMaterial(m: THREE.Material) {
  let d = depthMats.get(m);
  if (!d) {
    const src = m as THREE.RawShaderMaterial;
    // Depth only: no colour written (the target's colour buffer is never read).
    d = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, // (Trees keep their whole simple shape as casters: nearTrees.ts.)
      vertexShader: src.vertexShader.replace('GIVES_WAY = true', 'GIVES_WAY = false'), fragmentShader: DEPTH_FS, uniforms: src.uniforms, side: src.side, colorWrite: false });
    depthMats.set(m, d);
  }
  return d;
}

/** Folds a number into a running hash (FNV-1a style over its rounded value). */
const mix = (h: number, v: number) => Math.imul(h ^ (Math.round(v) | 0), 16777619) >>> 0;

export class SunShadow {
  rt: THREE.WebGLRenderTarget;
  readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, BACK * 2);
  /** world → shadow map (uv, depth in 0..1) */
  readonly matrix = new THREE.Matrix4();
  /** Half the side of the square covered, metres. */
  radius = 1000;
  private casters: THREE.Mesh[] = [];
  private swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
  private frustum = new THREE.Frustum();
  private sphere = new THREE.Sphere();
  private pv = new THREE.Matrix4();
  private origin = new THREE.Vector3();
  private c = new THREE.Vector3();
  /** Passes drawn and casters drawn in the last one (for the bench). */
  draws = 0;
  drawn = 0;
  /** Hash of what the last pass drew; -1: nothing yet. */
  private lastKey = -1;
  /** Ground height (world y) at the centre: tile bounds are taken about it. */
  private groundY = 0;
  private readonly bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  private readonly v = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly look = new THREE.Matrix4();

  constructor(public size: number, private readonly distant = false) {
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
    this.lastKey = -1;
  }

  get texture() {
    return this.rt.depthTexture!;
  }

  /** World metres per shadow-map texel. */
  get texel() {
    return (2 * this.radius) / this.size;
  }

  /** Places the light's camera: looking along -toSun at centre, covering radius. */
  place(centre: THREE.Vector3, toSun: THREE.Vector3, radius: number) {
    this.radius = radius;
    const s = toSun;
    const upRef = Math.abs(s.y) > 0.98 ? this.v.set(1, 0, 0) : this.v.set(0, 1, 0);
    // A view basis that depends only on the sun: snap the centre to whole texels in it.
    this.look.lookAt(s, this.origin, upRef);
    this.right.setFromMatrixColumn(this.look, 0);
    this.up.setFromMatrixColumn(this.look, 1);
    const t = this.texel;
    const cx = centre.dot(this.right), cy = centre.dot(this.up);
    this.groundY = centre.y;
    const c = this.c.copy(centre)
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

  /** Draws the casters under root (meshes with userData.caster; 'tile': its
   *  bounds are about the ground) that fall in the light's box into the depth
   *  map, unless they and the box are just as last time. extra: anything else
   *  the casters' shaders depend on (eye, ground map). Returns whether it drew. */
  render(renderer: THREE.WebGLRenderer, root: THREE.Object3D, extra: number) {
    const cam = this.cam;
    root.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    let key = mix(mix(mix(2166136261, extra), this.size), this.radius);
    const me = this.matrix.elements;
    for (let i = 0; i < 16; i++) key = mix(key, me[i] * 1e5);
    const list = this.casters;
    list.length = 0;
    root.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.userData.caster) return;
      const boat = m.userData.caster === 'boat' ? m as THREE.InstancedMesh : null;
      // The coarse map spans ~8 m per texel. Keep moving fleets out of
      // its cache and submit the already packed LODs to the near map.
      if (boat && (this.distant || !boat.count)) return;
      const g = m.geometry, bs = boat ? boat.boundingSphere : g.boundingSphere;
      if (bs) {
        const sp = this.sphere.copy(bs).applyMatrix4(m.matrixWorld);
        if (m.userData.caster === 'tile') sp.center.y = this.groundY; // shaders lift tiles onto the ground
        if (!this.frustum.intersectsSphere(sp)) return;
      }
      list.push(m);
      const w = m.matrixWorld.elements;
      key = mix(mix(mix(mix(mix(key, m.id), w[12] * 10), w[13] * 10), w[14] * 10), w[0] * 1e3 + w[2] * 1e4);
      // Tree thinning varies by a few instances on every pan frame. Far
      // shadows refresh it at the eye threshold. Still track tile replacement,
      // visibility, fade and changes between coarse and full tree geometry.
      if (!this.distant || !g.userData.full) {
        key = mix(key, (g as THREE.InstancedBufferGeometry).instanceCount ?? 0);
      }
      key = mix(key, g.drawRange.start); // tree level changed
      const u = (m.material as THREE.RawShaderMaterial).uniforms;
      if (boat) {
        key = mix(mix(key, boat.count), boat.userData.pose);
        // Wave tilt and swinging moorings animate in the vertex shader
        // without a matrix upload. Refresh at most 10 Hz for those alone.
        if (boat.userData.floating) {
          key = mix(key, (u.uTime?.value ?? 0) * 10);
          key = mix(key, u.uMoorHeading.value * 100);
        }
      }
      if (u?.uFade) key = mix(key, u.uFade.value * 100);
      if (u?.uFadeR) key = mix(mix(key, u.uFadeR.value.x), u.uFadeR.value.y);
    });
    if (key === this.lastKey) return false;
    this.lastKey = key;
    this.draws++;
    this.drawn = list.length;
    for (const m of list) {
      this.swapped.push([m, m.material]);
      m.material = depthMaterial(m.material as THREE.Material);
      m.layers.enable(LAYER);
    }
    cam.layers.set(LAYER);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.clear(false, true, false);
    renderer.render(root, cam);
    renderer.setRenderTarget(prev);
    for (const [m, mat] of this.swapped) { m.material = mat; m.layers.disable(LAYER); }
    this.swapped.length = 0;
    return true;
  }

  /** No map drawn at the current size yet. */
  get stale() {
    return this.lastKey === -1;
  }

  /** Forget the last pass: the next render draws whatever the key. */
  invalidate() {
    this.lastKey = -1;
  }

  dispose() {
    this.rt.dispose();
  }
}

/** High quality only. Coarse coverage to the edge of the detail layer.
 * Keep the last projection AND texture between updates. A jump or time
 * lapse can invalidate the projection before the next scheduled refresh. */
export class FarShadow extends SunShadow {
  static readonly radiusM = 4000;
  private centre = new THREE.Vector3();
  private light = new THREE.Vector3();
  private age = 0;
  private eye = new THREE.Vector3();

  // The maps are world-space. During small camera moves reuse the near
  // projection for two frames, reserving a different frame for distant work.
  // Large moves, zoom changes and lighting changes bypass this schedule.
  nearDue() {
    return this.age % 3 === 0;
  }

  constructor() {
    super(1024, true);
  }

  update(renderer: THREE.WebGLRenderer, root: THREE.Object3D, terrain: number,
         centre: THREE.Vector3, sun: THREE.Vector3, eye = centre) {
    const moved = this.centre.distanceToSquared(centre);
    const light = this.light.dot(sun);
    const jump = this.stale || moved >= 400 ** 2 || light < 0.99996;
    if (!jump && ++this.age <= 12) return;
    this.age = 1;
    // Small camera moves only change the eye-dependent detail fades. Hold
    // the projection until the view moves ~12 far texels or the sun turns
    // 0.25 degrees. render still checks terrain and caster changes each poll.
    if (jump || moved >= 96 ** 2 || light < 0.99999048 || this.eye.distanceToSquared(eye) >= 96 ** 2) {
      this.centre.copy(centre);
      this.light.copy(sun);
      this.eye.copy(eye);
      this.place(centre, sun, FarShadow.radiusM);
      this.invalidate();
    }
    this.render(renderer, root, terrain);
  }
}
