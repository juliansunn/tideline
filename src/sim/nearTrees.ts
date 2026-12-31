// Trees beside the car. From the air a tree is a trunk and a few smooth lobes
// (detail.ts), which up close is a green balloon. The ones near the eye are
// drawn again here as real-looking trees: a tapering trunk with roots and
// limbs, and hundreds of sprays of leaves or needles round a dark, smaller
// copy of the simple crown (so you can't see straight through). Same places,
// sizes, turns and colours, so one becomes the other: with distance the sprays
// shrink into the crown, and past the last of them the simple tree takes over.

import * as THREE from 'three';
import { GROUND_MAP_GLSL } from './groundMap';
import { COMMON } from './shaders';
import type { Scene } from './scene';

/** Trees within reach of the eye, per quality step (m), and how many of a kind at most. */
const REACH = [180, 130, 75], MAX = [380, 240, 120];
/** Over the last part of the reach the sprays shrink away. */
const EASE = 0.7;
/** The inner crown's size against the simple tree's. */
const CORE = 0.78;
/** Chosen again after moving this far (m), or this often (s: tiles load). */
const REPICK_M = 5, REPICK_S = 0.7;
const stepOf = (rung: number) => (rung <= 2 ? 0 : rung <= 5 ? 1 : 2);

/** A tree as detail.ts has it: local place, height (m), turn, crown width, colour. */
export type NearTree = { x: number; ground: number; z: number; h: number; cos: number; sin: number; wide: number; r: number; g: number; b: number; seed: number };
/** Every loaded tree of a kind (0 conifer, 1 broadleaf) within r metres of a local point. */
export type TreeSource = { nearTrees(x: number, z: number, r: number, each: (kind: number, t: NearTree) => void): void };

/** The photo's darkest crowns are mostly the shade between leaves: lifted, seen from the street. */
const TINT = `vec3 treeTint(vec3 c) {
  float L = dot(c, vec3(0.3, 0.6, 0.1));
  // (And never neon: the stand-in green, where there's no photo, is.)
  return mix(L * vec3(0.95, 1.08, 0.62), c, 0.6) * (1.0 + 1.5 * smoothstep(0.16, 0.02, L));
}
`;
/** GLSL for the simple tree's vertex shader: how it gives way to the one here. uNearTrees: where the change ends and begins (m from the eye); y 0: off. */
export const NEAR_TREES_GLSL = /* glsl */ `
uniform vec2 uNearTrees;
${TINT}const bool GIVES_WAY = true; // (not in shadow passes: shadows.ts)
// The simple tree's vertex, shrunk to the inner crown as the sprays come out; w: 0 where the near tree has taken over.
vec4 giveWay(vec3 p, float crown, float dist) {
  if (!GIVES_WAY || uNearTrees.y <= 0.0 || dist >= uNearTrees.y) return vec4(p, 1.0);
  float k = smoothstep(uNearTrees.y, uNearTrees.x, dist);
  if (crown > 0.5) p = mix(p, vec3(p.x, p.y - 0.6, p.z) * ${CORE.toFixed(2)} + vec3(0.0, 0.6, 0.0), k);
  return vec4(p, step(uNearTrees.x, dist));
}
`;

