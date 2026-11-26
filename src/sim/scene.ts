// Three.js terrain + water renderer. The camera is an orbit around a target
// (see orbit.ts); picking ray-marches the heightmap so it matches the shader.

import * as THREE from 'three';
import { TERRAIN_FS, TERRAIN_VS, WATER_FS, WATER_VS } from './shaders';

export type OrbitCamera = { target: [number, number, number]; yaw: number; pitch: number; distance: number };
export type Pick = { x: number; z: number; u: number; v: number; cell: number };

/** A grid of UVs, indexed as triangles. Uses a custom `aUV` attribute, no positions. */
function gridGeometry(cols: number, rows: number, extent: [number, number]): THREE.BufferGeometry {
  const uv = new Float32Array(cols * rows * 2);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      uv[(y * cols + x) * 2] = x / (cols - 1);
      uv[(y * cols + x) * 2 + 1] = y / (rows - 1);
    }
  const idx = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let y = 0; y < rows - 1; y++)
    for (let x = 0; x < cols - 1; x++) {
      const a = y * cols + x;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b;
      idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  geom.setIndex(new THREE.BufferAttribute(idx, 1));
  // No position attribute, so give Three a bound for sorting.
  const r = Math.hypot(extent[0], extent[1]) / 2;
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(extent[0] / 2, 0, extent[1] / 2), r);
  return geom;
}

export class Scene {
  readonly canvas: HTMLCanvasElement;
  readonly elev: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly extent: [number, number];
  exag = 2;
  level = 0;
  runup = 0;
  mhhw = 1.6;
  swashReach = 1;
  showIntertidal = true;
  showSwash = true;
  useImagery = false;
  hasImagery = false;
  waveExag = 3;
  chop = 0.1;
  /** Offshore partitions as drawn: H0 (m, real, at the region edge), period, travel direction. */
  swells: Array<{ h: number; period: number; dir: [number, number] }> = [];
  /** omega * t mod 2pi per component (two per partition), computed in double precision. */
  phases = new Float32Array(6);
  sun: [number, number, number] = [-0.8, 0.36, 0.42];
  camera: OrbitCamera;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private view = new THREE.PerspectiveCamera(45, 1, 1, 50000);
  private terrainMat: THREE.RawShaderMaterial;
  private waterMat: THREE.RawShaderMaterial;
  private elevTex: THREE.DataTexture;
  private maskTex: THREE.DataTexture;
  private imageTex: THREE.Texture;
  private waveTex: THREE.DataTexture[] = [];
  private disposables: Array<{ dispose(): void }> = [];
  private fog = new THREE.Color(0.07, 0.11, 0.15);

