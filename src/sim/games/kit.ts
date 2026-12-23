// What the games share: levels, a seeded shuffle, lit and glowing materials, and bursts of sparks.

import * as THREE from 'three';
import { COMMON } from '../shaders';
import type { Aircraft } from '../aircraft';
import type { CraftSpec } from '../craft';
import type { Scene } from '../scene';

/** Who's flying: steers itself and can't crash; the ordinary controls; the same with everything tighter. */
export type Level = 'little' | 'big' | 'ace';

/** The same numbers from the same seed, 0..1 (mulberry32). */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every ride flies a game at the same speed, so the pick is for looks (the saucer still hovers and slides). */
export const CRUISE = 52;
export const fair = (s: CraftSpec): CraftSpec => ({ ...s, cruise: CRUISE, max: 96, stall: s.stall ? 14 : 0, bank: s.arcade ? s.bank : 1, roll: s.arcade ? s.roll : 2.4, gamma: 0.3, water: false });

/** An angle as -π..π. */
export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Which way a point is when it's out of sight: -1 left, 1 right, 0 in view. */
export function sideOf(plane: Aircraft, x: number, z: number): -1 | 0 | 1 {
  const p = plane.where(), a = wrap(Math.atan2(p.x - x, p.z - z) - p.heading);
  return Math.abs(a) < 0.5 ? 0 : a > 0 ? -1 : 1;
}

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
out vec3 vPos;
out vec3 vN;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vPos = w.xyz;
  vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const GLOW_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
uniform vec3 uTint;
uniform float uAlpha;
out highp vec4 fragColor;
void main() {
  float face = abs(dot(normalize(vN), normalize(uEye - vPos)));
  fragColor = vec4(uTint * (0.8 + 0.5 * face) + pow(1.0 - face, 3.0) * 0.45, uAlpha);
}`;
/** Lit like a craft; uFlash whitens it (just hit). */
export const LIT = /* glsl */ `
uniform float uFlash;
vec3 lit(vec3 albedo, vec3 n, vec3 V, vec3 pos) {
  vec3 light = uAmbient * (0.7 + 0.5 * (0.5 + 0.5 * n.y)) + uSunColor * max(dot(n, uSun), 0.0);
  float wet = pow(max(dot(reflect(-uSun, n), V), 0.0), 40.0) * 0.5;
  vec3 col = albedo * light + uSunColor * wet + albedo * pow(1.0 - max(dot(n, V), 0.0), 3.0) * 0.6;
  return aerialPerspective(mix(col, vec3(1.6), uFlash), pos, 0.0);
}`;
const LIT_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
uniform vec3 uTint;
out highp vec4 fragColor;
${LIT}
void main() {
  vec3 n = normalize(vN), V = normalize(uEye - vPos);
  if (!gl_FrontFacing) n = -n;
  fragColor = vec4(lit(uTint, n, V, vPos), 1.0);
}`;

export function material(scene: Scene, vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>, transparent = false) {
  return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, transparent, depthWrite: !transparent, side: THREE.DoubleSide, uniforms: { ...scene.shared, ...uniforms } });
}
export const glow = (scene: Scene, colour: number, alpha = 1) => material(scene, VS, GLOW_FS, { uTint: { value: new THREE.Color(colour) }, uAlpha: { value: alpha } }, alpha < 1);
export const matte = (scene: Scene, colour: number) => material(scene, VS, LIT_FS, { uTint: { value: new THREE.Color(colour) }, uFlash: { value: 0 } });

const SPARKS = 56, SPARK_S = 1.2;
const SPARK_VS = /* glsl */ `${COMMON}
in vec3 position;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 uFrom;
uniform float uT;
uniform float uWide;
void main() {
  vec3 p = uFrom + position * uWide * (0.15 + 1.0 - exp(-uT * 2.5)) - vec3(0.0, 9.0 * uT * uT, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  gl_PointSize = clamp(uWide * 40.0 / max(gl_Position.w, 1.0), 3.0, 30.0) * (1.0 - uT / ${SPARK_S.toFixed(1)});
}`;
const SPARK_FS = /* glsl */ `${COMMON}
uniform vec3 uTint;
out highp vec4 fragColor;
void main() {
  vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
  fragColor = vec4(uTint * 1.6 + 0.3, smoothstep(1.0, 0.2, sqrt(p.x) + sqrt(p.y)));
}`;

/** Bursts of sparks, a few at once. Positions are kept from an origin that moves when the window re-centres. */
export class Bursts {
  readonly group = new THREE.Group();
  private all: { mesh: THREE.Points; t: number; x: number; y: number; z: number }[] = [];
  private next = 0;
  private geo = new THREE.BufferGeometry();

  constructor(scene: Scene) {
    const dirs: number[] = [];
    for (let i = 0; i < SPARKS; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(0.35 + 0.65 * Math.random());
      dirs.push(v.x, v.y, v.z);
    }
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute(dirs, 3));
    for (let i = 0; i < 6; i++) {
      const mesh = new THREE.Points(this.geo, material(scene, SPARK_VS, SPARK_FS, { uTint: { value: new THREE.Color() }, uFrom: { value: new THREE.Vector3() }, uT: { value: 0 }, uWide: { value: 20 } }, true));
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      mesh.visible = false;
      this.group.add(mesh);
      this.all.push({ mesh, t: Infinity, x: 0, y: 0, z: 0 });
    }
  }

  /** wide: how far they fly (m). */
  at(x: number, y: number, z: number, colour: number, wide = 24) {
    const b = this.all[this.next++ % this.all.length], u = (b.mesh.material as THREE.RawShaderMaterial).uniforms;
    Object.assign(b, { t: 0, x, y, z });
    u.uTint.value.set(colour);
    u.uWide.value = wide;
  }

  update(dt: number, ox = 0, oy = 0, oz = 0) {
    for (const b of this.all) {
      b.t += dt;
      b.mesh.visible = b.t < SPARK_S;
      if (!b.mesh.visible) continue;
      const u = (b.mesh.material as THREE.RawShaderMaterial).uniforms;
      u.uT.value = b.t;
      u.uFrom.value.set(b.x + ox, b.y + oy, b.z + oz);
    }
  }

  dispose() {
    this.geo.dispose();
    for (const b of this.all) (b.mesh.material as THREE.Material).dispose();
  }
}
