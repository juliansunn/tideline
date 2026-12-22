// The unicorn's rainbow toot (F): round puffs in rainbow order, blown out
// behind, that swell, drift up and fade. Puffs are kept in lon/lat, like the
// craft, so they stay put when the detailed window re-centres under them.

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';

/** Puffs kept at most, how many a toot has, the seconds it takes, and the seconds a puff lasts. */
const MAX = 96, PUFFS = 28, TOOT_S = 0.6, LIFE = 1.8;

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec2 aPuff; // age 0..1, place in the rainbow 0..1
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uTall;
out vec2 vPuff;
void main() {
  vPuff = aPuff;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  float metres = mix(0.7, 3.4, sqrt(aPuff.x));
  gl_PointSize = aPuff.x >= 1.0 ? 0.0 : clamp(metres * projectionMatrix[1][1] * uTall / max(gl_Position.w, 0.1), 2.0, 160.0);
}`;
const FS = /* glsl */ `${COMMON}
in vec2 vPuff;
out highp vec4 fragColor;
void main() {
  if (vPuff.x >= 1.0) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p), a = atan(p.y, p.x);
  float edge = 0.86 + 0.1 * sin(a * 5.0 + vPuff.y * 30.0); // lumpy, like a cartoon cloud
  vec3 col = clamp(abs(mod(vPuff.y * 5.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  col = mix(col, vec3(1.0), 0.12 + 0.3 * smoothstep(0.7, 0.0, length(p + vec2(0.3, 0.35)))); // lit from the top left
  fragColor = vec4(col * 1.15, smoothstep(edge, edge - 0.25, r) * (1.0 - vPuff.x * vPuff.x) * 0.9);
}`;

type Puff = { lon: number; lat: number; y: number; vx: number; vy: number; vz: number; age: number; hue: number };

export class Toot {
  private puffs: Puff[] = [];
  private left = 0;
  private due = 0;
  private points: THREE.Points;

  constructor(private scene: Scene) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aPuff', new THREE.BufferAttribute(new Float32Array(MAX * 2), 2).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(g, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, uniforms: { ...scene.shared, uTall: { value: 600 } },
    }));
    this.points.onBeforeRender = (r) => { (this.points.material as THREE.RawShaderMaterial).uniforms.uTall.value = r.getCurrentViewport(viewport).w / 2; };
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.points.visible = false;
    scene.layers.add(this.points);
    scene.warm?.(this.points); // (test scenes have none)
  }

  /** Puffs in the air. */
  get count() { return this.puffs.length; }

  start() {
    this.left = PUFFS;
    this.due = 0;
  }

  clear() {
    this.left = 0;
    this.puffs = [];
    this.points.visible = false;
  }

  /** from: where they come out; back: the way they're blown (unit); v: the craft's velocity (m/s). */
  update(dt: number, from: THREE.Vector3, back: THREE.Vector3, v: THREE.Vector3) {
    if (!this.left && !this.puffs.length) return;
    const far = this.scene.farField!;
    for (const p of this.puffs) p.age += dt / LIFE;
    this.puffs = this.puffs.filter((p) => p.age < 1);
    this.due += dt;
    for (; this.left && this.due > 0; this.due -= TOOT_S / PUFFS, this.left--) {
      const r = () => (Math.random() - 0.5) * 5;
      const [lon, lat] = far.lonLat(from.x - v.x * this.due, from.z - v.z * this.due);
      // They keep much of the craft's speed at first, so the cloud hangs just behind instead of being left at once.
      this.puffs.push({
        lon, lat, y: from.y - v.y * this.due, vx: v.x * 0.75 + back.x * 6 + r(), vy: v.y * 0.75 + back.y * 6 + 1.5 + r() * 0.6, vz: v.z * 0.75 + back.z * 6 + r(),
        age: this.due / LIFE, hue: 1 - (this.left - 1) / (PUFFS - 1),
      });
    }
    if (this.puffs.length > MAX) this.puffs.splice(0, this.puffs.length - MAX);
    const pos = this.points.geometry.attributes.position as THREE.BufferAttribute, info = this.points.geometry.attributes.aPuff as THREE.BufferAttribute;
    const slow = Math.exp(-dt / 1.2);
    this.puffs.forEach((p, i) => {
      const [x0, z0] = far.toLocal(p.lon, p.lat), x = x0 + p.vx * dt, z = z0 + p.vz * dt;
      p.y += p.vy * dt;
      p.vx *= slow; p.vy *= slow; p.vz *= slow;
      [p.lon, p.lat] = far.lonLat(x, z);
      pos.setXYZ(i, x, p.y, z);
      info.setXY(i, p.age, p.hue);
    });
    pos.needsUpdate = info.needsUpdate = true;
    this.points.geometry.setDrawRange(0, this.puffs.length);
    this.points.visible = this.puffs.length > 0;
  }

  dispose() {
    this.scene.layers.remove(this.points);
    this.points.geometry.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

const viewport = new THREE.Vector4();
