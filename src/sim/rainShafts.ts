// One instanced draw. Thin curtains face the eye, share the deck's geographic
// transform and lighting, and leave near-camera rain to the screen pass.
import * as THREE from 'three';
import type { WeatherGrid } from '../data/weatherGrid';
import type { Scene } from './scene';
import { COMMON } from './shaders';
import { sampleFrame, type FieldCell } from './weatherField';

const VS = /* glsl */ `${COMMON}
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform vec4 uOrigin;
uniform vec2 uScale;
uniform float uAltY;
in vec3 position;
in vec4 aCell; // longitude, latitude, strength, shade
out vec3 vPos;
out vec4 vRain;
out vec2 vNoise;
void main() {
  vec2 centre = uOrigin.zw + (aCell.xy - uOrigin.xy) * vec2(uScale.x, -uScale.y);
  vec2 d = centre - uEye.xz;
  float r = length(d);
  vec2 side = vec2(-d.y, d.x) / max(r, 1.0);
  float fall = 0.5 - position.y;
  float across = position.x * mix(5100.0, 9400.0, aCell.z);
  // Roughly three minutes from cloud base to surface at terminal speed.
  vec2 xz = centre + side * across + uWind * (180.0 * fall);
  vec2 delta = xz - uEye.xz;
  float y = uAltY * (1.025 - fall * 1.10) - dot(delta, delta) / 12742000.0;
  vPos = vec3(xz.x, y, xz.y);
  float fade = smoothstep(3000.0, 8000.0, r) * (1.0 - smoothstep(32000.0, 49000.0, r));
  vRain = vec4(position.x * 2.0, fall, aCell.z * fade, aCell.w);
  vNoise = vec2((across - dot(side, uWind) * uTime) / 170.0, fall * 2.8 - uTime * 0.016)
         + fract(aCell.xy * 13.3) * 57.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vPos, 1.0);
}`;

const FS = /* glsl */ `${COMMON}
uniform float uOpacity;
in vec3 vPos;
in vec4 vRain;
in vec2 vNoise;
out highp vec4 fragColor;
void main() {
  float a = uOpacity * vRain.z * (1.0 - smoothstep(0.20, 1.0, abs(vRain.x)));
  a *= smoothstep(0.0, 0.055, vRain.y) * (1.0 - smoothstep(0.64, 1.0, vRain.y));
  if (a < 0.005) discard;
  a *= 0.20 + 0.36 * vnoise(vNoise) + 0.24 * vnoise(vNoise * vec2(4.7, 1.8));
  float forward = max(dot(normalize(vPos - uEye), uSunDisc), 0.0);
  float glow = pow(forward, 8.0) * smoothstep(-0.02, 0.08, uSunDisc.y);
  vec3 col = vRain.w * (uAmbient * 1.15 + uSunColor * 0.22) + uSunColor * glow * 0.55;
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos) * 0.75), a);
}`;

export class RainShafts {
  private mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>;
  private grid: WeatherGrid | null = null;
  private key = NaN;
  private cells: readonly FieldCell[] | null = null;

  constructor(private scene: Scene, uniforms: Record<string, THREE.IUniform>) {
    const quad = new THREE.PlaneGeometry();
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', quad.attributes.position);
    geo.setIndex(quad.index);
    this.mesh = new THREE.Mesh(geo, new THREE.RawShaderMaterial({
      uniforms, vertexShader: VS, fragmentShader: FS, glslVersion: THREE.GLSL3,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;
    scene.layers.add(this.mesh);
  }

  /**
   * Shafts under the rain. `key` changes whenever the frame (or cells) do.
   * With radar cells (weatherField.ts fieldCells over the composed field)
   * each shaft stands under a radar cell and moves with it; without, they
   * come from the forecast frame, three samples per grid interval.
   */
  update(enabled: boolean, grid: WeatherGrid | null, frame: Float32Array | null, key: number, cells?: readonly FieldCell[] | null) {
    this.mesh.visible = false;
    if (!enabled || !grid || !frame) return;
    const geo = this.mesh.geometry;
    if (grid !== this.grid || key !== this.key || (cells ?? null) !== this.cells) {
      this.grid = grid;
      this.key = key;
      this.cells = cells ?? null;
      // Three samples per forecast interval keep narrow cores distinct.
      const n = (grid.n - 1) * 3, size = Math.max(n * n, cells?.length ?? 0);
      let attr = geo.getAttribute('aCell') as THREE.InstancedBufferAttribute;
      if (!attr || attr.count < size) {
        attr = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(size, 256) * 4), 4);
        geo.setAttribute('aCell', attr);
      }
      let count = 0;
      const put = (lon: number, lat: number, w: { rainMm: number; low: number; mid: number }) => {
        if (w.rainMm <= 2) return;
        const strength = Math.min(1, (w.rainMm - 2) * 0.6, 0.25 + (w.rainMm - 2) / 8);
        const shade = (0.92 - 0.42 * Math.max(w.low, w.mid * 0.85)) * (1 - 0.35 * strength);
        attr.setXYZW(count++, lon, lat, strength, shade);
      };
      if (cells) for (const c of cells) put(c.lon, c.lat, c);
      else for (let j = 1; j < n; j++) for (let i = 1; i < n; i++) {
        const lon = grid.lon0 + i * grid.step / 3, lat = grid.lat0 + j * grid.step / 3;
        put(lon, lat, sampleFrame(grid, frame, lat, lon));
      }
      geo.instanceCount = count;
      attr.needsUpdate = true;
    }
    this.mesh.visible = geo.instanceCount > 0;
  }

  dispose() {
    this.scene.layers.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
