// Horizon rings for explore mode: coarser terrain and imagery around the
// 3×3 tile window, out to a few hundred km, so the mountains behind a beach
// and the far side of a bay are there. Two rings of Web Mercator tiles:
// AWS Terrain Tiles (Terrarium, free, no key) for heights and the USGS
// imagery basemap (public domain) for colour. Each ring has a hole where the
// ring inside it (or the detailed window) draws. The sea outside the window is
// a flat, shaded surface at the current water level; the Earth's curvature
// drops distant ground below the horizon.

import * as THREE from 'three';
import { COMMON } from './shaders';

const TERRAIN = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const IMAGERY = (z: number, x: number, y: number) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
const T = 256;
const M_PER_DEG = 111_132;

// Ring zoom levels: z11 is ~60 m per pixel at mid latitudes (5×5 tiles, about
// ±35 km); z8 is ~490 m (5×5 tiles, about ±300 km).
const RINGS = [
  { z: 11, n: 5, grid: 512 },
  { z: 8, n: 5, grid: 384 },
];

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

// Terrarium has open sea near shore as ~0 m with a little noise.
const SAMPLE = /* glsl */ `
const float SEA = 1.5;
float ringElev(vec2 uv) {
  vec2 f = clamp(uv, 0.0, 1.0) * vec2(uRingSize - 1);
  ivec2 i = ivec2(floor(f));
  vec2 t = fract(f);
  ivec2 m = uRingSize - 1;
  float a = texelFetch(uRingElev, min(i, m), 0).r;
  float b = texelFetch(uRingElev, min(i + ivec2(1, 0), m), 0).r;
  float c = texelFetch(uRingElev, min(i + ivec2(0, 1), m), 0).r;
  float d = texelFetch(uRingElev, min(i + ivec2(1, 1), m), 0).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
`;

