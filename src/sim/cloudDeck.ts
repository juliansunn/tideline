// Real clouds where you are: the forecast's low and mid cloud cover over a
// ~110 km grid (weatherField.ts) shapes a cloud deck at cloud-base height,
// procedural (noise drifting with the wind) but thick or broken or clear
// where the model says it is, and darker underneath where it rains. Seen
// from below as a ceiling, from above as tops, flown through. High cloud
// stays on the sky dome (shaders.ts cloudAt). The satellite picture
// (clouds.ts) takes over as you climb past ~40 km.
//
// Radar (src/data/radar.ts, US only) sharpens it to ~1 km for the timeline's
// time (now, or IEM's past composites when scrubbed back): cells where the
// storms are, darker under their cores, rain shafts under them, and towers
// and lightning on the convective cores.
//
// Cost: one request per ~25 km moved (or half hour) plus two small radar
// requests per 5 min (about two a second while playing back through the past), a 128 x 128 texture, one
// transparent sheet by default, optional volume (cloudVolume.ts). Both
// are hidden when the sky is clear or the camera is high.

import * as THREE from 'three';
import { RainShafts } from './rainShafts';
import { StormTowers, MAX_TOWERS } from './stormTowers';
import { Lightning } from './lightning';
import { COMMON, SKY_VS } from './shaders';
import { cloudNoise, VOLUME_FS } from './cloudVolume';
import type { Scene } from './scene';
import type { WeatherGrid } from '../data/weatherGrid';
import { FIELD_N, composeField, fieldCells, fieldScratch, frameAt, radarFits, radarWeight, sampleField, totalCover,
  type FieldCell, type LocalWeather } from './weatherField';
import { RadarFeed } from '../data/radar';

/** Cloud base (m above sea level, before vertical exaggeration). */
const BASE = 1400;
/** Shown below FADE[0] camera distance, gone by FADE[1] (the satellite layer fades in over the same). */
export const DECK_FADE: [number, number] = [40000, 90000];
/** Refetch when the view centre is this far (degrees) from the grid's, or the grid this old (s). */
const MOVE_DEG = 0.22;
const MAX_AGE_S = 1800;

