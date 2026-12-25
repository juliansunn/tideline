// The ground as drawn, as a height texture: ground meshes rendered top-down
// into a float target (m above sea level, before exaggeration). Two are used:
// rings + window over the buildings' area (what buildings and trees stand on)
// and rings only over the window (what a window tile grows out of).
// Height-pass shaders place vertices with uGDraw (x min, z min, span of the
// map being drawn); readers use the map's own uniforms. Buildings and trees read their base height from it on
// the GPU, so they sit on exactly the triangles drawn under them, and follow
// along when the ground blends from coarse to sharp (see farField.ts and the
// window's tile morph) instead of being rebuilt and jumping.

import * as THREE from 'three';

// No structures sample the combined height map past the detail cutoff.
export const DETAIL_MAX = 5000;

const NO_DATA = -10000;

/** GLSL: the drawn ground at a local x, z, or fallback where the map doesn't reach. */
export const GROUND_MAP_GLSL = /* glsl */ `
uniform sampler2D uGround;
uniform vec3 uGMap; // x min, z min, span (local metres)
uniform float uGOn;
uniform int uGSize;
float mapGround(vec2 xz, float fallback) {
  if (uGOn < 0.5) return fallback;
  vec2 f = (xz - uGMap.xy) / uGMap.z * float(uGSize) - 0.5;
  if (f.x < 0.0 || f.y < 0.0 || f.x > float(uGSize) - 2.0 || f.y > float(uGSize) - 2.0) return fallback;
  ivec2 i = ivec2(floor(f));
  vec2 t = fract(f);
  float a = texelFetch(uGround, i, 0).r, b = texelFetch(uGround, i + ivec2(1, 0), 0).r;
  float c = texelFetch(uGround, i + ivec2(0, 1), 0).r, d = texelFetch(uGround, i + ivec2(1, 1), 0).r;
  if (min(min(a, b), min(c, d)) < -9000.0) return fallback;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
`;

const CLEAR_VS = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const CLEAR_FS = /* glsl */ `
precision highp float;
out highp vec4 fragColor;
void main() { fragColor = vec4(${NO_DATA.toFixed(1)}, 0.0, 0.0, 1.0); }`;

/** GLSL for height-pass vertex shaders: local x, z → clip space of the map being drawn. */
export const GDRAW_GLSL = /* glsl */ `
uniform vec3 uGDraw;
vec4 mapClip(vec2 xz) { return vec4((xz - uGDraw.xy) / uGDraw.z * 2.0 - 1.0, 0.0, 1.0); }
`;

/** The same reader as GROUND_MAP_GLSL, for the rings-only map (window morph). */
export const RING_MAP_GLSL = GROUND_MAP_GLSL.replace(/uGround/g, 'uRingMap').replace(/uGMap/g, 'uRMap').replace(/uGOn/g, 'uROn').replace(/uGSize/g, 'uRSize').replace('mapGround', 'mapRings');

export class GroundMap {
  /** Whether float render targets work here (else everything uses its CPU heights). */
  readonly on: boolean;
  readonly size: number;
  private rt: THREE.WebGLRenderTarget | null = null;
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private sig = '';
  private placed: [number, number, number] | null = null;
  private frame = 0;
  /** Bumped on every redraw (what reads the map may need redrawing too). */
  version = 0;
  /** Distant shadows tolerate small clipmap shifts. Only invalidate them
   * when new terrain has actually reached the GPU. */
  private terrainSig = '';
  terrainVersion = 0;
  /** Shared with every material that reads (or draws) the map. */
  readonly uniforms: { uGround: THREE.IUniform; uGMap: THREE.IUniform<THREE.Vector3>; uGOn: THREE.IUniform; uGSize: THREE.IUniform };

  constructor(private renderer: THREE.WebGLRenderer, private draw: THREE.IUniform<THREE.Vector3>, small: boolean) {
    this.size = small ? 1024 : 2048;
    this.on = renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float');
    this.uniforms = { uGround: { value: null }, uGMap: { value: new THREE.Vector3(0, 0, 1) }, uGOn: { value: 0 }, uGSize: { value: this.size } };
    if (!this.on) return;
    this.rt = new THREE.WebGLRenderTarget(this.size, this.size, {
      type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
    });
    this.uniforms.uGround.value = this.rt.texture;
    const quad = new THREE.Mesh(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)),
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: CLEAR_VS, fragmentShader: CLEAR_FS, depthTest: false, depthWrite: false }),
    );
    quad.frustumCulled = false;
    quad.renderOrder = -10;
    this.scene.add(quad);
  }

  /** Cover a square of side span (m) around a local point; snapped so small moves don't redraw. */
  place(cx: number, cz: number, span: number) {
    const snap = span / 16;
    const x0 = Math.round(cx / snap) * snap - span / 2, z0 = Math.round(cz / snap) * snap - span / 2;
    const p = this.placed;
    if (!p || p[0] !== x0 || p[1] !== z0 || p[2] !== span) this.placed = [x0, z0, span];
  }

  /** Snapped bounds for culling height-only geometry before a pass. */
  get bounds(): readonly [number, number, number] | null { return this.placed; }

  /** Redraw from parts (moved into this map's scene for the pass) when the
   *  placement or what they draw (sig) changed; at most every other frame
   *  while it keeps changing. Returns whether it drew. */
  update(sig: string, parts: THREE.Object3D[], terrain = sig) {
    this.frame++;
    if (!this.on || !this.rt || !this.placed) return false;
    const key = sig + '|' + this.placed.join(',');
    if (key === this.sig) return false;
    const moved = !this.sig.endsWith('|' + this.placed.join(','));
    if (!moved && this.frame % 2) return false;
    this.sig = key;
    this.scene.add(...parts);
    this.draw.value.set(...this.placed);
    this.uniforms.uGMap.value.set(...this.placed);
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.rt);
    this.renderer.render(this.scene, this.cam);
    this.renderer.setRenderTarget(prev);
    this.uniforms.uGOn.value = 1;
    this.version++;
    if (this.terrainSig !== terrain) {
      this.terrainSig = terrain;
      this.terrainVersion++;
    }
    return true;
  }

  /** What's drawn is for another place (the local frame moved): redraw at the next update, not every other frame. */
  invalidate() { this.sig = ''; }

  /** The map's uniforms under other names (see RING_MAP_GLSL). */
  as(names: { tex: string; map: string; on: string; size: string }) {
    const u = this.uniforms;
    return { [names.tex]: u.uGround, [names.map]: u.uGMap, [names.on]: u.uGOn, [names.size]: u.uGSize };
  }

  dispose() {
    this.rt?.dispose();
    this.scene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && o.parent === this.scene && m.renderOrder === -10) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
  }
}
