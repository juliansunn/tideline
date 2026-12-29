// Grass and shrubs standing on the ground near the car, where the aerial photo
// is green (nearGround.ts). Each layer is a grid of plants that stays put in
// the world while the grid moves with the eye: the vertex shader works out
// which cell a plant is, reads the photo and the ground's height there, and
// drops it if that spot isn't grass or is on a road. The CPU only moves the
// grid and, now and then, redraws the small map of roads to keep clear of.

import * as THREE from 'three';
import { CLOSEUP_POINT_GLSL } from './closeup';
import { GROUND_MAP_GLSL } from './groundMap';
import { NEAR_GROUND_GLSL } from './nearGround';
import { COMMON } from './shaders';
import type { RoadIndex } from './roadIndex';
import type { Scene } from './scene';

/** The road map: texels a side, metres a texel, redrawn after moving this far (m). */
const MASK = 512, MASK_M = 0.6, MASK_MOVE = 25;
/** Kept clear beyond a road's edge (m): its pavement. */
const VERGE = 2.1;
/** Cell ids wrap here, so hashes stay in a float's range. */
const WRAP = 1024;

/** cell: metres between plants; n: plants a side, per quality step; kind: 0 grass, 1 shrub. */
const LAYERS = [
  { cell: 0.27, n: [120, 90, 60], kind: 0, blades: 6, wide: 0.022 },
  { cell: 0.75, n: [130, 96, 64], kind: 0, blades: 5, wide: 0.05 },
  { cell: 2.6, n: [44, 34, 24], kind: 1, blades: 0, wide: 0 },
] as const;
const stepOf = (rung: number) => (rung <= 2 ? 0 : rung <= 5 ? 1 : 2);

const rnd = (i: number) => { const s = Math.sin(i * 91.17 + 3.1) * 43758.5453; return s - Math.floor(s); };

/** A tuft: blades of two pieces and a tip leaning out from the middle, 1 high. aBend: how far up a corner is. */
function tuft(blades: number, wide: number, spread: number) {
  const pos: number[] = [], up: number[] = [], idx: number[] = [];
  for (let b = 0; b < blades; b++) {
    const a = ((b + rnd(b)) / blades) * 2 * Math.PI, r = spread * rnd(b + 20), h = 0.6 + 0.4 * rnd(b + 40), lean = 0.18 + 0.35 * rnd(b + 60);
    const c = Math.cos(a), s = Math.sin(a), o = pos.length / 3;
    for (const [t, w] of [[0, 1], [0.55, 0.75], [1, 0]]) {
      const d = r + lean * t * t * 0.5;
      for (const side of w ? [-1, 1] : [0]) { pos.push(c * d - s * side * w * wide, t * h, s * d + c * side * w * wide); up.push(t); }
    }
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
  }
  return { pos, up, idx };
}
/** A shrub: leafy scraps over a squat dome, 1 high. */
function shrub(leaves: number) {
  const pos: number[] = [], up: number[] = [], idx: number[] = [], v = new THREE.Vector3(), e = new THREE.Euler(), m = new THREE.Matrix4();
  for (let i = 0; i < leaves; i++) {
    const y = rnd(i), a = i * 2.39996, r = Math.sqrt(1 - y * y * 0.85) * (0.52 + 0.2 * rnd(i + 200)), o = pos.length / 3;
    m.makeRotationFromEuler(e.set(-0.9 + rnd(i + 300) * 1.1, Math.PI / 2 - a + rnd(i + 400) - 0.5, rnd(i + 500) * 3, 'YXZ'));
    const s = 0.17 + 0.12 * rnd(i + 600);
    for (const [lx, ly] of [[0, -1], [0.62, 0], [-0.62, 0], [0, 1]]) {
      v.set(lx * s, ly * s, 0).applyMatrix4(m);
      pos.push(v.x + Math.cos(a) * r, Math.max(0, v.y + 0.08 + y * 0.8), v.z + Math.sin(a) * r);
      up.push(0.25 + 0.75 * y);
    }
    idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
  }
  return { pos, up, idx };
}

const VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}${CLOSEUP_POINT_GLSL}${NEAR_GROUND_GLSL}
in vec3 position;
in float aUp;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform sampler2D uImagery;
uniform float uLevel;
uniform sampler2D uRoads;
uniform vec3 uRoadsAt; // x min, z min, metres across
uniform ivec2 uFirst;  // the grid's first cell, wrapped
uniform vec2 uFirstAt; // where it is (local m)
uniform int uSide;
uniform float uCell;
uniform float uShrub;
out vec3 vPos;
out vec3 vCol;
out float vUp;
void main() {
  gl_Position = vec4(0.0, 0.0, -2.0, 1.0); // nothing, unless it gets to the end
  vPos = vec3(0.0); vCol = vec3(0.0); vUp = 0.0;
  if (uReflPass > 0.5) return;
  ivec2 at = ivec2(gl_InstanceID % uSide, gl_InstanceID / uSide);
  vec2 id = vec2((uFirst + at) % ${WRAP});
  float h1 = hash(id + 0.5), h2 = hash(id + 7.3), h3 = hash(id + 19.1);
  vec2 xz = uFirstAt + (vec2(at) + vec2(h1, h2)) * uCell;
  float reach = 0.5 * float(uSide) * uCell, d = length(xz - uEye.xz);
  float edge = 1.0 - smoothstep(0.72, 0.98, d / (1.35 * reach));
  if (edge <= 0.02) return;
  vec2 m = (xz - uRoadsAt.xy) / uRoadsAt.z;
  if (all(greaterThan(m, vec2(0.0))) && all(lessThan(m, vec2(1.0))) && textureLod(uRoads, m, 0.0).r > 0.4) return;
  vec2 uv = xz / uExtent;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;
  vec3 photo = closeUpPoint(xz, uImagery, (uv * vec2(uSize - 1) + 0.5) / vec2(uSize));
  vec4 kind = groundKind(photo, 0.0);
  float L = dot(photo, vec3(0.299, 0.587, 0.114));
  float g = mapGround(xz, -1.0e4);
  if (g < uLevel + 0.4) return;
  vec2 world = xz + uOceanOffset;
  float size, turn = h3 * 6.2832;
  vec3 col = nearGround(photo, world, 0.0, 0.5);
  if (uShrub > 0.5) {
    // Dark green in the photo is a bush, a hedge or the shade under a tree.
    float want = kind.x * (1.0 - smoothstep(0.17, 0.3, L)) * 0.55 + kind.y * 0.03;
    if (h3 * 0.98 + 0.01 > want) return;
    size = (0.45 + 0.75 * h1 * h2 + 0.25 * h2) * edge;
    col = mix(col * vec3(0.62, 0.72, 0.5), vec3(0.12, 0.19, 0.07), 0.35) * (0.8 + 0.4 * h2);
  } else {
    float grown = max(kind.x, 0.8 * kind.y * step(0.45, h3));
    if (grown < 0.5) return;
    // Mown and rough in broad patches; dry grass stands taller.
    float rough = smoothstep(0.35, 0.75, vnoise(world * 0.045));
    size = mix(0.055, 0.2, rough) * (0.6 + 0.8 * h1) * (1.0 + 0.7 * kind.y) * edge;
    col *= 0.9 + 0.35 * h2;
  }
  float c = cos(turn), s = sin(turn);
  vec3 p = position;
  p.xz = mat2(c, s, -s, c) * p.xz;
  if (uShrub > 0.5) p *= vec3(size * 1.15, size, size * 1.15);
  else {
    p.xz *= vec2(0.55 + 2.2 * size);
    p.y *= size;
    // Swaying in the real wind.
    float w = length(uWind), gust = sin(dot(world, vec2(0.21, 0.17)) - uTime * (1.2 + 0.12 * w)) + 0.4 * sin(uTime * 5.1 + h1 * 6.28);
    p.xz += uWind / max(w, 0.1) * size * aUp * aUp * min(w * 0.05, 0.6) * (0.55 + 0.35 * gust);
  }
  vec3 at3 = vec3(xz.x, g * uExag, xz.y) + p;
  vPos = at3;
  vUp = aUp;
  vCol = col;
  gl_Position = projectionMatrix * viewMatrix * vec4(at3, 1.0);
}`;
const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vCol;
in float vUp;
out highp vec4 fragColor;
void main() {
  // Lit as the ground is, darker at the foot and with the sun through the tips.
  float sh = sunShadow(vPos, vec3(0.0, 1.0, 0.0));
  vec3 light = uAmbient * (0.62 + 0.38 * vUp) + uSunColor * max(uSun.y, 0.12) * (0.7 + 0.55 * vUp) * sh;
  fragColor = vec4(aerialPerspective(vCol * rainDarkening(1.0) * light * 1.1, vPos, 0.0), 1.0);
}`;