  constructor(canvas: HTMLCanvasElement, opts: {
    elev: Float32Array; width: number; height: number; extent: [number, number];
    waveGrid: [number, number]; waterGrid: number;
  }) {
    const { elev, width, height, extent } = opts;
    this.canvas = canvas;
    this.elev = elev;
    this.width = width;
    this.height = height;
    this.extent = extent;
    this.camera = { target: [extent[0] / 2, 0, extent[1] / 2], yaw: 0, pitch: 0.55, distance: 4000 };

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(this.fog, 1);

    this.elevTex = new THREE.DataTexture(elev, width, height, THREE.RedFormat, THREE.FloatType);
    this.elevTex.minFilter = this.elevTex.magFilter = THREE.NearestFilter;
    this.elevTex.unpackAlignment = 1;
    this.elevTex.needsUpdate = true;

    this.maskTex = new THREE.DataTexture(new Uint8Array(width * height * 2), width, height, THREE.RGFormat, THREE.UnsignedByteType);
    this.maskTex.minFilter = this.maskTex.magFilter = THREE.LinearFilter;
    this.maskTex.unpackAlignment = 1;
    this.maskTex.needsUpdate = true;

    this.imageTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
    this.imageTex.needsUpdate = true;

    const [ww, wh] = opts.waveGrid;
    for (let i = 0; i < 3; i++) {
      const tex = new THREE.DataTexture(new Float32Array(ww * wh * 4), ww, wh, THREE.RGBAFormat, THREE.FloatType);
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.needsUpdate = true;
      this.waveTex.push(tex);
    }

    const shared = {
      uElev: { value: this.elevTex },
      uMask: { value: this.maskTex },
      uSize: { value: new THREE.Vector2(width, height) },
      uExtent: { value: new THREE.Vector2(extent[0], extent[1]) },
      uExag: { value: this.exag },
      uLevel: { value: 0 },
      uTime: { value: 0 },
      uEye: { value: new THREE.Vector3() },
      uFogColor: { value: new THREE.Vector3(this.fog.r, this.fog.g, this.fog.b) },
    };
    const waterUniforms = {
      ...shared,
      uWave0: { value: this.waveTex[0] },
      uWave1: { value: this.waveTex[1] },
      uWave2: { value: this.waveTex[2] },
      uWaveSize: { value: new THREE.Vector2(ww, wh) },
      uSwell: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
      uSwellDir: { value: [new THREE.Vector2(1, 0), new THREE.Vector2(1, 0), new THREE.Vector2(1, 0)] },
      uPhase: { value: this.phases },
      uWaveExag: { value: this.waveExag },
      uSun: { value: new THREE.Vector3() },
      uChop: { value: 0.1 },
    };
    this.terrainMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: TERRAIN_VS,
      fragmentShader: TERRAIN_FS,
      uniforms: {
        ...shared,
        uImagery: { value: this.imageTex },
        uUseImagery: { value: false },
        uShowIntertidal: { value: true },
        uShowSwash: { value: true },
        uRunup: { value: 0 },
        uMhhw: { value: this.mhhw },
        uSwashReach: { value: 1 },
      },
    });
    this.waterMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: WATER_VS,
      fragmentShader: WATER_FS,
      uniforms: waterUniforms, // shares the terrain's uniform objects: one update feeds both
      transparent: true,
      depthWrite: false,
    });

    const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 260000)));
    const terrainGeom = gridGeometry(Math.ceil(width / step), Math.ceil(height / step), extent);
    const wcols = opts.waterGrid;
    const waterGeom = gridGeometry(wcols, Math.max(2, Math.round((wcols * extent[1]) / extent[0])), extent);
    const terrain = new THREE.Mesh(terrainGeom, this.terrainMat);
    const water = new THREE.Mesh(waterGeom, this.waterMat);
    terrain.frustumCulled = water.frustumCulled = false;
    water.renderOrder = 1;
    this.scene.add(terrain, water);
    this.disposables.push(terrainGeom, waterGeom, this.terrainMat, this.waterMat, this.elevTex, this.maskTex, this.imageTex, ...this.waveTex);
  }

  /** Upload a baked refraction field (see waves.ts) for partition i. */
  setWaveField(i: number, data: Float32Array) {
    const tex = this.waveTex[i];
    (tex.image.data as Float32Array).set(data);
    tex.needsUpdate = true;
  }

  setImagery(image: HTMLImageElement) {
    const tex = new THREE.Texture(image);
    tex.flipY = false; // row 0 is north, like the heightmap
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.imageTex.dispose();
    this.imageTex = tex;
    this.disposables.push(tex);
    this.terrainMat.uniforms.uImagery.value = tex;
    this.hasImagery = true;
    this.useImagery = true;
  }

  setMask(mask: Uint8Array) {
    (this.maskTex.image.data as Uint8Array).set(mask);
    this.maskTex.needsUpdate = true;
  }

  /** World x,z (m) for a lon/lat inside bbox. */
  static lonLatToWorld(bbox: [number, number, number, number], extent: [number, number], lon: number, lat: number): [number, number] {
    const [w, s, e, n] = bbox;
    return [((lon - w) / (e - w)) * extent[0], ((n - lat) / (n - s)) * extent[1]];
  }

  eye(): [number, number, number] {
    const c = this.camera;
    const cp = Math.cos(c.pitch);
    return [
      c.target[0] + c.distance * cp * Math.sin(c.yaw),
      c.target[1] + c.distance * Math.sin(c.pitch),
      c.target[2] + c.distance * cp * Math.cos(c.yaw),
    ];
  }

  private syncCamera() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const size = this.renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) this.renderer.setSize(w, h, false);
    const d = this.camera.distance;
    const v = this.view;
    v.aspect = w / Math.max(1, h);
    v.near = Math.max(1, d / 500);
    v.far = d * 12 + 40000;
    v.updateProjectionMatrix();
    const eye = this.eye();
    v.position.set(...eye);
    v.lookAt(...this.camera.target);
    v.updateMatrixWorld();
    return eye;
  }

  render(time: number) {
    const eye = this.syncCamera();
    const u = this.terrainMat.uniforms;
    u.uExag.value = this.exag;
    u.uLevel.value = this.level;
    u.uTime.value = time;
    (u.uEye.value as THREE.Vector3).set(...eye);
    u.uUseImagery.value = this.hasImagery && this.useImagery;
    u.uShowIntertidal.value = this.showIntertidal;
    u.uShowSwash.value = this.showSwash;
    u.uRunup.value = this.runup;
    u.uMhhw.value = this.mhhw;
    u.uSwashReach.value = this.swashReach;
    const w = this.waterMat.uniforms;
    w.uWaveExag.value = this.waveExag;
    w.uChop.value = this.chop;
    (w.uSun.value as THREE.Vector3).set(...this.sun).normalize();
    const sw = w.uSwell.value as THREE.Vector4[];
    const sd = w.uSwellDir.value as THREE.Vector2[];
    for (let i = 0; i < 3; i++) {
      const s = this.swells[i];
      if (s) {
        sw[i].set(s.h, s.period, (2 * Math.PI) / s.period, 1);
        sd[i].set(s.dir[0], s.dir[1]);
      } else sw[i].set(0, 10, 0.6, 0);
    }
    this.renderer.render(this.scene, this.view);
  }

  elevationAtWorld(x: number, z: number): number | null {
    const u = x / this.extent[0];
    const v = z / this.extent[1];
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const fx = u * (this.width - 1);
    const fy = v * (this.height - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(x0 + 1, this.width - 1);
    const y1 = Math.min(y0 + 1, this.height - 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const e = this.elev;
    const w = this.width;
    const top = e[y0 * w + x0] * (1 - tx) + e[y0 * w + x1] * tx;
    const bottom = e[y1 * w + x0] * (1 - tx) + e[y1 * w + x1] * tx;
    return top * (1 - ty) + bottom * ty;
  }

  /** Ray-march from a screen point to the terrain or water surface. */
  pick(clientX: number, clientY: number): Pick | null {
    this.syncCamera();
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.view);
    const p0 = ray.ray.origin;
    const dir = ray.ray.direction;
    const surface = (x: number, z: number) => {
      const g = this.elevationAtWorld(x, z);
      return g === null ? null : Math.max(g, this.level) * this.exag;
    };
    const step = Math.max(this.extent[0] / this.width, 2);
    const maxDist = Math.min(this.view.far, 60000);
    let prev: number | null = null;
    for (let s = 0; s < maxDist; s += step) {
      const y = p0.y + dir.y * s;
      const top = surface(p0.x + dir.x * s, p0.z + dir.z * s);
      if (top === null) continue;
      if (y <= top) {
        let lo = prev ?? s - step;
        let hi = s;
        for (let k = 0; k < 12; k++) {
          const mid = (lo + hi) / 2;
          const yy = p0.y + dir.y * mid;
          const t = surface(p0.x + dir.x * mid, p0.z + dir.z * mid) ?? top;
          if (yy <= t) hi = mid;
          else lo = mid;
        }
        const hx = p0.x + dir.x * hi;
        const hz = p0.z + dir.z * hi;
        const u = hx / this.extent[0];
        const v = hz / this.extent[1];
        const cx = Math.round(u * (this.width - 1));
        const cy = Math.round(v * (this.height - 1));
        return { x: hx, z: hz, u, v, cell: cy * this.width + cx };
      }
      prev = s;
    }
    return null;
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.renderer.dispose();
  }
}