const rnd = (i: number) => { const s = Math.sin(i * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

// --- geometry: 1 high, y up. aPart: 0 wood, 1 spray, 2 inner crown; aMid: the
// spray's stalk end (it shrinks to there); aRank: which sprays go first with distance.
class Shape {
  pos: number[] = []; nrm: number[] = []; uv: number[] = []; mid: number[] = []; part: number[] = []; idx: number[] = [];
  v(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, part: number, rank = 0, mid = p) {
    this.pos.push(p.x, p.y, p.z); this.nrm.push(n.x, n.y, n.z); this.uv.push(u, v); this.mid.push(mid.x, mid.y, mid.z); this.part.push(part, rank);
    return this.pos.length / 3 - 1;
  }
  /** A tapering limb along points; radii at each. uv: metres-ish round and along (in tree heights). */
  limb(at: THREE.Vector3[], radii: number[], sides: number, ridge = 0) {
    let prev = -1;
    const t = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
    at.forEach((c, i) => {
      t.copy(at[Math.min(i + 1, at.length - 1)]).sub(at[Math.max(i - 1, 0)]).normalize();
      a.set(1, 0, 0).addScaledVector(t, -t.x).normalize();
      b.crossVectors(t, a);
      const row = this.pos.length / 3;
      for (let k = 0; k <= sides; k++) {
        const f = (k / sides) * 2 * Math.PI, n = a.clone().multiplyScalar(Math.cos(f)).addScaledVector(b, Math.sin(f));
        // Roots: the foot splays in ridges.
        const r = radii[i] * (1 + (i === 0 ? ridge * (0.5 + 0.5 * Math.cos(f * 4 + 1)) : 0));
        this.v(c.clone().addScaledVector(n, r), n, k / sides, c.y, 0);
      }
      if (prev >= 0) for (let k = 0; k < sides; k++) this.idx.push(prev + k, row + k, prev + k + 1, prev + k + 1, row + k, row + k + 1);
      prev = row;
    });
  }
  inner(g: THREE.BufferGeometry) {
    const p = g.attributes.position, n = g.attributes.normal, o = this.pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      const at = new THREE.Vector3(p.getX(i) * CORE, (p.getY(i) - 0.6) * CORE + 0.6, p.getZ(i) * CORE);
      this.v(at, new THREE.Vector3(n.getX(i), n.getY(i), n.getZ(i)), 0, 0, 2);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) this.idx.push(o + g.index.getX(i)); else for (let i = 0; i < p.count; i++) this.idx.push(o + i);
  }
  build() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aMid', new THREE.Float32BufferAttribute(this.mid, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 2));
    g.setIndex(this.idx);
    return g;
  }
}
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Lobes as detail.ts's: centre, radius, squash. */
const LOBES: [THREE.Vector3, number, number, number][] = [[V(0, 0.62, 0), 0.32, 0.8, 150], [V(0.17, 0.55, 0.08), 0.2, 1, 60], [V(-0.12, 0.6, -0.16), 0.19, 1, 55]];
function broadleaf() {
  const s = new Shape();
  s.limb([V(0, -0.01, 0), V(0.002, 0.05, 0), V(-0.004, 0.17, 0.003), V(0.004, 0.32, 0), V(0, 0.55, 0)], [0.03, 0.021, 0.018, 0.015, 0.006], 9, 0.7);
  // Limbs from the fork out into each lobe.
  for (let i = 0; i < 6; i++) {
    const a = i * 2.4 + 0.5, y0 = 0.22 + 0.035 * i, out = 0.15 + 0.08 * rnd(i), top = 0.47 + 0.16 * rnd(i + 9);
    s.limb([V(0, y0, 0), V(Math.cos(a) * out * 0.4, y0 + (top - y0) * 0.55, Math.sin(a) * out * 0.4), V(Math.cos(a) * out, top, Math.sin(a) * out)], [0.0105, 0.007, 0.003], 5);
  }
  let k = 0;
  for (const [c, r, squash, n] of LOBES) {
    s.inner(new THREE.IcosahedronGeometry(r, 1).scale(1, squash, 1).translate(c.x, c.y, c.z));
    for (let i = 0; i < n; i++, k++) {
      const y = 1 - (2 * (i + 0.5)) / n, a = i * 2.39996, q = Math.sqrt(1 - y * y), n0 = V(Math.cos(a) * q, y, Math.sin(a) * q);
      const at = c.clone().addScaledVector(V(n0.x, n0.y * squash, n0.z), r * (0.84 + 0.22 * rnd(k)));
      // Not over another lobe's inside.
      if (LOBES.some(([d, e, f]) => d !== c && Math.hypot(at.x - d.x, (at.y - d.y) / f, at.z - d.z) < e * 0.72)) continue;
      // Facing outwards, more or less; hanging a little.
      const face = n0.clone().add(V(rnd(k + 300) - 0.5, rnd(k + 600) - 0.35, rnd(k + 900) - 0.5).multiplyScalar(1.5)).normalize();
      const spin = rnd(k + 1200) * 6.283, u = V(0, 1, 0).cross(face).normalize(), w = face.clone().cross(u), half = 0.068 + 0.034 * rnd(k + 1500);
      const e1 = u.clone().multiplyScalar(Math.cos(spin)).addScaledVector(w, Math.sin(spin)).multiplyScalar(half), e2 = u.clone().multiplyScalar(-Math.sin(spin)).addScaledVector(w, Math.cos(spin)).multiplyScalar(half);
      const o = s.pos.length / 3, rank = rnd(k + 1800);
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = at.clone().addScaledVector(e1, x).addScaledVector(e2, z);
        s.v(p, n0.clone().multiplyScalar(1.4).addScaledVector(e1, (x * 0.5) / half).addScaledVector(e2, (z * 0.5) / half).normalize(), (x + 1) / 2, (z + 1) / 2, 1, rank, at);
      }
      s.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
  }
  return s.build();
}
function conifer() {
  const s = new Shape();
  s.limb([V(0, -0.01, 0), V(0, 0.04, 0), V(0, 0.3, 0), V(0, 0.7, 0), V(0, 1.02, 0)], [0.026, 0.018, 0.015, 0.008, 0.001], 8, 0.5);
  for (const [r, h, y] of [[0.25, 0.5, 0.42], [0.15, 0.5, 0.66], [0.075, 0.36, 0.86]]) s.inner(new THREE.ConeGeometry(r, h, 9, 2, true).translate(0, y, 0));
  const n = 350;
  for (let i = 0; i < n; i++) {
    // Boughs in a spiral, long and drooping low down, short and raised at the top.
    const f = (i + 0.5) / n, y = 0.17 + 0.85 * (1 - Math.pow(1 - f, 0.85)), a = i * 2.39996 + rnd(i) * 0.5;
    const long = (0.37 * Math.pow(Math.max(0, 1.05 - y) / 0.88, 0.85) + 0.03) * (0.66 + 0.5 * rnd(i + 50)), lift = -0.42 + 0.95 * y * y + 0.25 * (rnd(i + 90) - 0.5);
    const out = V(Math.cos(a), 0, Math.sin(a)), side = V(-Math.sin(a), 0, Math.cos(a)), roll = (rnd(i + 130) - 0.5) * 1.9;
    const across = side.clone().multiplyScalar(Math.cos(roll)).add(V(0, Math.sin(roll), 0)).multiplyScalar(long * 0.27 + 0.012);
    const start = V(out.x * 0.01, y, out.z * 0.01), rank = rnd(i + 170) * 0.9 + 0.1 * (1 - y), o = s.pos.length / 3;
    [0, 0.5, 1].forEach((t) => {
      const p = start.clone().addScaledVector(out, long * t).add(V(0, long * (lift * t - 0.22 * t * t), 0));
      const nn = V(out.x * 0.75, 0.55, out.z * 0.75);
      for (const q of [-1, 1]) s.v(p.clone().addScaledVector(across, q), nn.clone().addScaledVector(side, q * 0.35).normalize(), (q + 1) / 2, t, 1, rank, start);
    });
    for (const j of [0, 2]) s.idx.push(o + j, o + j + 1, o + j + 2, o + j + 1, o + j + 3, o + j + 2);
  }
  return s.build();
}