const VS = /* glsl */ `${COMMON}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform vec4 uBox;     // lon0, lat0, lon1, lat1
uniform vec4 uOrigin;
uniform vec2 uScale;
uniform float uAltY;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec2 ll = mix(uBox.xy, uBox.zw, aUV);
  vec3 pos = vec3(uOrigin.z + (ll.x - uOrigin.x) * uScale.x, uAltY, uOrigin.w + (uOrigin.y - ll.y) * uScale.y);
  vec2 d = pos.xz - uEye.xz;
  pos.y -= dot(d, d) / (2.0 * 6371000.0);
  vUV = aUV;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

const FS = /* glsl */ `${COMMON}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uField;
uniform float uN;
uniform float uOpacity;
uniform float uAltY;
out highp vec4 fragColor;
void main() {
  vec4 f = texture(uField, (0.5 + vUV * (uN - 1.0)) / uN);
  float cover = max(f.r, f.g * 0.85);
  vec2 e = min(vUV, 1.0 - vUV);
  float a = smoothstep(0.0, 0.12, min(e.x, e.y)) * uOpacity;
  // Flying through the deck: it thins rather than slicing the view.
  a *= smoothstep(40.0, 350.0, abs(uEye.y - vPos.y));
  // Cloud-scale noise (cells a few km), drifting with the wind (faster aloft).
  vec2 p = (vPos.xz + uOceanOffset) / 2600.0 - uWind * uTime * (2.0 / 2600.0);
  // Measure the footprint before any discard so derivatives have all four
  // neighbours. Near the horizon one pixel can span several cloud cells.
  float px = max(length(dFdx(p)), length(dFdy(p)));
  if (cover < 0.03 || a < 0.01) discard;
  float detail = mix(vnoise(p * 4.7 + 3.1), 0.5, smoothstep(0.25, 0.6, px * 4.7));
  float n = fbmAA(p, px) * 0.75 + detail * 0.25;
  float th = 1.0 - cover;
  float dens = smoothstep(th - 0.12, th + 0.16, n + (cover - 0.5) * 0.35);
  a *= dens;
  if (a < 0.01) discard;
  float rain = smoothstep(0.3, 6.0, f.a * 25.5); // mm/h
  float sunUp = max(uSun.y, 0.0);
  // Treat density as a height field. Match the first two fbm cells for
  // their analytic slopes. Finer octaves would shimmer at grazing angles.
  vec2 slope = 0.5 * vnoiseSlope(p) + 0.5075 * vnoiseSlope(p * 2.03 + 17.1);
  float side = -dot(slope, uSun.xz);
  float relief = side * inversesqrt(1.0 + dot(slope, slope)) * (1.0 - smoothstep(0.08, 0.28, px));
  float thick = smoothstep(0.24, 0.78, n);
  vec3 col;
  if (uEye.y > vPos.y) {
    // Sun-facing slopes catch low light even when the tops are nearly level.
    col = vec3(0.97) * (uAmbient * 0.75 + uSunColor * (0.35 + 0.65 * sunUp)) * (0.82 + 0.25 * n);
    col += uSunColor * (0.31 * relief + 0.12 * (thick - 0.5));
  } else {
    // The base: greyer where thick, darker where it rains.
    float shade = mix(0.92, 0.5, dens * cover) * (1.0 - 0.35 * rain);
    // Dense cores absorb light even when the whole sky is overcast.
    shade *= 1.10 - 0.26 * thick;
    col = vec3(shade) * (uAmbient * 1.15 + uSunColor * 0.22);
    // Thin edges transmit more light looking toward the sun. Use the true
    // sun here so moonlight never produces a daytime silver lining.
    float forward = max(dot(normalize(vPos - uEye), uSunDisc), 0.0);
    float rim = (1.0 - dens) * (0.08 + 0.62 * pow(forward, 8.0));
    col += uSunColor * (1.0 - rain) * (0.13 * relief + rim * smoothstep(-0.02, 0.08, uSunDisc.y));
  }
  col += lightningAt(vPos.xz);
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos) * 0.75), a * 0.94);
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

/** Sandbox weather over a grid frame (frameAt layout): uniform cover split
 *  across low, mid and high so their total (totalCover) is exactly cloud,
 *  uniform rain, and no live storm cells. */
export function overrideFrame(frame: Float32Array, storms: Float32Array, cloud?: number, rainMm?: number) {
  const c = cloud === undefined ? null : Math.min(1, Math.max(0, cloud));
  const lo = c === null ? 0 : 1 - (1 - c) ** 0.6, mid = c === null ? 0 : 1 - (1 - c) ** 0.25, hi = c === null ? 0 : 1 - (1 - c) ** 0.15;
  for (let o = 0; o < frame.length; o += 4) {
    if (c !== null) { frame[o] = lo; frame[o + 1] = mid; frame[o + 2] = hi; }
    if (rainMm !== undefined) frame[o + 3] = Math.max(0, rainMm);
  }
  storms.fill(0);
}

export class CloudDeck {
  private mesh: THREE.Mesh;
  private mat: THREE.RawShaderMaterial;
  private noise: THREE.Data3DTexture | null = null;
  // Keep the smaller mirror separate to avoid resizing twice every frame.
  private depthCopies: THREE.WebGLRenderTarget[] = [];
  private tex: THREE.DataTexture | null = null;
  private grid: WeatherGrid | null = null;
  private frame: Float32Array | null = null;
  private storms = new Float32Array(0);
  private cells: { x: number; z: number; strength: number }[] = [];
  private readonly shafts: RainShafts;
  private readonly towers: StormTowers;
  private readonly lightning = new Lightning();
  /** the grid with radar laid in (weatherField.ts composeField), FIELD_N² samples */
  private field = new Float32Array(FIELD_N * FIELD_N * 4);
  private scratch = fieldScratch(FIELD_N);
  private radar = new RadarFeed(FIELD_N);
  private radarSeen = -1;
  /** how much radar counted in the field (0..1) and over which frame's cover */
  private radarW = 0;
  private radarCover: Float32Array | null = null;
  /** rain cells of the field (fieldCells) while radar counts, for the shafts */
  private rainCells: FieldCell[] = [];
  /** radar cores strong enough for a storm tower: lon, lat, strength */
  private cores: { lon: number; lat: number; strength: number }[] = [];
  private fieldV = 0;
  private frameT = NaN;
  private maxCover = 0;
  private fetchedAt = 0;
  private centre: [number, number] | null = null;
  private loading = false;
  private checked = 0;
  enabled = true;
  /** Sandbox weather (engine.sim.weather): its cloud and rain replace the
   *  forecast and radar everywhere, so "Clear skies" clears the deck too. */
  sim: { cloud?: number; rainMm?: number } | null = null;
  private simKey = '';