const VS = /* glsl */ `${COMMON}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform sampler2D uRingElev;
uniform ivec2 uRingSize;
uniform vec4 uMerc;    // ring box in normalised Web Mercator: x0, y0, x1, y1
uniform vec4 uOrigin;  // lon, lat of the local origin, and its x, z (m)
uniform float uLevel;
out vec2 vUV;
out vec3 vPos;
out vec2 vLonLat;
out float vElev;
${SAMPLE}void main() {
  vec2 merc = mix(uMerc.xy, uMerc.zw, aUV);
  float lon = merc.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(3.14159265 * (1.0 - 2.0 * merc.y))));
  float e = ringElev(aUV);
  float y = e > SEA ? e : uLevel;
  vec3 pos = vec3(uOrigin.z + (lon - uOrigin.x) * ${M_PER_DEG}.0 * cos(radians(lat)), y * uExag, uOrigin.w + (uOrigin.y - lat) * ${M_PER_DEG}.0);
  vec2 d = pos.xz - uEye.xz;
  pos.y -= dot(d, d) / (2.0 * 6371000.0); // the Earth's curvature
  vUV = aUV;
  vPos = pos;
  vLonLat = vec2(lon, lat);
  vElev = e;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

const FS = /* glsl */ `${COMMON}
in vec2 vUV;
in vec3 vPos;
in vec2 vLonLat;
in float vElev;
uniform sampler2D uRingElev;
uniform sampler2D uRingImg;
uniform ivec2 uRingSize;
uniform vec2 uRingCell;  // metres per elevation texel (x, z)
uniform vec4 uHole;      // lon/lat box drawn by the ring inside: w, s, e, n
uniform float uLevel;
uniform float uHasImg;
out highp vec4 fragColor;
${SAMPLE}
float re(vec2 uv) { return ringElev(uv); }
vec3 ramp(float e) {
  if (e < 3.0) return vec3(0.74, 0.69, 0.56);
  return mix(vec3(0.40, 0.46, 0.32), vec3(0.52, 0.48, 0.40), clamp((e - 50.0) / 900.0, 0.0, 1.0));
}
void main() {
  if (vLonLat.x > uHole.x && vLonLat.x < uHole.z && vLonLat.y > uHole.y && vLonLat.y < uHole.w) discard;
  vec3 view = uEye - vPos;
  float dist = length(view);
  vec3 V = view / dist;
  vec3 col;
  vec2 px = 1.0 / vec2(uRingSize);
  float e = re(vUV);
  if (e <= SEA) {
    // Distant sea: sky reflection, a sun glint and slow ripples; no waves.
    vec2 q = vPos.xz * 0.004 + uTime * vec2(0.01, 0.006);
    vec3 n = normalize(vec3((vnoise(q) - 0.5) * 0.04, 1.0, (vnoise(q + 9.1) - 0.5) * 0.04));
    vec3 body = vec3(0.01, 0.075, 0.14) * (uAmbient * 1.1 + uSunColor * 0.4);
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 R = reflect(-V, n);
    col = mix(body, skyColor(R), fres * 0.7);
    float rs = max(dot(R, uSun), 0.0);
    col += uSunColor * (pow(rs, 400.0) * 3.0 + pow(rs, 60.0) * 0.15) * (1.0 - 0.85 * uCloud);
  } else {
    float dx = (re(vUV + vec2(px.x, 0.0)) - re(vUV - vec2(px.x, 0.0))) * uExag / (2.0 * uRingCell.x);
    float dz = (re(vUV + vec2(0.0, px.y)) - re(vUV - vec2(0.0, px.y))) * uExag / (2.0 * uRingCell.y);
    vec3 n = normalize(vec3(-dx, 1.0, -dz));
    vec3 albedo = ramp(e);
    if (uHasImg > 0.5) {
      vec3 img = texture(uRingImg, vUV).rgb;
      albedo = mix(albedo, img, smoothstep(0.015, 0.05, max(img.r, max(img.g, img.b))));
    }
    float slope = 1.0 - n.y;
    albedo = mix(albedo, vec3(0.50, 0.46, 0.40), smoothstep(0.45, 0.8, slope) * 0.4);
    float lambert = max(dot(n, uSun), 0.0);
    vec3 light = uAmbient * (0.65 + 0.45 * (0.5 + 0.5 * n.y)) * 0.8 + uSunColor * lambert * 0.95;
    col = albedo * light * 1.1;
  }
  // Long-range haze: gentler than the near field's so ridges 50+ km away
  // still read against the sky, fading into it near the horizon.
  // Matches the near field's haze out to 12 km, then thins out.
  float dn = max(dist - uFogNear, 0.0);
  float tau = 1.1 * min(dn, 12000.0) / uFogFar + 0.3 * max(dn - 12000.0, 0.0) / uFogFar;
  float f = (1.0 - exp(-tau)) * 0.9;
  fragColor = vec4(mix(col, uFogColor, f), 1.0);
}`;

function gridGeometry(n: number) {
  const uv = new Float32Array(n * n * 2);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { uv[(y * n + x) * 2] = x / (n - 1); uv[(y * n + x) * 2 + 1] = y / (n - 1); }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      const a = y * n + x, b = a + 1, c = a + n, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

async function bitmap(url: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  try {
    const r = await fetch(url, { signal });
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch {
    return null;
  }
}

type Ring = {
  z: number; n: number;
  key: string;
  mesh: THREE.Mesh;
  mat: THREE.RawShaderMaterial;
  elevTex: THREE.DataTexture;
  imgTex: THREE.CanvasTexture;
  box: [number, number, number, number]; // lon/lat box covered: w, s, e, n
  abort: AbortController | null;
};

export class FarField {
  readonly group = new THREE.Group();
  private rings: Ring[] = [];
  private origin = new THREE.Vector4();
  private window: [number, number, number, number] = [0, 0, 0, 0];
  private disposed = false;
  /** Rings with their tiles in. */
  ready = 0;

  constructor(shared: Record<string, THREE.IUniform>, small: boolean) {
    for (const r of RINGS) {
      const elevTex = new THREE.DataTexture(new Float32Array(4).fill(-50), 2, 2, THREE.RedFormat, THREE.FloatType);
      elevTex.minFilter = elevTex.magFilter = THREE.NearestFilter;
      elevTex.needsUpdate = true;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2;
      const imgTex = new THREE.CanvasTexture(canvas);
      imgTex.colorSpace = THREE.NoColorSpace;
      imgTex.minFilter = THREE.LinearMipmapLinearFilter;
      imgTex.anisotropy = 4;
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
        uniforms: {
          ...shared,
          uRingElev: { value: elevTex },
          uRingImg: { value: imgTex },
          uRingSize: { value: new THREE.Vector2(2, 2) },
          uRingCell: { value: new THREE.Vector2(1000, 1000) },
          uMerc: { value: new THREE.Vector4(0, 0, 1, 1) },
          uOrigin: { value: this.origin },
          uHole: { value: new THREE.Vector4(0, 0, 0, 0) },
          uHasImg: { value: 0 },
        },
      });
      const mesh = new THREE.Mesh(gridGeometry(small ? r.grid / 2 : r.grid), mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.rings.push({ z: r.z, n: r.n, key: '', mesh, mat, elevTex, imgTex, box: [0, 0, 0, 0], abort: null });
    }
  }

  /** The detailed window's lon/lat box and its size in local metres. Moves the
   *  rings' origin and reloads a ring once the window leaves its centre tile. */
  setWindow(bbox: [number, number, number, number], extent: [number, number]) {
    this.window = bbox;
    const [w, s, e, n] = bbox;
    this.origin.set((w + e) / 2, (s + n) / 2, extent[0] / 2, extent[1] / 2);
    this.rings.forEach((r, i) => {
      const cx = Math.floor(tileX(this.origin.x, r.z)), cy = Math.floor(tileY(this.origin.y, r.z));
      const key = `${r.z}/${cx}/${cy}`;
      if (key !== r.key) { r.key = key; void this.load(r, cx, cy); }
      this.updateHole(i);
    });
  }

  private updateHole(i: number) {
    const hole = this.rings[i].mat.uniforms.uHole.value as THREE.Vector4;
    if (i === 0) hole.set(...this.window);
    else {
      const inner = this.rings[i - 1];
      // Until the inner ring is in, draw everything outside the window.
      hole.set(...(inner.mesh.visible ? inner.box : this.window));
    }
  }

  private async load(r: Ring, cx: number, cy: number) {
    r.abort?.abort();
    const ac = new AbortController();
    r.abort = ac;
    const h = (r.n - 1) / 2;
    const x0 = cx - h, y0 = cy - h;
    const size = r.n * T;
    const jobs: Array<Promise<void>> = [];
    const elev = new Float32Array(size * size).fill(0);
    const can = document.createElement('canvas');
    can.width = can.height = size;
    const ctx = can.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    const scratch = new OffscreenCanvas(T, T);
    const sctx = scratch.getContext('2d', { willReadFrequently: true })!;
    let imgs = 0;
    for (let ty = 0; ty < r.n; ty++)
      for (let tx = 0; tx < r.n; tx++) {
        const X = x0 + tx, Y = y0 + ty;
        jobs.push(bitmap(TERRAIN(r.z, X, Y), ac.signal).then((bm) => {
          if (!bm) return;
          sctx.drawImage(bm, 0, 0);
          const d = sctx.getImageData(0, 0, T, T).data;
          for (let y = 0; y < T; y++)
            for (let x = 0; x < T; x++) {
              const k = (y * T + x) * 4;
              elev[(ty * T + y) * size + tx * T + x] = d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
            }
        }));
        jobs.push(bitmap(IMAGERY(r.z, X, Y), ac.signal).then((bm) => {
          if (!bm) return;
          ctx.drawImage(bm, tx * T, ty * T, T, T);
          imgs++;
        }));
      }
    await Promise.all(jobs);
    if (ac.signal.aborted || this.disposed) return;
    const Z = 2 ** r.z;
    const merc = [x0 / Z, y0 / Z, (x0 + r.n) / Z, (y0 + r.n) / Z] as const;
    const lonOf = (mx: number) => mx * 360 - 180;
    const latOf = (my: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
    r.box = [lonOf(merc[0]), latOf(merc[3]), lonOf(merc[2]), latOf(merc[1])];
    r.elevTex.dispose();
    r.elevTex = new THREE.DataTexture(elev, size, size, THREE.RedFormat, THREE.FloatType);
    r.elevTex.minFilter = r.elevTex.magFilter = THREE.NearestFilter;
    r.elevTex.needsUpdate = true;
    r.imgTex.dispose();
    r.imgTex = new THREE.CanvasTexture(can);
    r.imgTex.colorSpace = THREE.NoColorSpace;
    r.imgTex.minFilter = THREE.LinearMipmapLinearFilter;
    r.imgTex.anisotropy = 4;
    const u = r.mat.uniforms;
    u.uRingElev.value = r.elevTex;
    u.uRingImg.value = r.imgTex;
    (u.uRingSize.value as THREE.Vector2).set(size, size);
    const midLat = (r.box[1] + r.box[3]) / 2;
    (u.uRingCell.value as THREE.Vector2).set(((r.box[2] - r.box[0]) * M_PER_DEG * Math.cos((midLat * Math.PI) / 180)) / size, ((r.box[3] - r.box[1]) * M_PER_DEG) / size);
    (u.uMerc.value as THREE.Vector4).set(...merc);
    u.uHasImg.value = imgs > 0 ? 1 : 0;
    r.mesh.visible = true;
    this.ready = this.rings.filter((x) => x.mesh.visible).length;
    this.rings.forEach((_, i) => this.updateHole(i));
  }

  dispose() {
    this.disposed = true;
    for (const r of this.rings) {
      r.abort?.abort();
      r.mesh.geometry.dispose();
      r.mat.dispose();
      r.elevTex.dispose();
      r.imgTex.dispose();
    }
  }
}