// --- the sprays' picture: left a cluster of leaves, right a bough of needles.
// Red: how light; green: how yellow; blue: whether there's leaf (not alpha: the
// colour under nothing would be black, and rim every leaf).
const TEX = 512;
function sprays() {
  const U = 256; // drawn in these units, a picture
  const c = document.createElement('canvas');
  c.width = TEX * 2; c.height = TEX;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgb(120,110,0)';
  g.fillRect(0, 0, c.width, c.height);
  g.scale(TEX / U, TEX / U);
  const ink = (light: number, yellow: number) => `rgb(${Math.round(light * 255)},${Math.round(yellow * 255)},255)`;
  const clip = (x: number) => { g.save(); g.beginPath(); g.rect(x + 2, 2, U - 4, U - 4); g.clip(); };
  clip(0);
  g.lineCap = 'round';
  // Twigs, then leaves along them, the ones on top lighter.
  const twigs = Array.from({ length: 9 }, (_, i) => { const a = i * 0.698 + rnd(i) * 0.4, r = 70 + 36 * rnd(i + 5); return [128 + Math.cos(a) * r, 128 + Math.sin(a) * r, a] as const; });
  g.strokeStyle = ink(0.3, 0.5); g.lineWidth = 2.5;
  for (const [x, y] of twigs) { g.beginPath(); g.moveTo(128, 128); g.lineTo(x, y); g.stroke(); }
  for (let i = 0; i < 125; i++) {
    const [tx, ty, ta] = twigs[i % 9], f = 0.15 + 0.95 * rnd(i + 20), x = 128 + (tx - 128) * f + 18 * (rnd(i + 40) - 0.5), y = 128 + (ty - 128) * f + 18 * (rnd(i + 60) - 0.5);
    const a = ta + (i % 2 ? 1 : -1) * (0.5 + 0.7 * rnd(i + 80)), l = 17 + 11 * rnd(i + 100), w = l * (0.36 + 0.12 * rnd(i + 120)), light = 0.42 + 0.42 * (i / 125) + 0.16 * rnd(i + 140);
    g.save(); g.translate(x, y); g.rotate(a);
    g.fillStyle = ink(light, 0.3 + 0.5 * rnd(i + 160));
    g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(l * 0.45, -w, l, 0); g.quadraticCurveTo(l * 0.45, w, 0, 0); g.fill();
    g.strokeStyle = ink(light * 0.78, 0.4); g.lineWidth = 1; g.beginPath(); g.moveTo(1, 0); g.lineTo(l * 0.85, 0); g.stroke();
    g.restore();
  }
  g.restore();
  // The bough runs from the bottom of the picture (v 0) to the top.
  clip(U);
  const spine = U + 128;
  g.strokeStyle = ink(0.28, 0.7); g.lineWidth = 3.5;
  g.beginPath(); g.moveTo(spine, 256); g.lineTo(spine, 14); g.stroke();
  for (let i = 0; i < 20; i++) {
    const t = i / 20, y = 250 - 236 * t, sideways = i % 2 ? 1 : -1, l = (26 + 92 * Math.sin(Math.min(1, t * 1.25 + 0.25) * Math.PI * 0.93)) * (0.8 + 0.3 * rnd(i)), ax = spine + sideways * l, ay = y - l * 0.55;
    g.strokeStyle = ink(0.35, 0.5); g.lineWidth = 2;
    g.beginPath(); g.moveTo(spine, y); g.lineTo(ax, ay); g.stroke();
    for (let k = 0; k < 44; k++) {
      const f = (k + 0.5) / 44, x = spine + (ax - spine) * f, yy = y + (ay - y) * f, u = k % 2 ? 1 : -1, len = 7 + 4 * rnd(i * 44 + k);
      g.strokeStyle = ink(0.42 + 0.35 * f + 0.2 * rnd(i * 44 + k + 7), 0.2 + 0.4 * rnd(i + k)); g.lineWidth = 1.05;
      g.beginPath(); g.moveTo(x, yy); g.lineTo(x + sideways * len * 0.55 - u * 3, yy - len * (u > 0 ? 1 : -0.35)); g.stroke();
    }
  }
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = 4;
  return t;
}

const VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec3 normal;
in vec2 uv;
in vec3 aMid;
in vec2 aPart;
in vec4 iAt;    // x, ground, z, height
in vec4 iShape; // cos, sin of the turn, crown width, seed
in vec3 iTint;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform vec2 uNearTrees;
${TINT}uniform float uLevel;
uniform float uRise;
out vec3 vPos;
out vec3 vN;
out vec2 vUv;
out vec3 vWood;
flat out vec3 vCol;
flat out vec2 vPart;
out float vDeep; // 1 in the crown's underside and heart .. 0 outside
void main() {
  gl_Position = vec4(0.0, 0.0, -2.0, 1.0); // nothing, unless it gets to the end
  vPos = vec3(0.0); vN = vec3(0.0, 1.0, 0.0); vUv = uv; vWood = vec3(0.0); vCol = treeTint(iTint); vPart = aPart; vDeep = 0.0;
  if (uReflPass > 0.5) return;
  vec4 base = modelMatrix * vec4(iAt.x, 0.0, iAt.z, 1.0);
  float g = mapGround(base.xz, iAt.y);
  if (uRise > 0.0 && g < uLevel) return;
  float dist = max(1.0, length(vec3(base.x, g * uExag, base.z) - uEye));
  if (dist >= uNearTrees.y) return;
  bool spray = aPart.x == 1.0;
  // The simple tree still draws the crown till the sprays are fully out.
  if (aPart.x == 2.0 && dist >= uNearTrees.x) return;
  vec3 p = position, q = aMid;
  if (spray) {
    // Fewer and bigger further off.
    float share = mix(1.0, 0.36, smoothstep(20.0, 120.0, dist));
    float grown = smoothstep(uNearTrees.y, uNearTrees.x, dist) * smoothstep(aPart.y - 0.12, aPart.y, share) * min(inversesqrt(share), 1.55);
    if (grown <= 0.01) return;
    p = q + (p - q) * grown;
  }
  // Each tree a little its own shape: leaning, and lopsided.
  float s = iShape.w;
  vec2 lean = vec2(sin(s * 91.0), cos(s * 57.0)) * 0.045;
  float up = max(p.y, 0.0);
  p.xz += lean * up * up;
  p.xz *= 1.0 + 0.12 * sin(s * 40.0 + p.y * 7.0) * step(0.5, aPart.x);
  float wide = aPart.x == 0.0 ? mix(1.0, iShape.z, smoothstep(0.15, 0.5, p.y)) : iShape.z;
  p *= vec3(wide, 1.0, wide) * iAt.w;
  if (aPart.x > 0.5) {
    // The crown sways as one; sprays flutter on their own.
    float w = min(length(uWind), 18.0), t = uTime * 1.1 + s * 40.0;
    vec2 wd = uWind / max(length(uWind), 0.1);
    p.xz += wd * w * 0.006 * up * up * iAt.w * 0.1 * (0.7 + 0.5 * sin(t));
    if (spray) p += (0.012 + 0.004 * w) * sin(uTime * (2.2 + 1.3 * aPart.y) + aPart.y * 60.0 + s * 9.0) * vec3(0.7, 1.0, 0.6) * length(position - aMid) * 14.0;
  }
  mat2 rot = mat2(iShape.x, iShape.y, -iShape.y, iShape.x);
  p.xz = rot * p.xz;
  vec3 n = normal;
  n.xz = rot * n.xz;
  vec4 at = modelMatrix * vec4(iAt.x + p.x, g * uExag + p.y - 0.12, iAt.z + p.z, 1.0);
  vPos = at.xyz;
  vN = n;
  vWood = vec3(uv.x, position.y * iAt.w, s);
  vDeep = 0.75 * (uSpray > 1.5 ? 1.0 - uv.y : smoothstep(0.62, 0.3, position.y)) * step(0.5, aPart.x);
  gl_Position = projectionMatrix * viewMatrix * at;
}`.replace('uniform float uLevel;', 'uniform float uLevel;\nuniform float uSpray; // 1 leaves, 2 needles');
const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec2 vUv;
in vec3 vWood;
flat in vec3 vCol;
flat in vec2 vPart;
in float vDeep;
uniform sampler2D uSprays;
uniform float uSpray;
uniform vec4 uSight; // the car (local x, y, z) and how wide a view of it to keep clear (m); 0: none
out highp vec4 fragColor;
void main() {
  if (uSight.w > 0.0) {
    // Leaves between the camera and the car thin out.
    vec3 d = uSight.xyz - uEye;
    float t = dot(vPos - uEye, d) / dot(d, d);
    if (t < 0.95 && length(vPos - uEye - d * max(t, 0.0)) < uSight.w * (0.55 + 0.9 * hash(floor(gl_FragCoord.xy)))) discard;
  }
  vec3 V = normalize(uEye - vPos), n = normalize(vN), albedo;
  float px = length(uEye - vPos) * uPixelAngle, through = 0.0;
  if (vPart.x == 0.0) {
    // Bark: long furrows, broken across.
    if (!gl_FrontFacing) n = -n;
    float fade = 1.0 - smoothstep(0.02, 0.12, px);
    float a = vWood.x * 6.2832, furrow = vnoise(vec2(cos(a) * 5.0 + vWood.z * 60.0, vWood.y * 1.3) + sin(a) * 4.0) - 0.5;
    float fine = vnoise(vec2(vWood.x * 46.0, vWood.y * 5.0 + 3.0 * furrow)) - 0.5;
    albedo = mix(vec3(0.17, 0.13, 0.095), vec3(0.21, 0.185, 0.16), fract(vWood.z * 7.3)) * (1.0 + (0.5 * furrow + 0.9 * fine) * fade);
  } else {
    float light = 0.42, yellow = 0.4;
    if (vPart.x == 1.0) {
      vec3 s = texture(uSprays, vec2((vUv.x + uSpray - 1.0) * 0.5, vUv.y)).rgb;
      // Coarser mips blur leaf into gap: ask for less, or crowns go bald with distance.
      if (s.b < mix(0.5, uSpray > 1.5 ? 0.22 : 0.26, smoothstep(0.006, 0.06, px))) discard;
      light = s.r; yellow = s.g;
      through = pow(max(dot(-V, uSun), 0.0), 3.0) * 0.8 + 0.18;
    } else {
      light = 0.3 + 0.3 * (vnoise(vPos.xz * 3.0 + vPos.y * 2.3) - 0.3);
    }
    albedo = vCol * (0.35 + 1.05 * light) * mix(vec3(0.9, 1.0, 1.0), vec3(1.16, 1.05, 0.72), yellow);
  }
  float sh = sunShadow(vPos, n);
  float lambert = max(dot(n, uSun), 0.0);
  vec3 lit = uAmbient * (0.65 + 0.45 * (0.5 + 0.5 * n.y)) * 0.8 * (1.0 - 0.6 * vDeep) + uSunColor * sh * (0.95 * lambert + through * (1.0 - lambert)) * (1.0 - 0.5 * vDeep);
  vec3 col = albedo * lit * 1.1;
  col += uRain * 0.05 * max(n.y, 0.0) * uAmbient;
  fragColor = vec4(aerialPerspective(col * rainDarkening(1.0), vPos, 0.0), 1.0);
}`;