  constructor(private scene: Scene, private now: () => number) {
    const far = scene.farField!;
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
      forceSinglePass: true,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        ...scene.shared,
        uField: { value: null },
        uOpaqueDepth: { value: null },
        uClipClouds: { value: false },
        uCloudNoise: { value: null },
        uN: { value: 5 },
        uBox: { value: new THREE.Vector4() },
        uOrigin: { value: far.origin },
        uScale: { value: far.scale },
        uAltY: { value: BASE },
        uOpacity: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(grid(40), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
    this.mesh.onBeforeRender = renderer => {
      if (this.noise) this.captureDepth(renderer);
    };
    scene.layers.add(this.mesh);
    this.shafts = new RainShafts(scene, this.mat.uniforms);
    this.towers = new StormTowers(scene, this.mat.uniforms);
    scene.layers.add(this.lightning.mesh);
  }

  // The transparent deck draws after opaque geometry. Resolve depth alone
  // before marching, without reading pixels back or sampling a bound target.
  private captureDepth(renderer: THREE.WebGLRenderer) {
    const src = renderer.getRenderTarget();
    const u = this.mat.uniforms;
    u.uClipClouds.value = false;
    // The direct canvas still uses first-hit depth.
    if (!src?.depthBuffer || src.stencilBuffer) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    // Three r187 uses a separate draw framebuffer for explicit MSAA.
    const props = renderer.properties.get(src) as {
      __webglFramebuffer?: WebGLFramebuffer;
      __webglMultisampledFramebuffer?: WebGLFramebuffer;
    };
    const read = props.__webglMultisampledFramebuffer ?? props.__webglFramebuffer;
    if (!read) return;
    const { width, height } = src;
    const slot = u.uReflPass?.value ? 1 : 0;
    const dst = this.depthCopies[slot] ??= new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RedFormat, depthTexture: new THREE.DepthTexture(width, height),
    });
    dst.setSize(width, height);
    renderer.setRenderTarget(dst);
    try {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    } finally {
      renderer.setRenderTarget(src);
    }
    u.uOpaqueDepth.value = dst.depthTexture;
    u.uClipClouds.value = true;
  }

  /** Swap geometry and shader together. Keep the active weather grid, clock
   * and layer visibility, including any in-flight forecast request. */
  setVolumetric(volume: boolean) {
    if (volume === !!this.noise) return;
    this.noise?.dispose();
    this.depthCopies.forEach(target => target.dispose());
    this.depthCopies.length = 0;
    this.mat.uniforms.uOpaqueDepth.value = null;
    this.noise = volume ? cloudNoise() : null;
    this.mat.uniforms.uCloudNoise.value = this.noise;
    this.mat.vertexShader = volume ? SKY_VS : VS;
    this.mat.fragmentShader = volume ? VOLUME_FS : FS;
    this.mat.needsUpdate = true;
    this.mesh.geometry.dispose();
    this.mesh.geometry = grid(volume ? 2 : 40);
  }

  private async fetch(lat: number, lon: number) {
    this.loading = true;
    try {
      // Open-Meteo straight from the browser, on the same 0.25° snap the server used.
      const { weatherGrid, snapCentre } = await import('../data/weatherGrid');
      const g = (await weatherGrid(snapCentre(+lat.toFixed(3)), snapCentre(+lon.toFixed(3)))) as WeatherGrid;
      if (!g.times?.length) throw new Error('empty');
      this.grid = g;
      this.frame = new Float32Array(g.n * g.n * 4);
      this.storms = new Float32Array(g.n * g.n);
      this.frameT = NaN;
      this.centre = [g.lat0 + ((g.n - 1) / 2) * g.step, g.lon0 + ((g.n - 1) / 2) * g.step];
      this.tex?.dispose();
      this.tex = new THREE.DataTexture(new Uint8Array(FIELD_N * FIELD_N * 4), FIELD_N, FIELD_N, THREE.RGBAFormat, THREE.UnsignedByteType);
      this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter;
      this.tex.colorSpace = THREE.NoColorSpace;
      this.mat.uniforms.uField.value = this.tex;
      this.mat.uniforms.uN.value = FIELD_N;
      const e = g.step * (g.n - 1);
      (this.mat.uniforms.uBox.value as THREE.Vector4).set(g.lon0, g.lat0, g.lon0 + e, g.lat0 + e);
      this.fetchedAt = Date.now() / 1000;
    } catch {
      this.fetchedAt = Date.now() / 1000 - MAX_AGE_S + 120; // try again in a couple of minutes
    } finally {
      this.loading = false;
    }
  }

  /** The grid at the simulation's time with radar laid in, into the texture
   * (only when the time has moved a minute or a radar frame arrived). */
  private refresh(t: number) {
    const g = this.grid, tex = this.tex, r = this.radar;
    const sim = this.sim, cloud = sim?.cloud, rain = sim?.rainMm;
    const simKey = cloud === undefined && rain === undefined ? '' : `${cloud}|${rain}`;
    if (!g || !this.frame || !tex || (Math.abs(t - this.frameT) < 60 && r.version === this.radarSeen && simKey === this.simKey)) return;
    this.frameT = t;
    this.radarSeen = r.version;
    this.simKey = simKey;
    frameAt(g, t, this.frame, this.storms);
    if (simKey) overrideFrame(this.frame, this.storms, cloud, rain);
    const rf = r.at(t), w = !simKey && radarFits(g, rf, FIELD_N) ? radarWeight(t, rf.time) : 0; // sandbox weather: no live radar
    const f = composeField(g, this.frame, rf, w, this.scratch, this.field);
    this.radarW = w;
    this.radarCover = w > 0 ? rf!.cover : null;
    this.fieldV++;
    // Under radar, shafts stand under its cells and towers on its convective
    // cores (~45+ dBZ: 25 mm/h and up); elsewhere the forecast's stand.
    this.cores.length = 0;
    if (w > 0) {
      fieldCells(g, FIELD_N, f, this.rainCells);
      for (const c of this.rainCells) {
        const strength = THREE.MathUtils.smoothstep(c.peakMm, 25, 60) * w * this.coverAt(g, c.lat, c.lon);
        if (strength >= 0.02) this.cores.push({ lon: c.lon, lat: c.lat, strength });
      }
    } else this.rainCells.length = 0;
    const px = tex.image.data as Uint8Array;
    let mx = 0;
    for (let k = 0; k < f.length; k++) {
      px[k] = Math.round(Math.min(1, k % 4 === 3 ? f[k] / 25.5 : f[k]) * 255);
      if (k % 4 < 2) mx = Math.max(mx, f[k]);
    }
    this.maxCover = mx;
    tex.needsUpdate = true;
  }

  /** How far the radar is trusted at a place in the grid's box (0 without radar). */
  private coverAt(g: WeatherGrid, lat: number, lon: number) {
    const cv = this.radarCover;
    if (!cv) return 0;
    const e = g.step * (g.n - 1), m = FIELD_N;
    const x = Math.round(THREE.MathUtils.clamp((lon - g.lon0) / e, 0, 1) * (m - 1));
    const y = Math.round(THREE.MathUtils.clamp((lat - g.lat0) / e, 0, 1) * (m - 1));
    return cv[y * m + x];
  }

  /** Weather where the camera looks (null without a grid): for the light, the sky dome and the rain. */
  local(t: number): (LocalWeather & { cloud: number }) | null {
    const g = this.grid, far = this.scene.farField;
    if (!this.enabled || !g || !this.frame || !far) return null;
    this.refresh(t);
    const [lon, lat] = far.lonLat(this.scene.camera.target[0], this.scene.camera.target[2]);
    const w = sampleField(g, FIELD_N, this.field, lat, lon);
    // Above the cloud base it doesn't rain on you.
    const below = 1 - THREE.MathUtils.smoothstep(this.scene.eyePos().y, BASE * this.scene.exag * 0.8, BASE * this.scene.exag);
    return { ...w, rainMm: w.rainMm * below, cloud: totalCover(w) };
  }

  update(rung = 0) {
    const s = this.scene, far = s.farField;
    const sh = s.shared as Record<string, THREE.IUniform>;
    const o = this.enabled && far && this.grid ? 1 - THREE.MathUtils.smoothstep(s.viewRange, DECK_FADE[0], DECK_FADE[1]) : 0;
    this.refresh(this.now());
    this.mat.uniforms.uOpacity.value = o;
    this.mat.uniforms.uAltY.value = BASE * s.exag;
    // The floating origin can move between forecast updates.
    const g = this.grid, cells = this.cells;
    let count = 0;
    if (o > 0 && far && g) {
      const { origin, scale } = far;
      const add = (lon: number, lat: number, strength: number) => {
        if (strength < 0.02) return;
        const cell = cells[count++] ??= { x: 0, z: 0, strength: 0 };
        cell.x = origin.z + (lon - origin.x) * scale.x;
        cell.z = origin.w - (lat - origin.y) * scale.y;
        cell.strength = strength;
      };
      // The forecast's storm cells give way where radar sees for itself.
      for (let i = 0; i < this.storms.length; i++) {
        const lon = g.lon0 + i % g.n * g.step, lat = g.lat0 + Math.floor(i / g.n) * g.step;
        add(lon, lat, this.storms[i] * o * (1 - this.radarW * this.coverAt(g, lat, lon)));
      }
      for (const c of this.cores) add(c.lon, c.lat, c.strength * o);
    }
    cells.length = count;
    // Keep flashes on visible towers. Prefer nearby, well-developed cores.
    if (count > MAX_TOWERS) {
      const eye = s.eyePos();
      const priority = (c: typeof cells[number]) =>
        c.strength / (1 + ((c.x - eye.x) ** 2 + (c.z - eye.z) ** 2) / 225e6);
      cells.sort((a, b) => priority(b) - priority(a));
      cells.length = MAX_TOWERS;
    }
    this.mesh.visible = o > 0 && (this.maxCover > 0.03 || count > 0);
    this.shafts.update(o > 0 && rung < 6, g, this.frame, this.fieldV, this.radarW > 0 ? this.rainCells : null);
    this.towers.update(cells, !!this.noise);
    this.lightning.update(performance.now(), cells, BASE * s.exag, s.sky.night, rung < 8);
    sh.uLightning.value.copy(this.lightning.pulse);
    // The sky dome draws high cloud only while the deck draws the low and mid.
    if (sh.uDeckOn) sh.uDeckOn.value = this.grid && this.enabled ? 1 : 0;
    if (!this.enabled || !far) return;
    const nowS = Date.now() / 1000;
    if (g) {
      const e = g.step * (g.n - 1);
      this.radar.want({ lon0: g.lon0, lat0: g.lat0, lon1: g.lon0 + e, lat1: g.lat0 + e }, nowS, this.now());
    }
    if (this.loading || nowS - this.checked < 2) return;
    this.checked = nowS;
    const [lon, lat] = far.lonLat(s.camera.target[0], s.camera.target[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const c = this.centre;
    if (!c || Math.max(Math.abs(c[0] - lat), Math.abs(c[1] - lon)) > MOVE_DEG || nowS - this.fetchedAt > MAX_AGE_S) void this.fetch(lat, lon);
  }

  dispose() {
    this.shafts.dispose();
    this.towers.dispose();
    this.scene.layers.remove(this.lightning.mesh);
    this.lightning.dispose();
    this.scene.shared.uLightning.value.set(0, 0, 0);
    this.scene.layers.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.depthCopies.forEach(target => target.dispose());
    this.noise?.dispose();
    this.tex?.dispose();
  }
}
