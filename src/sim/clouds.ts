// Live clouds for explore mode: GOES-West GeoColor (NASA GIBS, ~10 min
// cadence, 1-2 km, covers the US) on a sheet a few km up. GeoColor is a true
// colour picture, ground included, so only its bright, colourless parts
// (cloud) are kept. Shown from high up; it fades out as you come down.

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';

const URL = (z: number, x: number, y: number) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-West_ABI_GeoColor/default/default/GoogleMapsCompatible_Level7/${z}/${y}/${x}.png`;
const T = 256;
const N = 5; // tiles across the sheet
/** Cloud base above sea level (m, before vertical exaggeration). */
const ALT = 3000;
/** Shown from FADE_IN[0] camera distance, fully by FADE_IN[1]. */
export const CLOUD_FADE: [number, number] = [40000, 90000]; // below, the forecast's cloud deck (cloudDeck.ts) shows

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

const VS = /* glsl */ `${COMMON}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform vec4 uMerc;
uniform vec4 uOrigin;
uniform vec2 uScale;
uniform float uAlt;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec2 merc = mix(uMerc.xy, uMerc.zw, aUV);
  float lon = merc.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(3.14159265 * (1.0 - 2.0 * merc.y))));
  vec3 pos = vec3(uOrigin.z + (lon - uOrigin.x) * uScale.x, uAlt, uOrigin.w + (uOrigin.y - lat) * uScale.y);
  vec2 d = pos.xz - uEye.xz;
  pos.y -= dot(d, d) / (2.0 * 6371000.0);
  vUV = aUV;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

const FS = /* glsl */ `${COMMON}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uCloudTex;
uniform float uOpacity;
out highp vec4 fragColor;
void main() {
  vec3 c = texture(uCloudTex, vUV).rgb;
  float lo = min(c.r, min(c.g, c.b)), hi = max(c.r, max(c.g, c.b));
  // Cloud is bright and grey; land, sea and city lights are coloured or dark.
  // Soft ramps: thin cloud stays see-through, edges don't turn to blocks.
  float a = smoothstep(0.22, 0.8, lo) * (1.0 - smoothstep(0.08, 0.3, hi - lo)) * texture(uCloudTex, vUV).a;
  vec2 e = min(vUV, 1.0 - vUV);
  a *= smoothstep(0.0, 0.08, min(e.x, e.y));
  a = clamp(a * 1.15, 0.0, 1.0) * uOpacity;
  if (a < 0.01) discard;
  float sunUp = max(uSun.y, 0.0);
  // Thick cloud bright, thin cloud greyer.
  vec3 albedo = vec3(mix(0.62, 1.0, smoothstep(0.3, 0.9, lo)));
  vec3 col = albedo * (uAmbient * 0.9 + uSunColor * (0.35 + 0.6 * sunUp));
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos) * 0.5), a * 0.88);
}`;

function grid(n: number) {
  const uv = new Float32Array(n * n * 2);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { uv[(y * n + x) * 2] = x / (n - 1); uv[(y * n + x) * 2 + 1] = y / (n - 1); }
  const idx: number[] = [];
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      const a = y * n + x;
      idx.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

export class Clouds {
  private mesh: THREE.Mesh;
  private mat: THREE.RawShaderMaterial;
  private canvas = document.createElement('canvas');
  private raw = document.createElement('canvas');
  private tex: THREE.CanvasTexture;
  private cache = new Map<string, Promise<ImageBitmap | null>>();
  private key = '';
  private loading = false;
  private ready = false;
  enabled = true;
  /** Hidden while sandbox weather sets the cloud (the satellite shows today's real sky). */
  hidden = false;

  constructor(private scene: Scene) {
    this.canvas.width = this.canvas.height = this.raw.width = this.raw.height = N * T;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.flipY = false;
    this.tex.colorSpace = THREE.NoColorSpace;
    const far = scene.farField!;
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
      transparent: true, depthWrite: false,
      uniforms: {
        ...scene.shared,
        uCloudTex: { value: this.tex },
        uMerc: { value: new THREE.Vector4(0, 0, 1, 1) },
        uOrigin: { value: far.origin },
        uScale: { value: far.scale },
        uAlt: { value: ALT * 2 },
        uOpacity: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(grid(96), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    scene.layers.add(this.mesh);
  }

  private tile(z: number, x: number, y: number) {
    const k = `${z}/${x}/${y}`;
    let p = this.cache.get(k);
    if (!p) {
      p = fetch(URL(z, x, y)).then((r) => (r.ok ? r.blob().then((b) => createImageBitmap(b)) : null)).catch(() => null);
    }
    // Keep this sheet together at the newest end, including cache hits.
    this.cache.delete(k);
    this.cache.set(k, p);
    return p;
  }

  private async load(z: number, cx: number, cy: number) {
    this.loading = true;
    const h = Math.floor(N / 2), n = 2 ** z;
    const bms = await Promise.all(Array.from({ length: N * N }, (_, k) => {
      const x = cx - h + (k % N), y = cy - h + Math.floor(k / N);
      return y < 0 || y >= n ? Promise.resolve(null) : this.tile(z, ((x % n) + n) % n, y);
    }));
    // Eviction while collecting the sheet can close an earlier hit before drawImage.
    while (this.cache.size > 120) {
      const old = this.cache.keys().next().value!;
      void this.cache.get(old)?.then((b) => b?.close());
      this.cache.delete(old);
    }
    const r = this.raw.getContext('2d')!;
    r.clearRect(0, 0, this.raw.width, this.raw.height);
    bms.forEach((b, k) => b && r.drawImage(b, (k % N) * T, Math.floor(k / N) * T));
    // A slight blur so 1-2 km pixels don't show as blocks up close.
    const g = this.canvas.getContext('2d')!;
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.filter = 'blur(1.2px)';
    g.drawImage(this.raw, 0, 0);
    g.filter = 'none';
    this.tex.needsUpdate = true;
    (this.mat.uniforms.uMerc.value as THREE.Vector4).set((cx - h) / n, (cy - h) / n, (cx - h + N) / n, (cy - h + N) / n);
    this.loading = false;
    this.ready = true;
  }

  update() {
    const s = this.scene, far = s.farField;
    const d = s.viewRange;
    const o = this.enabled && !this.hidden && far ? THREE.MathUtils.smoothstep(d, CLOUD_FADE[0], CLOUD_FADE[1]) : 0;
    this.mat.uniforms.uOpacity.value = o;
    this.mat.uniforms.uAlt.value = ALT * s.exag;
    this.mesh.visible = o > 0 && this.ready;
    if (o <= 0 || !far) return;
    // GIBS serves GeoColor to z7: ~1.2 km per pixel, about 1,000 km across.
    const z = d < 300_000 ? 7 : d < 900_000 ? 6 : 5;
    const [lon, lat] = far.lonLat(s.camera.target[0], s.camera.target[2]);
    const cx = Math.floor(tileX(lon, z)), cy = Math.floor(tileY(lat, z));
    const key = `${z}/${cx}/${cy}`;
    if (key !== this.key && !this.loading) {
      this.key = key;
      void this.load(z, cx, cy);
    }
  }

  dispose() {
    this.scene.layers.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.tex.dispose();
  }
}
