import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';

export const MAX_TOWERS = 4;
export const TOWER_PROFILE = /* glsl */ `
uniform vec3 uTowers[${MAX_TOWERS}]; // east, south, intensity
uniform int uTowerCount;
float towerTop(float strength) { return 10000.0 + 2000.0 * strength; }
vec2 shear(float h) {
  return uWind * (5500.0 / max(14.0, length(uWind))) * h * h;
}
float radiusAt(float h, float strength) {
  float stem = 3300.0 + 1500.0 * (1.0 - smoothstep(0.0, 0.47, h));
  return (stem + 5900.0 * smoothstep(0.63, 0.94, h)) * (0.76 + 0.24 * strength);
}
`;

const VS = /* glsl */ `${COMMON}
${TOWER_PROFILE}
uniform mat4 projectionMatrix, modelViewMatrix;
in vec3 position;
out vec3 vPos;
out vec3 vLocal;
void main() {
  vec3 core = uTowers[gl_InstanceID];
  vec2 dir = core.xy - uEye.xz;
  vec2 right = length(dir) > 0.1 ? normalize(vec2(-dir.y, dir.x)) : vec2(1., 0.);
  float h = position.y + 0.5;
  float x = position.x * 32000.0;
  float y = mix(850.0, towerTop(core.z), h) * uExag;
  vPos = vec3(core.x, y - dot(dir, dir) / 12742000.0, core.y);
  vPos.xz += right * x;
  vLocal = vec3(x - dot(shear(h), right), h, core.z);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vPos, 1.0);
}`;

const FS = /* glsl */ `${COMMON}
${TOWER_PROFILE}
uniform float uOpacity;
in vec3 vPos, vLocal;
out vec4 fragColor;
void main() {
  float h = vLocal.y;
  float r = radiusAt(h, vLocal.z);
  float d = length(vPos - uEye);
  vec2 p = vec2(vLocal.x, h * 10500.0 - uTime * 8.0) / 2300.0;
  float px = max(length(dFdx(p)), length(dFdy(p)));
  if (abs(vLocal.x) > r * 1.5) discard;
  float n = fbmAA(p, px);
  float a = 1.0 - smoothstep(0.73, 1.15, abs(vLocal.x) / r + (n - 0.5) * 1.32);
  a *= smoothstep(0.0, 0.05, h) * (1.0 - smoothstep(0.92, 1.0, h + 0.12 * (n - 0.5)));
  a *= smoothstep(400.0, 2400.0, d) * (1.0 - smoothstep(32000.0, 50000.0, d));
  a *= uOpacity * smoothstep(0.0, 0.35, vLocal.z);
  if (a < 0.005) discard;
  vec3 col = uAmbient * (0.34 + 0.61 * h) + uSunColor * (0.08 + h * h * 0.65);
  col *= 0.46 + n * 1.04;
  col += lightningAt(vPos.xz);
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos) * 0.75), a);
}`;

/** The deck uses one instanced draw. Volume mode samples the same cores directly. */
export class StormTowers {
  private cores = Array.from({ length: MAX_TOWERS }, () => new THREE.Vector3());
  private count = { value: 0 };
  private mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>;

  constructor(private scene: Scene, uniforms: Record<string, THREE.IUniform>) {
    uniforms.uTowers = { value: this.cores };
    uniforms.uTowerCount = this.count;
    const plane = new THREE.PlaneGeometry(1, 1, 1, 12);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(plane.index);
    geometry.setAttribute('position', plane.getAttribute('position'));
    this.mesh = new THREE.Mesh(geometry, new THREE.RawShaderMaterial({
      uniforms, glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
      transparent: true, depthWrite: false, forceSinglePass: true, side: THREE.DoubleSide,
    }));
    this.mesh.visible = this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3.9;
    scene.layers.add(this.mesh);
  }

  update(cells: readonly { x: number; z: number; strength: number }[], volume: boolean) {
    const n = this.count.value = Math.min(cells.length, MAX_TOWERS);
    for (let i = 0; i < n; i++) {
      const c = cells[i];
      this.cores[i].set(c.x, c.z, c.strength);
    }
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = !volume && n > 0;
  }

  dispose() {
    this.scene.layers.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