type Layer = { mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>; cell: number; n: readonly number[] };

export class GroundCover {
  private group = new THREE.Group();
  private layers: Layer[] = [];
  private canvas: HTMLCanvasElement | null = null;
  private roads: THREE.CanvasTexture | null = null;
  private roadsAt = { value: new THREE.Vector3(0, 0, 1) };
  private drawn: { x: number; z: number; at: number; ox: number } | null = null;

  constructor(private scene: Scene) {
    this.group.visible = false;
    scene.layers.add(this.group);
  }

  /** Made on the first drive: most visits never need it. */
  private build() {
    const s = this.scene;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = MASK;
    this.roads = new THREE.CanvasTexture(this.canvas);
    this.roads.flipY = false;
    this.roads.generateMipmaps = false;
    this.roads.minFilter = this.roads.magFilter = THREE.LinearFilter;
    for (const l of LAYERS) {
      const t = l.kind ? shrub(54) : tuft(l.blades, l.wide, l.cell * 0.7), g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(t.pos, 3));
      g.setAttribute('aUp', new THREE.Float32BufferAttribute(t.up, 1));
      g.setIndex(t.idx);
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide,
        uniforms: {
          ...s.shared, ...s.groundMap!.uniforms, uRoads: { value: this.roads }, uRoadsAt: this.roadsAt,
          uFirst: { value: new THREE.Vector2() }, uFirstAt: { value: new THREE.Vector2() }, uSide: { value: 1 }, uCell: { value: l.cell }, uShrub: { value: l.kind },
        },
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.layers.push({ mesh, cell: l.cell, n: l.n });
    }
  }

  hide() { this.group.visible = false; }

  update(rung: number, index: RoadIndex) {
    const s = this.scene;
    if (!s.groundMap?.on || !s.shared.uUseImagery.value) { this.hide(); return; }
    if (!this.layers.length) this.build();
    this.group.visible = true;
    const cam = s.camera, eye = s.shared.uEye.value as THREE.Vector3, off = s.shared.uOceanOffset.value as THREE.Vector2;
    this.clear(eye.x, eye.z, index, off.x);
    const step = stepOf(rung);
    for (const l of this.layers) {
      const n = l.n[step], u = l.mesh.material.uniforms, ahead = n * l.cell * 0.36;
      // Mostly in front of the eye. Counted in the world's cells, so plants don't jump as the grid or the local frame moves.
      const i = Math.floor((eye.x - Math.sin(cam.yaw) * ahead + off.x) / l.cell) - (n >> 1), j = Math.floor((eye.z - Math.cos(cam.yaw) * ahead + off.y) / l.cell) - (n >> 1);
      (u.uFirst.value as THREE.Vector2).set(((i % WRAP) + WRAP) % WRAP, ((j % WRAP) + WRAP) % WRAP);
      (u.uFirstAt.value as THREE.Vector2).set(i * l.cell - off.x, j * l.cell - off.y);
      u.uSide.value = n;
      l.mesh.geometry.instanceCount = n * n;
    }
  }

  /** Redraw the map of roads round the eye when it has moved on (or roads may have loaded). */
  private clear(x: number, z: number, index: RoadIndex, ox: number) {
    const now = performance.now(), d = this.drawn;
    if (d && d.ox === ox && now - d.at < 2000 && Math.hypot(x - d.x, z - d.z) < MASK_MOVE) return;
    this.drawn = { x, z, at: now, ox };
    const span = MASK * MASK_M, x0 = x - span / 2, z0 = z - span / 2, c = this.canvas!.getContext('2d')!;
    c.fillStyle = '#000';
    c.fillRect(0, 0, MASK, MASK);
    c.strokeStyle = '#fff';
    c.lineCap = 'round';
    index.pieces(x, z, span * 0.72, (ax, az, bx, bz, half, bridge) => {
      if (bridge) return; // grass grows under it
      c.lineWidth = (2 * (half + VERGE)) / MASK_M;
      c.beginPath();
      c.moveTo((ax - x0) / MASK_M, (az - z0) / MASK_M);
      c.lineTo((bx - x0) / MASK_M, (bz - z0) / MASK_M);
      c.stroke();
    });
    this.roads!.needsUpdate = true;
    this.roadsAt.value.set(x0, z0, span);
  }

  dispose() {
    this.group.removeFromParent();
    for (const l of this.layers) { l.mesh.geometry.dispose(); l.mesh.material.dispose(); }
    this.roads?.dispose();
  }
}