type Kind = { mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>; at: THREE.InstancedBufferAttribute; shape: THREE.InstancedBufferAttribute; tint: THREE.InstancedBufferAttribute };

export class NearTrees {
  private group = new THREE.Group();
  private kinds: Kind[] = [];
  private sprays: THREE.Texture | null = null;
  private sight = { value: new THREE.Vector4() };
  private picked: { x: number; z: number; at: number; ox: number; oz: number } | null = null;
  /** how far out they're drawn now (m): grows from nothing when a drive starts */
  private reach = 0;
  private limit = Infinity;
  private last = 0;

  constructor(private scene: Scene, private source: TreeSource) {
    this.group.visible = false;
    scene.layers.add(this.group);
  }

  get counts() { return this.kinds.map((k) => k.mesh.geometry.instanceCount); }

  /** Made on the first drive: most visits never need it. */
  private build() {
    const s = this.scene;
    this.sprays = sprays();
    [conifer(), broadleaf()].forEach((g, i) => {
      const attr = (n: number, name: string) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX[0] * n), n).setUsage(THREE.DynamicDrawUsage); g.setAttribute(name, a); return a; };
      const at = attr(4, 'iAt'), shape = attr(4, 'iShape'), tint = attr(3, 'iTint');
      g.instanceCount = 0;
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide,
        uniforms: { ...s.shared, ...s.groundMap!.uniforms, uSprays: { value: this.sprays }, uSpray: { value: i ? 1 : 2 }, uSight: this.sight },
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.kinds.push({ mesh, at, shape, tint });
    });
  }

  hide() {
    if (!this.group.visible) return;
    this.group.visible = false;
    this.reach = this.last = 0;
    this.picked = null;
    this.scene.shared.uNearTrees.value.set(0, 0);
  }

  /** car: what the camera follows from outside (local, as drawn), kept in view; null from inside. */
  update(rung: number, car: { x: number; y: number; z: number } | null) {
    const s = this.scene;
    if (!s.groundMap?.on) { this.hide(); return; }
    if (!this.kinds.length) this.build();
    this.group.visible = true;
    const now = performance.now() / 1000, dt = this.last ? Math.min(0.1, now - this.last) : 0;
    this.last = now;
    const eye = s.shared.uEye.value as THREE.Vector3, off = s.shared.uOceanOffset.value as THREE.Vector2, step = stepOf(rung), p = this.picked;
    if (!p || now - p.at > REPICK_S || Math.hypot(eye.x + off.x - p.x, eye.z + off.y - p.z) > REPICK_M) this.pick(eye.x, eye.z, REACH[step], MAX[step], now);
    // The local frame moves now and then; where they were put doesn't.
    this.group.position.set(this.picked!.ox - off.x, 0, this.picked!.oz - off.y);
    const want = Math.min(REACH[step], this.limit);
    this.reach += Math.max(-60 * dt, Math.min(60 * dt, want - this.reach));
    (s.shared.uNearTrees.value as THREE.Vector2).set(this.reach * EASE, this.reach);
    if (car) this.sight.value.set(car.x, car.y, car.z, 1.7); else this.sight.value.w = 0;
  }

  private pick(x: number, z: number, reach: number, max: number, now: number) {
    const off = this.scene.shared.uOceanOffset.value as THREE.Vector2, found: [NearTree[], NearTree[]] = [[], []];
    this.picked = { x: x + off.x, z: z + off.y, at: now, ox: off.x, oz: off.y };
    this.source.nearTrees(x, z, reach + REPICK_M * 2, (kind, t) => found[kind].push(t));
    this.limit = Infinity;
    found.forEach((list, i) => {
      const k = this.kinds[i];
      if (list.length > max) {
        // A wood: only as far as they last, so none is left out nearer than that.
        const d = (t: NearTree) => Math.hypot(t.x - x, t.z - z);
        list.sort((a, b) => d(a) - d(b));
        this.limit = Math.min(this.limit, Math.max(15, d(list[max]) - REPICK_M));
        list.length = max;
      }
      list.forEach((t, j) => {
        k.at.setXYZW(j, t.x, t.ground, t.z, t.h);
        k.shape.setXYZW(j, t.cos, t.sin, t.wide, t.seed);
        k.tint.setXYZ(j, t.r, t.g, t.b);
      });
      k.at.needsUpdate = k.shape.needsUpdate = k.tint.needsUpdate = true;
      k.mesh.geometry.instanceCount = list.length;
    });
  }

  dispose() {
    this.hide();
    this.group.removeFromParent();
    for (const k of this.kinds) { k.mesh.geometry.dispose(); k.mesh.material.dispose(); }
    this.sprays?.dispose();
  }
}
