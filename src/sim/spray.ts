// Spray off a bow and dust off a wheel: soft points moved on the CPU, a few
// hundred at most, only while something's being driven (groundRide.ts).

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';

const MAX = 400;
/** size, grow: metres, and metres a second; dust: 0 white water .. 1 earth; fall: m/s² */
export type Puff = { x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; grow: number; life: number; dust: number; fall: number };

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 aLook; // size (m), share of its life gone, dust
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uPx;
out vec2 vLook;
out vec3 vPos;
void main() {
  vPos = position;
  vLook = aLook.yz;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aLook.x * uPx / max(0.5, gl_Position.w), 1.0, 160.0);
}`;
const FS = /* glsl */ `${COMMON}
in vec2 vLook;
in vec3 vPos;
out highp vec4 fragColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float a = smoothstep(1.0, 0.1, length(p) + 0.35 * (vnoise(p * 2.5 + vPos.xz) - 0.5));
  a *= (1.0 - vLook.x) * smoothstep(0.0, 0.08, vLook.x) * mix(0.6, 0.3, vLook.y);
  if (a < 0.01) discard;
  vec3 col = mix(vec3(0.95, 0.97, 1.0), vec3(0.62, 0.54, 0.43), vLook.y) * (uAmbient * 0.95 + uSunColor * max(uSun.y, 0.0) * 0.7);
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), a);
}`;

export class Spray {
  private puffs: Array<Puff & { t: number }> = [];
  private owed = 0;
  private points: THREE.Points;
  private mat: THREE.RawShaderMaterial;
  constructor(private scene: Scene) {
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'aLook']) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, uniforms: { ...scene.shared, uPx: { value: 500 } } });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    this.points.visible = false;
    scene.layers.add(this.points);
  }

  /** n more puffs (a fraction carries over to the next frame). */
  emit(n: number, make: () => Puff) {
    this.owed = Math.min(20, this.owed + n);
    for (; this.owed >= 1; this.owed--) if (this.puffs.length < MAX) this.puffs.push({ ...make(), t: 0 });
  }

  /** A splash. */
  burst(at: THREE.Vector3, n: number, up: number) {
    for (let i = 0; i < n && this.puffs.length < MAX; i++) {
      const a = Math.random() * 2 * Math.PI, r = Math.random() * 3;
      this.puffs.push({ x: at.x + Math.cos(a) * r * 0.5, y: at.y + 0.3, z: at.z + Math.sin(a) * r * 0.5, vx: Math.cos(a) * r, vy: up * (0.4 + 0.6 * Math.random()), vz: Math.sin(a) * r, size: 0.5, grow: 1, life: 1.3, dust: 0, fall: 8, t: 0 });
    }
  }

  update(dt: number) {
    this.puffs = this.puffs.filter((p) => (p.t += dt) < p.life);
    const g = this.points.geometry, P = g.attributes.position, L = g.attributes.aLook, slow = Math.exp(-dt * 1.2);
    this.puffs.forEach((p, i) => {
      p.vy -= p.fall * dt;
      p.vx *= slow; p.vz *= slow;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      P.setXYZ(i, p.x, p.y, p.z);
      L.setXYZ(i, p.size + p.grow * p.t, p.t / p.life, p.dust);
    });
    P.needsUpdate = L.needsUpdate = true;
    g.setDrawRange(0, this.puffs.length);
    this.points.visible = this.puffs.length > 0;
    const v = this.scene.viewCamera;
    this.mat.uniforms.uPx.value = this.scene.canvas.height / (2 * Math.tan((v.fov * Math.PI) / 360));
  }

  clear() { this.puffs = []; this.points.visible = false; }

  dispose() {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.mat.dispose();
  }
}
