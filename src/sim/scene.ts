// Three.js renderer: sky, terrain, projected-grid water and the cut-away
// walls of the region block. The camera is an orbit around a target (see
// nav.ts); picking ray-marches the heightmap so it matches the shader.

import { Wakes } from './boats/wakes';
import { CLOSE_FADE_COUNT } from './closeup';
import * as THREE from 'three';
import {
  EARTH_FS, EARTH_VS, FOCUS_FS, FOCUS_VS, RAIN_FS, RAIN_VS, SEA_WALL_FS, SEA_WALL_VS, SKY_FS, SKY_VS, ELEV_GRAD_FS, SOFT_ELEV_FS, SOFT_ELEV_VS, TERRAIN_CLIP_DRY_FS, TERRAIN_CLIP_FS, TERRAIN_CLIP_HEIGHT_FS,
  BED_EDGE_M, TERRAIN_CLIP_HEIGHT_VS, TERRAIN_CLIP_UPLAND_FS, TERRAIN_CLIP_VS, TERRAIN_FS, TERRAIN_VS, WATER_FS, WATER_VS,
} from './shaders';
import { M1, MAX_LEVELS, clipHeight, half, levelShown, placeLevels, spacing, type ClipState } from './clipmap';
import { DETAIL_MAX, GroundMap } from './groundMap';
import { Post } from './post';
import { changedRect, joinRects, paddedRect, seabedRect, type Rect } from './textureEdits';
import { FloodCells, LakeCells } from './lakeCells';
import { NOISE_N, noiseLattice } from './noiseLattice';
import { Reflection } from './reflection';
import { FarShadow, SunShadow, depthMaterial } from './shadows';
import { MAP_INLAND, MAP_OCEAN } from './flood';
import { loads } from './loadQueue';
import type { LightMap } from './lighting';
import { shiftGrid } from './shift';
import { stats } from './stats';
import { advanceWaterTravel, CLEAR, skyState, type SkyState } from './sky';
import type { Focus } from './focus';
import { FarField } from './farField';
import { WARP_SPEED } from './flightModel';
import { HeightEase } from './heightEase';
import { gridMeshHeight } from './meshHeight';
import { gpuOnly, gpuOnlyTex } from './gpuOnly';
import { CameraRig } from './camera';
import { QuadTerrain } from './terrain/quadTerrain';

/** cos 0.05°: the shadows' sun moves on in steps this big (renderShadows). */
const SUN_HOLD = Math.cos((0.05 * Math.PI) / 180);

export type Quality = { dpr: number; waterGrid: number; terrainStep: number };

/** roll: the view tipped about where it looks (rad, + anticlockwise); left out, level. */
export type OrbitCamera = { target: [number, number, number]; yaw: number; pitch: number; distance: number; roll?: number };
export type Pick = { x: number; z: number; u: number; v: number; cell: number };

/** A grid of UVs in [0,1]², indexed as triangles. Uses a custom `aUV` attribute, no positions. */
/** Cells [i0, i1) × [j0, j1) of a cols × cols vertex grid, with the grid's own aUV (0..1). */
function gridBlock(cols: number, i0: number, i1: number, j0: number, j1: number): THREE.BufferGeometry {
  const w = i1 - i0 + 1, h = j1 - j0 + 1;
  const uv = new Float32Array(w * h * 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { uv[(y * w + x) * 2] = (i0 + x) / (cols - 1); uv[(y * w + x) * 2 + 1] = (j0 + y) / (cols - 1); }
  const idx = new Uint32Array((w - 1) * (h - 1) * 6);
  let k = 0;
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const a = y * w + x, b = a + 1, c = a + w, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

/** Where the water's screen-projected grid starts, as NDC below the centre
 *  (the top and sides have 12% to spare). It's laid out on the flat sea, so
 *  crests that reach well up toward a low eye lift its near edge into view:
 *  start it at the flat point under what the screen's bottom edge sees at
 *  crest height. pitch: down from the horizon (rad); height, crest: scene units. */
export function gridBottom(pitch: number, tanHalf: number, height: number, crest: number) {
  const edge = pitch + Math.atan(tanHalf); // the bottom edge's angle below the horizon
  if (crest <= 0 || height <= 0 || edge <= 0 || edge >= Math.PI / 2) return 1.12;
  const flat = Math.atan((Math.tan(edge) * height) / Math.max(height - crest, 0.3 * height));
  return THREE.MathUtils.clamp((1.05 * Math.tan(flat - pitch)) / tanHalf, 1.12, 3);
}

function gridGeometry(cols: number, rows: number): THREE.BufferGeometry {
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
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return geom;
}

/** Four vertical strips around the region boundary (top and bottom vertex per sample). */
function wallGeometry(samplesX: number, samplesZ: number): THREE.BufferGeometry {
  const uv: number[] = [];
  const bottom: number[] = [];
  const normal: number[] = [];
  const idx: number[] = [];
  const edge = (n: number, at: (t: number) => [number, number], nrm: [number, number, number]) => {
    const base = bottom.length;
    for (let i = 0; i <= n; i++) {
      const [u, v] = at(i / n);
      for (const b of [0, 1]) {
        uv.push(u, v);
        bottom.push(b);
        normal.push(...nrm);
      }
      if (i < n) {
        const a = base + i * 2;
        idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  };
  edge(samplesX, (t) => [t, 0], [0, 0, -1]);
  edge(samplesX, (t) => [t, 1], [0, 0, 1]);
  edge(samplesZ, (t) => [0, t], [-1, 0, 0]);
  edge(samplesZ, (t) => [1, t], [1, 0, 0]);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('aUV', new THREE.Float32BufferAttribute(uv, 2));
  geom.setAttribute('aBottom', new THREE.Float32BufferAttribute(bottom, 1));
  geom.setAttribute('aNormal', new THREE.Float32BufferAttribute(normal, 3));
  geom.setIndex(idx);
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return geom;
}

const FADE_S = 1.0; // cross-fade between refraction bakes
/** Rows/columns of the water grid when the sea is flat (no waves). */
const FLAT_WATER = 48;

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
  /** Metres from NAVD88 up to the tide datum heights are drawn in (the
   *  window's own heights already include it; the quadtree adds it). */
  datum = 0;
  /** Sea level what-if (m): the horizon rings flood ground up to it (the window floods via the mask). */
  rise = 0;
  showSwash = true;
  useImagery = false;
  hasImagery = false;
  waveExag = 3;
  hazeStrength = 1;
  chop = 0.1;
  /** Swell slots as drawn: H0 (m, real, at the region edge), period, travel direction; null = off. */
  swells: Array<{ h: number; period: number; dir: [number, number] } | null> = [null, null, null];
  /** Integrated omega * t mod 2pi per component (two per slot). */
  phases = new Float32Array(6);
  sun: [number, number, number] = [-0.8, 0.36, 0.42];
  /** Celestial north in world space (orients the moon's face). */
  moonNorth: [number, number, number] = [0, 0.6, -0.8];
  /** Moon angular radius: ~3.5x true by default, like the other exaggerations. */
  moonSize = 0.0158;
  sky: SkyState = skyState({ alt: 20, az: 250 }, { alt: -20, az: 0 }, 0, CLEAR);
  camera: OrbitCamera;

  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private view = new THREE.PerspectiveCamera(45, 1, 1, 80000);
  /** The camera the scene renders with (for layers that stream by view). */
  get viewCamera() { return this.view; }
  private terrainMat: THREE.RawShaderMaterial;
  private waterMat: THREE.RawShaderMaterial;
  private skyMat: THREE.RawShaderMaterial;
  private earthMat: THREE.RawShaderMaterial;
  private seaWallMat: THREE.RawShaderMaterial;
  private rainMat: THREE.RawShaderMaterial;
  private rainScene = new THREE.Scene();
  private rainCam = new THREE.Camera();
  private uniforms: Record<string, THREE.IUniform>;
  private elevTex: THREE.DataTexture;
  /** Edits since the last slope and smoothed seabed passes. */
  private elevDirty: Rect | null = null;
  private grad: { rt: THREE.WebGLRenderTarget; scene: THREE.Scene; ver: number } | null = null;
  /** Elevation low-passed for the waves (SOFT_ELEV_FS); null where float targets don't render (waves use uElev). */
  private soft: { clampLevel: THREE.IUniform<number>; tapStep: THREE.IUniform<number>; rt: THREE.WebGLRenderTarget; scene: THREE.Scene; cam: THREE.Camera; ver: number; level: number; frame: number } | null = null;
  private maskTex: THREE.DataTexture;
  private lightTex: THREE.DataTexture;
  /** The water map's codes per grid cell (flood.ts MAP_*), for lakes and rivers (setLand). */
  private landTex: THREE.DataTexture;
  private post: Post | null = null;
  private reflection: Reflection | null = null;
  private static blank: THREE.DataTexture | null = null;
  /** A 1×1 placeholder for samplers with nothing to read. */
  private static blankTex() {
    if (!Scene.blank) { Scene.blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); Scene.blank.needsUpdate = true; }
    return Scene.blank;
  }
  private farShadow: FarShadow | null = null;
  private shadow: SunShadow | null = null;
  /** Sun shadow map size (texels a side); 0 turns detail shadows off (quality ladder). */
  shadowSize = 2048;
  private shadowCentre = new THREE.Vector3();
  private shadowDir = new THREE.Vector3();
  private shadowEye = new THREE.Vector3();
  private shadowC = new THREE.Vector3();
  private shadowSun = new THREE.Vector3();
  /** Reflection target size as a fraction of the screen's; 0 turns reflections off (quality ladder). */
  reflScale = 0.5;
  /** Redraw the shadow map / reflection every n-th frame (quality ladder). */
  shadowEvery = 1;
  reflEvery = 1;
  private shadowFrame = 0;
  private reflFrame = 0;
  /** The view didn't move since last frame. */
  private camStill = false;
  // Keep Three's double precision. Rounding kilometre-scale translations
  // to Float32 could mark an unmoving camera as moving on every frame.
  private lastView = new THREE.Matrix4();
  /** The water level the reflection was last drawn for (null: none on screen). */
  private reflLast: number | null = null;
  private landArr: Uint8Array | null = null;
  private lakes: LakeCells | null = null;
  private shore: FloodCells;
  /** Per LOD level: full water, coast only, or neither. */
  private clipMats: { lake: THREE.RawShaderMaterial; dry: THREE.RawShaderMaterial; upland: THREE.RawShaderMaterial }[] = [];
  private reflEye = new THREE.Vector3();
  private reflIvp = new THREE.Matrix4();
  private imageTex: THREE.Texture;
  private waveTex: THREE.DataTexture[] = [];
  private prevTex: THREE.DataTexture[] = [];
  private fade = 1;
  private lastRender = 0;
  private gridRows: number;
  private minElev: number;
  private invViewProj = new THREE.Matrix4();
  private disposables: Array<{ dispose(): void }> = [];
  private meshes: Record<string, THREE.Mesh> = {};
  quality: Quality;
  private fog = new THREE.Color(0.36, 0.44, 0.51);
  private focusMat!: THREE.RawShaderMaterial;
  private focusPts: THREE.Points | null = null;
  private labelBox: HTMLDivElement | null = null;
  private labels: Array<{ el: HTMLDivElement; pos: THREE.Vector3; u: number; v: number }> = [];
  private tmpV = new THREE.Vector3();
  private sizeV = new THREE.Vector2();
  /** Surf-peak dots and labels along the shore: off by default (tap the shore for the numbers). */
  showFocus = false;
  private far: FarField | null = null;
  get farField() {
    return this.far;
  }
  /** Quadtree terrain (preview, see terrain/quadTerrain.ts): when on, it
   *  draws all the ground in place of the window, clipmap, rings and close-up
   *  imagery; the window's water (the coast simulation) still draws. */
  private quad: QuadTerrain | null = null;
  private quadOn = false;
  get quadTerrain() { return this.quadOn ? this.quad : null; }
  /** Wait for the first drawable terrain or the provider timeout. */
  get firstViewReady() { return this.quadTerrain?.firstViewReady ?? this.far?.firstViewReady ?? true; }
  /** Whether the quadtree preview is on: ?terrain=quad (development and
   *  benches) or the streamed runtime. Not a user choice: the window terrain
   *  ships until the quadtree matches it (docs/quadtree-terrain.md). */
  static quadWanted() {
    if (typeof window === 'undefined') return false;
    const q = new URLSearchParams(window.location.search);
    return q.get('runtime') === 'stream' || q.get('terrain') === 'quad';
  }
  readonly streaming = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('runtime') === 'stream';
  setQuadTerrain(on: boolean) {
    if (!this.far) return;
    if (on && !this.quad) {
      const small = Math.min(window.innerWidth, window.innerHeight) < 700;
      this.quad = new QuadTerrain(this.uniforms, this.far, { small,
        stream: this.streaming ? { renderer: this.renderer, target: () => this.camera.target } : undefined });
      this.scene.add(this.quad.group);
    }
    if (!on) this.ensureWindow();
    this.quadOn = on && !!this.quad;
    this.quad?.setVisible(this.quadOn);
    this.far.group.visible = !this.quadOn;
  }
  /** Called after each frame's camera update (labels follow the camera). */
  onRender: (() => void) | null = null;
  private projV = new THREE.Vector3();
  /** Local position → CSS pixels; null if behind the camera. Applies the
   *  same curvature drop as the horizon rings. */
  project(x: number, y: number, z: number): [number, number] | null {
    const e = this.uniforms.uEye.value as THREE.Vector3;
    const d2 = (x - e.x) ** 2 + (z - e.z) ** 2;
    const v = this.projV.set(x, y - d2 / (2 * 6371000), z).project(this.view);
    if (v.z > 1 || v.z < -1) return null;
    return [((v.x + 1) / 2) * this.cssW, ((1 - v.y) / 2) * this.cssH];
  }
  /** Ground (or sea floor) height in metres at a local point: the detailed
   *  window where its tile is in, else the horizon rings. */
  groundAt(x: number, z: number): number | null {
    return this.groundWithSource(x, z)?.h ?? null;
  }
  /** Ground as drawn (the meshes' own triangles) and what draws it there:
   *  'w' for the detailed window, else the ring's zoom. */
  groundWithSource(x: number, z: number): { h: number; src: string } | null {
    if (this.quadOn && this.quad && this.far) {
      const [lon, lat] = this.far.lonLat(x, z);
      const g = this.quad.ground(lon, lat);
      return g && { h: g.h, src: 'q' + g.z };
    }
    const u = x / this.extent[0], v = z / this.extent[1];
    if (u >= 0 && v >= 0 && u <= 1 && v <= 1) {
      const i = Math.min(2, Math.floor(v * 3)) * 3 + Math.min(2, Math.floor(u * 3));
      const f = this.far ? (this.uniforms.uTileFade.value as number[])[i] : 1;
      if (f > 0) {
        // The terrain mesh: one vertex per terrainStep texels, each at its nearest texel.
        const step = this.quality.terrainStep, w = this.width, h = this.height;
        const vert = (ci: number, cj: number) =>
          this.elev[Math.round((cj / (rows - 1)) * (h - 1)) * w + Math.round((ci / (cols - 1)) * (w - 1))];
        const cols = Math.ceil(w / step), rows = Math.ceil(h / step);
        let gh = this.clip
          ? clipHeight(this.clip, u * (w - 1), v * (h - 1), this.elevTexel)
          : gridMeshHeight(u, v, cols, rows, vert);
        // Still growing out of the ring under it (see TERRAIN_VS).
        const edge = this.rise < 0 && gh < 1.5 && this.far
          ? THREE.MathUtils.smoothstep(Math.min(x, z, this.extent[0] - x, this.extent[1] - z), 0, BED_EDGE_M) : 1;
        if ((f < 1 || edge < 1) && this.far) {
          const [lon, lat] = this.far.lonLat(x, z);
          const under = this.far.ground(lon, lat);
          if (under) { const k = edge * f * f * (3 - 2 * f); this.lastMorph = [f, gh, under.h, under.z]; gh = under.h + (gh - under.h) * k; }
        }
        return { h: gh, src: f < 1 ? 'm' : 'w' };
      }
    }
    if (!this.far) return null;
    const [lon, lat] = this.far.lonLat(x, z);
    const g = this.far.ground(lon, lat);
    return g && { h: g.h, src: String(g.z) };
  }
  /** Extra layers (clouds, buildings): drawn with the scene. */
  readonly wakes = new Wakes();
  readonly layers = new THREE.Group();
  /** The uniforms every shader shares (sun, sky, haze, eye, exaggeration). */
  get shared() {
    return this.uniforms;
  }
  /** Metres per CSS pixel at the camera target. */
  metresPerPixel() {
    return (this.camera.distance * 2 * Math.tan((this.view.fov * Math.PI) / 360)) / Math.max(1, this.cssH);
  }
  /** Whether the detailed window draws its own (loaded) ground at a local point. */
  windowHas(x: number, z: number) {
    const u = x / this.extent[0], v = z / this.extent[1];
    if (u < 0 || v < 0 || u > 1 || v > 1) return false;
    return this.tileTarget[Math.min(2, Math.floor(v * 3)) * 3 + Math.min(2, Math.floor(u * 3))] >= 1;
  }
  /** Camera position (local metres). */
  eyePos() {
    return this.uniforms.uEye.value as THREE.Vector3;
  }
  /** Flying: the camera target is the aircraft, not the ground. */
  flying = false;
  /** Driving or boating (groundRide.ts; flying is set too): the land is drawn at true scale. */
  grounded = false;
  /** Flying: how far the view is turned from straight behind (a drag), springing back once let go. */
  readonly flyLook = { yaw: 0, pitch: 0, held: false };
  /** Set while following live traffic: the orbit target's height (drawn units), instead of the ground's. */
  followY: number | null = null;
  /** How far the view reaches: the camera distance, or the eye's height
   *  above the ground when that's more (a chase camera high up). */
  get viewRange() {
    const e = this.eye();
    const g = this.groundAt(e[0], e[2]);
    return Math.max(this.camera.distance, e[1] - Math.max(g ?? 0, this.level) * this.exag);
  }
  /** Explore mode: the camera roams freely and can zoom out to the continent. */
  explore = false;
  /** Whether the detailed window is drawn this frame (explore mode: off when
   *  far away or looking somewhere else; the horizon rings carry the view). */
  nearOn = true;
  get maxDistance() {
    return this.explore ? 2_500_000 : 40000;
  }
  /** Explore mode: stream the detailed window only below this distance, and
   *  draw it only below NEAR_MAX (between the two it stays where it is). */
  static readonly STREAM_MAX = 25000;
  static readonly NEAR_MAX = 45000;
  /** Waves (displacement, breakers, bakes) only below this height of the eye
   *  above the ground or sea; they fade out over the last 1.5 km. */
  static readonly WAVES_MAX = 4000;
  /** Explore: waves are for when you're near the water. Full below
   *  WAVES_NEAR (m above ground or sea), gone by WAVES_FAR; flying higher,
   *  the sea is a calm, cheap surface (a coarse grid, no bakes). */
  static readonly WAVES_NEAR = 400;
  static readonly WAVES_FAR = 1000;
  /** Seconds a window tile takes to blend in (and the window as a whole). */
  static readonly TILE_FADE_S = 1.5;
  /** A window tile this far from the eye (m, 3D) fades over TILE_FADE_FAR_S. */
  static readonly TILE_FADE_FAR_S = 5;
  static readonly TILE_NEAR_M = 1500;
  static readonly TILE_FAR_M = 6000;
  /** Coming this much closer to a fading tile finishes it. */
  static readonly TILE_APPROACH_M = 1500;
  /** Explore: the window's water turns into the rings' flat sea over its outer this-many metres. */
  static readonly WATER_EDGE_M = 1500;
  /** The ground maps redraw when a blend moves by 1/MAP_STEPS (not every frame of it):
   *  what stands on them lags the blend by at most that much. */
  static readonly MAP_STEPS = 20;
  /** 0..1: how much of the waves to draw at the current height. */
  waveFade = 1;
  /** Set by the quality governor: distance (m) trees start thinning at; and
   *  whether close-up imagery may load. */
  get thinD() { return this.uniforms.uThinD.value as number; }
  set thinD(v: number) { this.thinTarget = v; }
  private thinTarget = 900;
  /** Moves thinD towards the governor's value over a couple of seconds: a
   *  level change doesn't make a band of trees pop in or out at once. */
  easeThin(dt: number) {
    const u = this.uniforms.uThinD, step = 200 * dt;
    u.value += Math.max(-step, Math.min(step, this.thinTarget - (u.value as number)));
  }
  closeupAllowed = true;
  /** The water's projected grid at the quality's density, and a coarse one for a flat sea. */
  private waterGeom!: THREE.BufferGeometry;
  private flatWater = gpuOnly(gridGeometry(FLAT_WATER, FLAT_WATER));
  /** Explore mode: every window tile is loaded (no bakes until then). */
  get tilesComplete() {
    return this.tileTarget.every((v) => v >= 1);
  }
  private tileTarget = new Array(9).fill(1);
  /** Per window tile: 0..1 dissolve/morph progress (the uniform is this × winFade). */
  private tileProg = new Array(9).fill(1);
  /** Window tiles about to leave: they sink back into the ring first (see readyToShift). */
  private tileLeaving = new Array<boolean>(9).fill(false);
  /** Eye's distance to each window tile last frame (for the approach term). */
  private tileD = new Array(9).fill(Infinity);
  /** Distance (m) from the eye to the nearest point of window tile i (row-major from the north-west). */
  private tileDist(i: number, eye: [number, number, number]) {
    const w = this.extent[0] / 3, h = this.extent[1] / 3, tx = (i % 3) * w, tz = Math.floor(i / 3) * h;
    const dx = Math.max(tx - eye[0], 0, eye[0] - tx - w), dz = Math.max(tz - eye[2], 0, eye[2] - tz - h);
    const dy = Math.max(0, eye[1] - Math.max(this.level, 0) * this.exag);
    return Math.hypot(dx, dz, dy);
  }
  /** Explore mode: the whole window blends in (and out) as the camera comes near (goes far). */
  private winFade = 1;
  /** Ground as drawn, for buildings and trees (explore mode). */
  groundMap: GroundMap | null = null;
  /** Debug (bench): the last window-morph sample: fade, window height, ring height, ring zoom. */
  lastMorph: [number, number, number, number] | null = null;
  private ringMap: GroundMap | null = null;
  /** Explore mode: the window terrain's LOD levels (see clipmap.ts), and the same for the ground map. */
  private clip: ClipState | null = null;
  /** Per level: its blocks (drawn when they can be seen and a finer level doesn't cover them). */
  private clipBlocks: Array<Array<{ mesh: THREE.Mesh; i0: number; i1: number; j0: number; j1: number }>> = [];
  private heightWindow: THREE.Group | null = null;
  /** Window heights replaced on screen ease over (a survey landing on a drawn tile). */
  private ease: HeightEase;
  /** The heights the GPU has. The world writes arrivals into elev up to a
   *  flush (350 ms) before they're uploaded: ground queries go by what's drawn. */
  private drawnElev: Float32Array;
  /** The array just slid with a window shift: its cells moved, they didn't change. */
  private elevSlid = false;
  private readonly elevTexel = (x: number, y: number) => {
    const cx = Math.min(this.width - 1, Math.max(0, Math.round(x))), cy = Math.min(this.height - 1, Math.max(0, Math.round(y)));
    return this.drawnElev[cy * this.width + cx] + this.ease.at(cx, cy);
  };
  /** Explore mode: may the window move on by (di, dj) tiles now? The tiles it
   *  leaves behind fade into the ring under them first, so nothing steps when
   *  they go. Ask until it's true; a move no longer wanted (0, 0) brings them
   *  back. More than a tile at once means the camera is off the middle by a
   *  whole tile or jumped: that doesn't wait. */
  readyToShift(di: number, dj: number) {
    const wait = Math.abs(di) <= 1 && Math.abs(dj) <= 1 && this.nearOn && !this.quadOn && this.canGrow;
    this.tileLeaving = this.tileLeaving.map((_, i) => {
      const c = (i % 3) - di, r = Math.floor(i / 3) + dj; // its slot after the move
      return wait && (c < 0 || c > 2 || r < 0 || r > 2);
    });
    return this.tileLeaving.every((l, i) => !l || this.tileProg[i] <= 0);
  }
  /** What window tiles grow out of (and sink into) is drawn: rings + map. */
  private get canGrow() {
    return this.quadOn || !this.far || (this.far.underReady && (this.uniforms.uROn.value as number) > 0);
  }

  /** Explore mode: which window tiles are loaded (see World.tileReady). With
   *  snap, jump straight there (after a shift: the tiles moved, not loaded). */
  setTileReady(ready: number[], snap = false, shift?: [number, number]) {
    if (!snap) ready.forEach((v, i) => { if (v >= 1 && this.tileTarget[i] < 1 && this.nearOn) stats.note('window-tile'); });
    this.tileTarget = ready.slice();
    if (snap) {
      this.tileLeaving.fill(false);
      // After a window shift by (di, dj) tiles, a tile still fading keeps its progress
      // in its new slot (else it would jump to done: a ground step under you).
      // One that comes into the window already loaded (prefetched) was the ring's
      // ground until now: it grows out of it like any other arrival. After a jump
      // to somewhere else nothing here was on screen: show what's loaded at once.
      const [di, dj] = shift ?? [9, 9];
      const slid = Math.abs(di) < 3 && Math.abs(dj) < 3;
      if (shift) {
        this.ease.shift(di, dj);
        this.elevSlid = true;
        this.ringMap?.invalidate(); // drawn for the old window: tiles mid-morph read it this frame
      }
      const prog = this.tileProg.slice(), dist = this.tileD.slice();
      for (let i = 0; i < 9; i++) {
        const oc = (i % 3) + di, or = Math.floor(i / 3) - dj;
        const inside = oc >= 0 && oc < 3 && or >= 0 && or < 3;
        this.tileProg[i] = inside ? Math.min(ready[i], prog[or * 3 + oc]) : slid ? 0 : ready[i];
        this.tileD[i] = inside ? dist[or * 3 + oc] : Infinity;
      }
    }
  }

  constructor(canvas: HTMLCanvasElement, opts: {
    elev: Float32Array; width: number; height: number; extent: [number, number];
    waveGrid: [number, number]; waterGrid: number; terrainStep: number;
  }) {
    const { elev, width, height, extent } = opts;
    this.canvas = canvas;
    this.elev = this.drawnElev = elev;
    this.width = width;
    this.height = height;
    this.ease = new HeightEase(width, height);
    this.extent = extent;
    this.gridRows = opts.waterGrid;
    let mn = Infinity, mxe = -Infinity;
    for (let i = 0; i < elev.length; i++) { mn = Math.min(mn, elev[i]); mxe = Math.max(mxe, elev[i]); }
    this.minElev = mn;
    this.maxElev = mxe;
    this.camera = { target: [extent[0] / 2, 0, extent[1] / 2], yaw: 0, pitch: 0.55, distance: 4000 };
    stats.busy.window = () => (this.nearOn && !this.quadOn ? this.tileTarget.filter((v) => v < 1).length : 0);
    stats.busy.rings = () => (this.quadOn ? 0 : this.far?.busy(this.viewRange) ?? 0);
    stats.busy.quad = () => (this.quadOn && this.quad ? this.quad.pending : 0);

    // Antialiasing comes from the HDR target's multisampling (post.ts) where
    // there is one; the canvas's own would be drawn once, by a full-screen quad.
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: true, stencil: false });
    const hdrOk = !!gl && (!!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float'));
    this.renderer = new THREE.WebGLRenderer({ canvas, context: gl ?? undefined, antialias: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    if (hdrOk) {
      this.post = new Post(this.renderer, this.aaSamples);
      this.reflection = new Reflection();
    }
    this.renderer.setClearColor(this.fog, 1);

    this.elevTex = new THREE.DataTexture(elev, width, height, THREE.RedFormat, THREE.FloatType);
    const linear = this.renderer.extensions.has('OES_texture_float_linear');
    const elevFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
    this.elevTex.minFilter = this.elevTex.magFilter = elevFilter;
    this.elevTex.unpackAlignment = 1;
    this.elevTex.needsUpdate = true;

    const mask = new Uint8Array(width * height * 2);
    this.shore = new FloodCells(mask, width, height);
    this.maskTex = new THREE.DataTexture(mask, width, height, THREE.RGFormat, THREE.UnsignedByteType);
    this.maskTex.minFilter = this.maskTex.magFilter = THREE.LinearFilter;
    this.maskTex.unpackAlignment = 1;
    this.maskTex.needsUpdate = true;

    this.lightTex = new THREE.DataTexture(new Uint8Array([255, 255]), 1, 1, THREE.RGFormat, THREE.UnsignedByteType);
    this.lightTex.minFilter = this.lightTex.magFilter = THREE.LinearFilter;
    this.lightTex.unpackAlignment = 1;
    this.lightTex.needsUpdate = true;

    this.landTex = new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat, THREE.UnsignedByteType);
    this.landTex.minFilter = this.landTex.magFilter = THREE.NearestFilter;
    this.landTex.unpackAlignment = 1;
    this.landTex.needsUpdate = true;

    this.imageTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
    this.imageTex.needsUpdate = true;

    const [ww, wh] = opts.waveGrid;
    const makeWaveTex = () => {
      const tex = new THREE.DataTexture(new Float32Array(ww * wh * 4), ww, wh, THREE.RGBAFormat, THREE.FloatType);
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.needsUpdate = true;
      // Each new field is handed over whole (setWaveFields): no copy kept here.
      return gpuOnlyTex(tex);
    };
    for (let i = 0; i < 3; i++) {
      this.waveTex.push(makeWaveTex());
      this.prevTex.push(makeWaveTex());
    }

    const noiseTex = new THREE.DataTexture(noiseLattice(), NOISE_N, NOISE_N, THREE.RGBAFormat, THREE.UnsignedByteType);
    noiseTex.minFilter = noiseTex.magFilter = THREE.NearestFilter;
    noiseTex.needsUpdate = true;
    this.disposables.push(noiseTex);

    // One set of uniform objects shared by every material: one update feeds all.
    this.uniforms = {
      ...this.wakes.uniforms,
      uFloatLinear: { value: linear },
      uElev: { value: this.elevTex },
      ...this.ease.uniforms,
      uElevSoft: { value: this.elevTex },
      uElevGrad: { value: this.elevTex },
      uGradOn: { value: 0 },
      uNoise: { value: noiseTex },
      uThinD: { value: 900 },
      uMask: { value: this.maskTex },
      uLight: { value: this.lightTex },
      uImagery: { value: this.imageTex },
      uSize: { value: new THREE.Vector2(width, height) },
      uExtent: { value: new THREE.Vector2(extent[0], extent[1]) },
      uExag: { value: this.exag },
      uLevel: { value: 0 },
      uRise: { value: 0 },
      uBedDatum: { value: 0 },
      uTime: { value: 0 },
      uEye: { value: new THREE.Vector3() },
      uSun: { value: new THREE.Vector3() },
      uFogColor: { value: new THREE.Vector3(this.fog.r, this.fog.g, this.fog.b) },
      uInvViewProj: { value: this.invViewProj },
      uUseImagery: { value: false },
      uShowSwash: { value: true },
      uRunup: { value: 0 },
      uMhhw: { value: this.mhhw },
      uWave0: { value: this.waveTex[0] },
      uWave1: { value: this.waveTex[1] },
      uWave2: { value: this.waveTex[2] },
      uWaveP0: { value: this.prevTex[0] },
      uWaveP1: { value: this.prevTex[1] },
      uWaveP2: { value: this.prevTex[2] },
      uWaveOff: { value: [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()] },
      uWavePOff: { value: [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()] },
      uFade: { value: 1 },
      uWaveSize: { value: new THREE.Vector2(ww, wh) },
      uSwell: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
      uSwellDir: { value: [new THREE.Vector2(1, 0), new THREE.Vector2(1, 0), new THREE.Vector2(1, 0)] },
      uPhase: { value: this.phases },
      uWaveExag: { value: this.waveExag },
      uChop: { value: 0.1 },
      uGridAngle: { value: 0.01 },
      uGridAspect: { value: 1 },
      uGridBottom: { value: 1.12 },
      uPixelAngle: { value: 0.001 },
      uRelief: { value: 0 },
      uBase: { value: 0 },
      uSunColor: { value: new THREE.Vector3(1, 1, 1) },
      uSunDisc: { value: new THREE.Vector3(0, 1, 0) },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      uMoonLit: { value: 0 },
      uMoonNorth: { value: new THREE.Vector3(0, 0.6, -0.8) },
      uMoonSize: { value: 0.0158 },
      uMoonTex: { value: null },
      uMoonTexOn: { value: 0 },
      uZenith: { value: new THREE.Vector3() },
      uHorizon: { value: new THREE.Vector3() },
      uLightning: { value: new THREE.Vector3() },
      uAmbient: { value: new THREE.Vector3(0.5, 0.55, 0.6) },
      uGlow: { value: new THREE.Vector3() },
      uKeyGlint: { value: 1 },
      uRefl: { value: Scene.blankTex() },
      uReflMat: { value: new THREE.Matrix4() },
      uReflOn: { value: 0 },
      uReflBias: { value: 0 },
      uReflLevel: { value: 0 },
      uReflPass: { value: 0 },
      // Sun shadows from the detail layer (shadows.ts).
      uShadowFar: { value: null },
      uShadowFarMat: { value: new THREE.Matrix4() },
      uShadowFarOff: { value: 0 },
      uShadowMap: { value: null },
      uShadowMat: { value: new THREE.Matrix4() },
      uShadowOn: { value: 0 },
      uShadowTexel: { value: 1 / 2048 },
      uShadowOff: { value: 1 },
      uLand: { value: this.landTex },
      uHasLand: { value: 0 },
      uSeaHide: { value: 0 },
      uNight: { value: 0 },
      /** share of windows lit at night (sky.ts litShare) */
      uLit: { value: 0.2 },
      uCloud: { value: 0 },
      uCloudHi: { value: 0 },
      uDeckOn: { value: 0 },
      uRain: { value: 0 },
      uWind: { value: new THREE.Vector2() },
      uWaterTravel: { value: new THREE.Vector3() },
      uGust: { value: 1.35 },
      uHaze: { value: new THREE.Vector4(1, 0, 0, 0.75) },
      uFogNear: { value: 5000 },
      uFogFar: { value: 32000 },
      uEdgeFade: { value: 0 },
      uWaterEdge: { value: 0 },
      uOceanOffset: { value: new THREE.Vector2() },
      uAerial: { value: 0 },
      uTileFade: { value: new Array(9).fill(1) },
      // Ground maps (explore mode, see groundMap.ts): the one being drawn,
      // and the rings-only one the window's tiles grow out of.
      uGDraw: { value: new THREE.Vector3(0, 0, 1) },
      // Close-up imagery levels (closeup.ts); off until a CloseUp drives them.
      uNearTrees: { value: new THREE.Vector2() }, // where simple trees give way to detailed ones (nearTrees.ts)
      uNearGround: { value: 0 }, // street-level ground (nearGround.ts), while driving
      uClose0: { value: null },
      uClose1: { value: null },
      uCloseFade: { value: new Float32Array(CLOSE_FADE_COUNT) },
      uCloseMap0: { value: new THREE.Vector4(0, 0, 1, 1) },
      uCloseMap1: { value: new THREE.Vector4(0, 0, 1, 1) },
      uCloseSlot0: { value: new THREE.Vector4(0, 0, 0, 1) },
      uCloseSlot1: { value: new THREE.Vector4(0, 0, 0, 1) },
      uCloseW: { value: new THREE.Vector2(0, 0) },
      uLodN: { value: 256 },
      uLodS0: { value: 1 },
      uLodEye: { value: new THREE.Vector3() },
      uLodC: { value: Array.from({ length: MAX_LEVELS }, () => new THREE.Vector2()) },
      uRingMap: { value: null },
      uRMap: { value: new THREE.Vector3(0, 0, 1) },
      uROn: { value: 0 },
      uRSize: { value: 2 },
      uWindScreen: { value: new THREE.Vector2() },
      uResolution: { value: new THREE.Vector2(1, 1) },
    };
    const mat = (vs: string, fs: string, extra: Partial<THREE.ShaderMaterialParameters> = {}) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, uniforms: this.uniforms, ...extra });
    if (this.renderer.extensions.has('EXT_color_buffer_float')) {
      const rt = new THREE.WebGLRenderTarget(width, height, {
        type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: false,
        minFilter: elevFilter, magFilter: elevFilter, generateMipmaps: false,
      });
      const clampLevel = { value: 0 }, tapStep = { value: 1 };
      const quad = new THREE.Mesh(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)),
        mat(SOFT_ELEV_VS, SOFT_ELEV_FS, { uniforms: { ...this.uniforms, uLevel: clampLevel, uTapStep: tapStep }, depthTest: false, depthWrite: false }),
      );
      quad.frustumCulled = false;
      const scene = new THREE.Scene();
      scene.add(quad);
      this.soft = { clampLevel, tapStep, rt, scene, cam: new THREE.Camera(), ver: -1, level: NaN, frame: 0 };
      this.uniforms.uElevSoft.value = rt.texture;
      this.disposables.push(rt, quad.geometry, quad.material as THREE.Material);

      // RG16F is linearly filterable in WebGL 2 even when R32F elevations
      // require manual bilinear interpolation. Keep the one-read normals.
      const grad = new THREE.WebGLRenderTarget(width, height, {
        type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      });
      const gQuad = new THREE.Mesh(quad.geometry, mat(SOFT_ELEV_VS, ELEV_GRAD_FS, { depthTest: false, depthWrite: false }));
      gQuad.frustumCulled = false;
      const gScene = new THREE.Scene();
      gScene.add(gQuad);
      this.grad = { rt: grad, scene: gScene, ver: -1 };
      this.disposables.push(grad, gQuad.material as THREE.Material);
    }
    // Screen-space quads: their triangles wind clockwise in NDC, so draw both sides.
    this.skyMat = mat(SKY_VS, SKY_FS, { depthWrite: false, depthTest: true, side: THREE.DoubleSide });
    this.terrainMat = mat(TERRAIN_VS, TERRAIN_FS);
    this.earthMat = mat(EARTH_VS, EARTH_FS, { side: THREE.DoubleSide });
    this.waterMat = mat(WATER_VS, WATER_FS, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.seaWallMat = mat(SEA_WALL_VS, SEA_WALL_FS, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.rainMat = mat(RAIN_VS, RAIN_FS, { transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this.focusMat = mat(FOCUS_VS, FOCUS_FS, { transparent: true, depthWrite: false });
    // The moon's near side (NASA LRO / LROC WAC mosaic); the sky draws a
    // procedural face until it loads.
    new THREE.TextureLoader().load('/sky/moon.jpg', (tex) => {
      tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.needsUpdate = true;
      this.uniforms.uMoonTex.value = tex;
      this.uniforms.uMoonTexOn.value = 1;
      this.disposables.push(tex);
    });
    this.disposables.push(this.focusMat);
    if (canvas.parentElement) {
      this.labelBox = document.createElement('div');
      this.labelBox.className = 'peak-labels';
      canvas.parentElement.appendChild(this.labelBox);
    }

    const step = Math.max(1, opts.terrainStep);
    const terrainGeom = this.streaming ? gridGeometry(2,2) : gridGeometry(Math.ceil(width / step), Math.ceil(height / step));
    const waterGeom = gpuOnly(gridGeometry(opts.waterGrid, opts.waterGrid));
    this.waterGeom = waterGeom;
    const skyGeom = gridGeometry(2, 2);
    const wallGeom = gpuOnly(wallGeometry(Math.ceil(width / 2), Math.ceil(height / 2)));
    const sky = new THREE.Mesh(skyGeom, this.skyMat);
    const terrain = new THREE.Mesh(terrainGeom, this.terrainMat);
    const earth = new THREE.Mesh(wallGeom, this.earthMat);
    const water = new THREE.Mesh(waterGeom, this.waterMat);
    const seaWall = new THREE.Mesh(wallGeom, this.seaWallMat);
    for (const m of [sky, terrain, earth, water, seaWall]) m.frustumCulled = false;
    // After the near opaque things (before water, clouds and the rest that
    // blend): the depth test leaves it only the pixels they didn't cover. The
    // horizon rings come after it (renderOrder 60): their polygon offset can
    // push depth to the far plane, where the sky would paint over them.
    sky.renderOrder = 50;
    water.renderOrder = 1;
    seaWall.renderOrder = 2;
    this.scene.add(sky, terrain, earth, water, seaWall, this.layers);
    const rainGeom = gridGeometry(2, 2);
    const rain = new THREE.Mesh(rainGeom, this.rainMat);
    rain.frustumCulled = false;
    this.rainScene.add(rain);
    this.meshes = { sky, terrain, earth, water, seaWall, rain };
    this.quality = { dpr: this.renderer.getPixelRatio(), waterGrid: opts.waterGrid, terrainStep: step };
    this.disposables.push(rainGeom, this.rainMat, this.flatWater);
    this.disposables.push(terrainGeom, waterGeom, skyGeom, wallGeom, this.skyMat, this.terrainMat, this.earthMat,
      this.waterMat, this.seaWallMat, this.elevTex, this.maskTex, this.lightTex, this.imageTex, ...this.waveTex, ...this.prevTex);
  }

  /** MSAA samples when on: fewer where the device's pixels are already fine (fixed at
   *  start, so a lower pixel ratio on the ladder doesn't raise it). */
  private get aaSamples() {
    return Math.min(window.devicePixelRatio || 1, 2) >= 2 ? 2 : 4;
  }

  /** Antialiasing (the HDR target's MSAA) and bloom on or off (quality ladder). */
  setPost(aa: boolean, bloom: boolean) {
    if (!this.post) return;
    this.post.samples = aa ? this.aaSamples : 0;
    this.post.bloom = bloom ? Post.BLOOM : 0;
  }

  /** Trade detail for speed: pixel ratio, water grid density, terrain mesh step. */
  setQuality(q: Quality) {
    const prev = this.quality;
    this.quality = q;
    if (q.dpr !== prev.dpr) this.renderer.setPixelRatio(q.dpr);
    if (q.waterGrid !== prev.waterGrid) {
      const g = gpuOnly(gridGeometry(q.waterGrid, q.waterGrid));
      this.waterGeom.dispose();
      this.disposables = this.disposables.filter((d) => d !== this.waterGeom);
      this.waterGeom = g;
      if (this.meshes.water.geometry !== this.flatWater) { this.meshes.water.geometry = g; this.gridRows = q.waterGrid; }
      this.disposables.push(g);
    }
    if (!this.streaming && q.terrainStep !== prev.terrainStep && !this.clip) {
      const g = gridGeometry(Math.ceil(this.width / q.terrainStep), Math.ceil(this.height / q.terrainStep));
      this.meshes.terrain.geometry.dispose();
      this.meshes.terrain.geometry = g;
      this.disposables.push(g);
    }
  }

  /** Upload new refraction fields (see waves.ts) for all three slots, cross-fading from the last ones. */
  setWaveFields(fields: Array<Float32Array | null>, instant = false) {
    // Each slot has two textures: the one on screen now becomes "previous"
    // and the other takes the new field. Slots without a new field upload
    // nothing and show the same texture as both (a no-op cross-fade).
    const u = this.uniforms;
    const cur = [u.uWave0, u.uWave1, u.uWave2];
    const prev = [u.uWaveP0, u.uWaveP1, u.uWaveP2];
    fields.forEach((f, i) => {
      const showing = (this.fade >= 0.5 ? cur[i].value : prev[i].value) as THREE.DataTexture;
      if (!f) {
        cur[i].value = prev[i].value = showing;
        return;
      }
      const spare = showing === this.waveTex[i] ? this.prevTex[i] : this.waveTex[i];
      (spare.image as { data: Float32Array }).data = f;
      spare.needsUpdate = true;
      spare.userData.off = [0, 0];
      cur[i].value = spare;
      // A world shift: no cross-fade from the old (now misplaced) field.
      prev[i].value = instant ? spare : showing;
    });
    this.fade = instant ? 1 : 0;
  }

  /** The explore window moved by (du, dv) of the region: keep showing the
   *  current fields in place (a texture offset, no upload) until new bakes land. */
  shiftWaves(du: number, dv: number) {
    for (const t of [...this.waveTex, ...this.prevTex]) {
      const o = (t.userData.off as [number, number] | undefined) ?? [0, 0];
      t.userData.off = [o[0] + du, o[1] + dv];
    }
  }

  setLight(map: LightMap) {
    const tex = new THREE.DataTexture(map.data, map.width, map.height, THREE.RGFormat, THREE.UnsignedByteType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    this.lightTex.dispose();
    this.disposables = this.disposables.filter(d => d !== this.lightTex);
    this.lightTex = tex;
    this.disposables.push(tex);
    this.uniforms.uLight.value = tex;
  }

  private warmedTiles = false;
  prepareStream() {
    const q=this.quadTerrain;
    if (!q) return;
    const eye=this.syncCamera();
    this.frustumM.multiplyMatrices(this.view.projectionMatrix,this.view.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.frustumM);
    (this.uniforms.uEye.value as THREE.Vector3).set(...eye);
    this.updateTree(eye);
    if (!this.warmedTiles && q.drawnCount) {
      this.warmedTiles=true;
      for (const m of q.warmMeshes()) this.warm(m);
      this.warm(q.heightGroup.children[0]);
    }
  }

  private updateTree(eye: [number,number,number]) {
    const q=this.quadTerrain;
    if (!q) return;
    q.exag=this.exag;
    q.rise=this.rise;
    q.level=this.level;
    q.datum=this.datum;
    q.update(eye, this.cssH, this.view.fov, (b) => this.inView(b.x0,b.y0,b.z0,b.x1,b.y1,b.z1), this.velocity);
  }

  /** Compile and link the shaders for what's in the scene now, in parallel where
   *  the browser allows (KHR_parallel_shader_compile), so the first frame doesn't
   *  stall on them. Resolves after at most maxMs either way. */
  precompile(maxMs = 1500): Promise<void> {
    if (this.streaming) this.post?.warm();
    const done = this.renderer.compileAsync(this.scene, this.view).then(() => undefined, () => undefined);
    return Promise.race([done, new Promise<void>((r) => setTimeout(r, maxMs))]);
  }

  /** Compile a hidden object's shaders now (compile skips what isn't visible),
   *  so showing it later, e.g. the plane on take-off, doesn't stall a frame. */
  warm(object: THREE.Object3D) {
    const was = object.visible;
    object.visible = true;
    // The traversal (which reads visibility) runs synchronously inside the call.
    void this.renderer.compileAsync(object, this.view, this.scene).catch(() => undefined);
    object.visible = was;
  }

  /** Link the shadow pass's depth shaders for the casters under root now (in
   *  parallel, off the frame), so the first pass that draws them doesn't stall
   *  on it. Once per distinct vertex shader: programs are shared by source. */
  warmCasters(root: THREE.Object3D) {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.userData.caster) return;
      const mat = m.material as THREE.RawShaderMaterial;
      const key = mat.vertexShader + '|' + mat.side;
      if (this.warmed.has(key)) return;
      this.warmed.add(key);
      const probe = new THREE.Mesh(m.geometry, depthMaterial(mat));
      probe.frustumCulled = false;
      void this.renderer.compileAsync(probe, this.view, this.scene).catch(() => undefined);
    });
  }
  private warmed = new Set<string>();

  /** Explore mode: no cut-away walls; the world's edge dissolves into haze. */
  setExplore(on: boolean) {
    this.explore = on;
    this.meshes.earth.visible = !on;
    this.meshes.seaWall.visible = !on;
    this.uniforms.uEdgeFade.value = on ? Math.min(this.extent[0], this.extent[1]) * 0.22 : 0;
    this.uniforms.uWaterEdge.value = on ? Scene.WATER_EDGE_M : 0;
  }

  private oceanAnchor?: [number, number];

  /** Explore mode: horizon rings around the window (lon/lat box w, s, e, n). */
  setGeo(bbox: [number, number, number, number]) {
    if (!this.far) {
      const small = Math.min(window.innerWidth, window.innerHeight) < 700;
      this.far = new FarField(this.uniforms, small, this.streaming);
      this.far.priority = (x0, z0, x1, z1) => this.viewPriority(x0, z0, x1, z1);
      this.scene.add(this.far.group);
      const draw = this.uniforms.uGDraw as THREE.IUniform<THREE.Vector3>;
      this.groundMap = new GroundMap(this.renderer, draw, small);
      this.disposables.push(this.groundMap);
      if (!this.streaming) this.ensureWindow();
      else this.meshes.terrain.visible = false;
      // The rings carry on where the window ends: no haze wall at its edge.
      this.uniforms.uEdgeFade.value = 0;
    }
    // Keep patterns fixed across overlapping windows. After a distant jump
    // re-anchor for sub-metre float precision (compare consecutive centres,
    // so a continuous flight never resets the pattern).
    // The terrain mesh runs from the first cell's centre to the last one's, and
    // the window moves by whole cells: map lon/lat the same way, or buildings,
    // photo and rings slide a third of a cell over the ground at every shift.
    const hx = (bbox[2] - bbox[0]) / (2 * this.width), hy = (bbox[3] - bbox[1]) / (2 * this.height);
    const west = bbox[0] + hx, south = bbox[1] + hy, east = bbox[2] - hx, north = bbox[3] - hy;
    const prev = this.far.origin;
    if (!this.oceanAnchor || Math.abs(prev.x - (west + east) / 2) > east - west ||
        Math.abs(prev.y - (south + north) / 2) > north - south) {
      this.oceanAnchor = [west, north];
    }
    this.far.setWindow([west, south, east, north], this.extent);
    const [ox, oz] = this.far.toLocal(...this.oceanAnchor);
    (this.uniforms.uOceanOffset.value as THREE.Vector2).set(-ox, -oz);
    if (!this.quad && Scene.quadWanted()) this.setQuadTerrain(true);
  }

  /** Explore mode: the window terrain as LOD levels around the eye (clipmap.ts),
   *  replacing the full-resolution grid; each level also draws into the ground map. */
  private ensureWindow() {
    if (this.clip || !this.far) return;
    this.far.ensureRings();
    const small = Math.min(window.innerWidth, window.innerHeight) < 700;
    this.ringMap = new GroundMap(this.renderer, this.uniforms.uGDraw as THREE.IUniform<THREE.Vector3>, small);
    Object.assign(this.uniforms, this.ringMap.as({ tex: 'uRingMap', map: 'uRMap', on: 'uROn', size: 'uRSize' }));
    this.disposables.push(this.ringMap);
    this.buildClip(small ? 160 : 256);
  }

  private buildClip(n: number) {
    const s0 = 1;
    let levels = 1;
    while (levels < MAX_LEVELS && n * s0 * 2 ** (levels - 1) < 2 * Math.max(this.width, this.height)) levels++;
    this.clip = { n, s0, levels, eye: [this.width / 2, this.height / 2], hEye: 0, centres: [] };
    placeLevels(this.clip);
    this.uniforms.uLodN.value = n;
    this.uniforms.uLodS0.value = s0;
    const geom = gpuOnly(gridGeometry(n + 1, n + 1));
    const B = 8, step = n / B;
    const blocks: Array<{ g: THREE.BufferGeometry; i0: number; i1: number; j0: number; j1: number }> = [];
    for (let bj = 0; bj < B; bj++) for (let bi = 0; bi < B; bi++) {
      const i0 = bi * step, i1 = (bi + 1) * step, j0 = bj * step, j1 = (bj + 1) * step;
      blocks.push({ g: gpuOnly(gridBlock(n + 1, i0, i1, j0, j1)), i0, i1, j0, j1 });
    }
    this.disposables.push(...blocks.map((b) => b.g));
    this.heightWindow = new THREE.Group();
    for (let l = 0; l < levels; l++) {
      const u = { ...this.uniforms, uLod: { value: l } };
      const ground = (fs: string) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: TERRAIN_CLIP_VS, fragmentShader: fs, uniforms: u });
      const mats = { lake: ground(TERRAIN_CLIP_FS), dry: ground(TERRAIN_CLIP_DRY_FS), upland: ground(TERRAIN_CLIP_UPLAND_FS) };
      this.clipMats.push(mats);
      // Warm all variants to avoid a first-use stall when panning.
      if (l === 0) for (const m of Object.values(mats)) this.warm(new THREE.Mesh(blocks[0].g, m));
      this.clipBlocks.push(blocks.map((b) => {
        const mesh = new THREE.Mesh(b.g, mats.dry);
        mesh.frustumCulled = false;
        this.scene.add(mesh);
        return { mesh, i0: b.i0, i1: b.i1, j0: b.j0, j1: b.j1 };
      }));
      const hMat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: TERRAIN_CLIP_HEIGHT_VS, fragmentShader: TERRAIN_CLIP_HEIGHT_FS,
        uniforms: u, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      });
      const hMesh = new THREE.Mesh(geom, hMat);
      hMesh.frustumCulled = false;
      hMesh.renderOrder = 100;
      this.heightWindow.add(hMesh);
      this.disposables.push(...Object.values(mats), hMat);
    }
    this.disposables.push(geom);
    // The full-resolution grid isn't drawn any more: free it.
    this.meshes.terrain.visible = false;
    const full = this.meshes.terrain.geometry;
    full.dispose();
    this.disposables = this.disposables.filter((d) => d !== full);
    this.meshes.terrain.geometry = gridGeometry(2, 2);
    this.disposables.push(this.meshes.terrain.geometry);
  }

  /** Per frame: put the LOD levels under the eye. */
  private updateClip(eye: [number, number, number]) {
    const c = this.clip;
    if (!c) return;
    const cellX = this.extent[0] / (this.width - 1);
    c.eye = [(eye[0] / this.extent[0]) * (this.width - 1), (eye[2] / this.extent[1]) * (this.height - 1)];
    const g = this.groundAt(eye[0], eye[2]);
    c.hEye = Math.max(0, (eye[1] - Math.max(g ?? 0, this.level) * this.exag) / cellX);
    placeLevels(c);
    (this.uniforms.uLodEye.value as THREE.Vector3).set(c.eye[0], c.eye[1], c.hEye);
    const cs = this.uniforms.uLodC.value as THREE.Vector2[];
    c.centres.forEach((p, l) => cs[l].set(p[0], p[1]));
    // Blocks: skip those outside the window, under the finer level's kept
    // area, or out of view (the ground map draws whole levels).
    const W = this.width - 1, H = this.height - 1, ex = this.extent[0] / W, ez = this.extent[1] / H;
    const y0 = (Math.min(this.minElev, this.level) - 10) * this.exag, y1 = (Math.max(this.maxElev, this.level) + 250) * this.exag;
    this.clipBlocks.forEach((blocks, l) => {
      const shown = this.nearOn && !this.quadOn && levelShown(c, l);
      this.heightWindow!.children[l].visible = shown;
      const s = spacing(c, l), [cx, cy] = c.centres[l];
      const keep = l > 0 && c.hEye < M1 * half(c, l - 1) ? M1 * half(c, l - 1) : 0;
      for (const b of blocks) {
        if (!shown) { b.mesh.visible = false; continue; }
        const tx0 = cx + (b.i0 - c.n / 2) * s, tx1 = cx + (b.i1 - c.n / 2) * s, ty0 = cy + (b.j0 - c.n / 2) * s, ty1 = cy + (b.j1 - c.n / 2) * s;
        const outside = tx1 < 0 || ty1 < 0 || tx0 > W || ty0 > H;
        const covered = keep > 0 && tx0 > c.eye[0] - keep && tx1 < c.eye[0] + keep && ty0 > c.eye[1] - keep && ty1 < c.eye[1] + keep;
        b.mesh.visible = !outside && !covered && this.inView(Math.max(0, tx0) * ex, y0, Math.max(0, ty0) * ez, Math.min(W, tx1) * ex, y1, Math.min(H, ty1) * ez);
        if (b.mesh.visible) {
          const m = this.clipMats[l];
          b.mesh.material = this.lakes?.any(tx0, ty0, tx1, ty1) ? m.lake :
            this.shore.any(tx0, ty0, tx1, ty1) ? m.dry : m.upland;
        }
      }
    });
  }

  /** Redraw the ground's slopes (ELEV_GRAD_FS) when the heights change, or ease (in `easing`). */
  private updateElevGrad(easing: Rect | undefined) {
    const g = this.grad, s = this.soft;
    if (!g || !s) return;
    const verChanged = g.ver !== this.elevVer;
    if (!verChanged && !easing) return;
    const area = joinRects(this.elevDirty, easing ?? null);
    g.rt.scissorTest = !!area && g.ver >= 0 && (!verChanged || !!this.elevDirty);
    if (area && g.rt.scissorTest) {
      const { x0, y0, x1, y1 } = paddedRect(area, g.rt.width, g.rt.height);
      g.rt.scissor.set(x0, y0, x1 - x0, y1 - y0);
    }
    g.ver = this.elevVer;
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(g.rt);
    this.renderer.render(g.scene, s.cam);
    this.renderer.setRenderTarget(prev);
    this.uniforms.uElevGrad.value = g.rt.texture;
    this.uniforms.uGradOn.value = 1;
  }

  /** Re-smooth the waves' seabed when the heights change or ease (in `easing`), or the
   *  tide moves enough to matter for the land clamp (at most every 10th frame then).
   *  It is a wide filter: with fewer taps while heights only ease, all of them once they settle. */
  private updateSoftElev(easing: { rect: Rect; settled: boolean } | null) {
    const s = this.soft;
    if (!s) return;
    s.frame++;
    const verChanged = s.ver !== this.elevVer;
    const tideMoved = !(Math.abs(this.level - s.level) < 0.1) && s.frame % 10 === 0;
    if (!verChanged && !tideMoved && !easing) return;
    // Keep the same clamp across the whole texture until the next tide
    // refresh. Several edits can land between renders.
    const area = joinRects(this.elevDirty, easing && easing.rect);
    s.rt.scissorTest = !!area && s.ver >= 0 && (!verChanged || !!this.elevDirty) && Math.abs(this.level - s.level) < 0.1;
    if (area && s.rt.scissorTest) {
      const { x0, y0, x1, y1 } = seabedRect(area, s.rt.width, s.rt.height, this.extent);
      s.rt.scissor.set(x0, y0, x1 - x0, y1 - y0);
    } else s.level = this.level;
    s.ver = this.elevVer;
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(s.rt);
    s.clampLevel.value = s.level;
    s.tapStep.value = verChanged || !s.rt.scissorTest || easing?.settled ? 1 : 2;
    this.renderer.render(s.scene, s.cam);
    this.renderer.setRenderTarget(prev);
  }

  /** The elevation array was edited in place (explore mode streaming). */
  elevChanged() {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (this.uniforms.uHasLand.value) {
      const r = this.sendChanged(this.landTex, gl.RED, gl.UNSIGNED_BYTE);
      if (r) this.lakes?.refresh(r.x0, r.y0, r.x1, r.y1);
    }
    const slid = this.elevSlid;
    this.elevSlid = false;
    const edit = this.sendChanged(this.elevTex, gl.RED, gl.FLOAT, (r, prev) => {
      if (slid || !this.clip || !this.nearOn || this.quadOn) return;
      const old = new Float32Array(prev.buffer, prev.byteOffset, this.elev.length), tw = this.width / 3, th = this.height / 3;
      for (let i = 0; i < 9; i++) {
        const x = (i % 3) * tw, y = Math.floor(i / 3) * th;
        if (this.tileProg[i] > 0 && r.x0 < x + tw && r.x1 > x && r.y0 < y + th && r.y1 > y) this.ease.hold(i, old, this.elev);
      }
    });
    const sent = this.sent.get(this.elevTex);
    if (sent && sent.buffer !== this.drawnElev.buffer) this.drawnElev = new Float32Array(sent.buffer, sent.byteOffset, this.elev.length);
    if (!edit) return null;
    const d = this.elevDirty;
    this.elevDirty = d ? {
      x0: Math.min(d.x0, edit.x0), x1: Math.max(d.x1, edit.x1),
      y0: Math.min(d.y0, edit.y0), y1: Math.max(d.y1, edit.y1),
    } : edit;
    let mn = Infinity, mxe = -Infinity;
    for (let i = 0; i < this.elev.length; i += 7) { mn = Math.min(mn, this.elev[i]); mxe = Math.max(mxe, this.elev[i]); }
    this.maxElev = mxe;
    this.minElev = mn;
    this.elevVer++;
    return edit;
  }
  /** bumped whenever elevTex changes */
  elevVer = 0;
  /** What each in-place-edited texture last sent to the GPU (its bytes). */
  private sent = new WeakMap<THREE.DataTexture, Uint8Array>();
  /** A data texture edited in place (heights as tiles land, the land map, the
   *  flood mask): only the rectangle that changed goes to the GPU. These are
   *  window-sized (2880 × 1920 on desktop, up to 22 MB) and each full upload
   *  stalled a frame by 100 ms or more. Null when nothing changed. */
  private sendChanged(tex: THREE.DataTexture, glFormat: number, glType: number, before?: (r: Rect, prev: Uint8Array) => void) {
    const img = tex.image as { data: ArrayBufferView; width: number; height: number };
    const cur = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
    const H = img.height, rowB = cur.length / H;
    const prev = this.sent.get(tex);
    const p = this.renderer.properties.get(tex) as { __webglTexture?: WebGLTexture; __version?: number };
    if (!prev || prev.length !== cur.length || !p.__webglTexture || p.__version !== tex.version) {
      // Not on the GPU yet (or no copy): all of it, the usual way.
      this.sent.set(tex, cur.slice());
      tex.needsUpdate = true;
      return { x0: 0, y0: 0, x1: img.width, y1: H };
    }
    const rect = changedRect(cur, prev, img.width, H);
    if (!rect) return null;
    before?.(rect, prev);
    const { x0, x1, y0, y1 } = rect;
    const pixelB = rowB / img.width;
    for (let y = y0; y < y1; y++) {
      const start = y * rowB + x0 * pixelB;
      prev.set(cur.subarray(start, y * rowB + x1 * pixelB), start);
    }
    const gl = this.renderer.getContext() as WebGL2RenderingContext, st = this.renderer.state;
    const data = img.data as Uint8Array | Float32Array;
    const offset = (y0 * rowB + x0 * pixelB) / data.BYTES_PER_ELEMENT;
    st.bindTexture(gl.TEXTURE_2D, p.__webglTexture);
    st.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    st.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    st.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    st.pixelStorei(gl.UNPACK_ROW_LENGTH, img.width);
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, x1 - x0, y1 - y0, glFormat, glType, data, offset);
    } finally {
      st.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    }
    return rect;
  }

  /** Aerial photos arrive independently. Upload just the painted slots from
   * the composite canvas, then rebuild the mip chain once for the batch. */
  imageryChanged(slots: number) {
    if (!slots) return;
    const tex = this.imageTex, image = tex.image;
    const p = this.renderer.properties.get(tex) as { __webglTexture?: WebGLTexture; __version?: number };
    if (slots === 0x1ff || !p.__webglTexture || p.__version !== tex.version ||
        !(image instanceof HTMLCanvasElement) || Math.max(image.width, image.height) > this.renderer.capabilities.maxTextureSize) {
      tex.needsUpdate = true;
      return;
    }
    const gl = this.renderer.getContext() as WebGL2RenderingContext, st = this.renderer.state;
    const w = image.width / 3, h = image.height / 3;
    st.bindTexture(gl.TEXTURE_2D, p.__webglTexture);
    st.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    st.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    st.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    try {
      for (let i = 0; i < 9; i++) {
        if (!(slots & (1 << i))) continue;
        const x = (i % 3) * w, y = Math.floor(i / 3) * h;
        st.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
        st.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, image);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
    } finally {
      st.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      st.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    }
  }

  /** Shift the shadow map with the world (fractions of the extent), until it re-bakes. */
  shiftLight(fx: number, fz: number) {
    const img = this.lightTex.image as { data: Uint8Array; width: number; height: number };
    if (img.width < 2) return;
    const { data, width: w, height: h } = img;
    shiftGrid(data, w, h, 2, Math.round(fx * w), Math.round(fz * h), 255);
    this.lightTex.needsUpdate = true;
  }

  setImagery(image: HTMLImageElement | HTMLCanvasElement) {
    const tex = new THREE.Texture(image);
    tex.flipY = false; // row 0 is north, like the heightmap
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;
    this.imageTex.dispose();
    this.imageTex = tex;
    this.disposables.push(tex);
    this.uniforms.uImagery.value = tex;
    this.hasImagery = true;
    this.useImagery = true;
  }

  /** Waterline dots coloured by breaking height, and labels on the peaks. */
  setFocus(focus: Focus | null, label: (h: number) => string) {
    if (this.focusPts) {
      this.scene.remove(this.focusPts);
      this.focusPts.geometry.dispose();
      this.focusPts = null;
    }
    for (const l of this.labels) l.el.remove();
    this.labels = [];
    if (!focus || !focus.points.length) return;
    const n = focus.points.length / 3;
    const uv = new Float32Array(n * 2);
    const h = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      uv[i * 2] = focus.points[i * 3];
      uv[i * 2 + 1] = focus.points[i * 3 + 1];
      h[i] = focus.points[i * 3 + 2];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('aH', new THREE.BufferAttribute(h, 1));
    // three needs a position attribute to know the vertex count
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.focusPts = new THREE.Points(g, this.focusMat);
    this.focusPts.frustumCulled = false;
    this.focusPts.renderOrder = 3;
    this.focusPts.visible = this.showFocus;
    this.scene.add(this.focusPts);
    if (!this.labelBox) return;
    for (const p of focus.peaks) {
      const el = document.createElement('div');
      el.className = 'peak';
      el.innerHTML = `<b>${label(p.h)}</b><span>peak</span>`;
      this.labelBox.appendChild(el);
      this.labels.push({ el, pos: new THREE.Vector3(), u: p.u, v: p.v });
    }
  }

  private placeLabels() {
    const on = this.showFocus && this.nearOn;
    if (this.focusPts) this.focusPts.visible = on;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    for (const l of this.labels) {
      const x = l.u * this.extent[0], z = l.v * this.extent[1];
      const g = this.elevationAtWorld(x, z);
      this.tmpV.set(x, (Math.max(g ?? 0, this.level) + 3) * this.exag, z).project(this.view);
      const visible = on && this.tmpV.z < 1 && Math.abs(this.tmpV.x) < 1.05 && Math.abs(this.tmpV.y) < 1.05;
      l.el.style.display = visible ? '' : 'none';
      if (visible) l.el.style.transform = `translate(${((this.tmpV.x + 1) / 2) * w}px, ${((1 - this.tmpV.y) / 2) * h}px)`;
    }
  }

  /** Floating objects follow the flood fill as bays drain. Beyond the
   * window the rings / quadtree already clamp sea vertices to the tide. */
  seaAt(x: number, z: number) {
    const u = x / this.extent[0], v = z / this.extent[1];
    if (u < 0 || v < 0 || u > 1 || v > 1) return (this.groundAt(x, z) ?? Infinity) <= this.level;
    const i = Math.round(v * (this.height - 1)) * this.width + Math.round(u * (this.width - 1));
    return this.elev[i] < this.level && (this.maskTex.image.data as Uint8Array)[i * 2] === 255;
  }
  maskVersion = 0;

  /** The water at a local point: its surface (m) and depth (m; lakes' beds aren't known), or null on land. */
  waterAt(x: number, z: number): { h: number; depth: number } | null {
    if (this.seaAt(x, z)) return { h: this.level, depth: this.level - (this.elevationAtWorld(x, z) ?? this.groundAt(x, z) ?? this.level) };
    const u = x / this.extent[0], v = z / this.extent[1];
    if (!this.landArr || u < 0 || v < 0 || u > 1 || v > 1) return null;
    const i = Math.round(v * (this.height - 1)) * this.width + Math.round(u * (this.width - 1));
    return this.landArr[i] === MAP_INLAND && this.elev[i] > this.level + 1 ? { h: this.elev[i], depth: 3 } : null;
  }

  /** The water the camera looks at: the height (m) of the lake or sea
   *  first met going out from the view's target along the view, or null
   *  (land, or outside the window). Lakes are level (levelLakes in world.ts). */
  private waterPlane(): number | null {
    const { x: W, y: H } = this.uniforms.uSize.value as THREE.Vector2;
    const [ex, ez] = this.extent;
    const t = this.camera.target, f = this.forwardXZ;
    for (const d of [0, 250, 600, 1200, 2500, 4500, 8000]) {
      const x = t[0] + f[0] * d, z = t[2] + f[1] * d;
      if (x < 0 || z < 0 || x > ex || z > ez) continue;
      const i = Math.round((z / ez) * (H - 1)) * W + Math.round((x / ex) * (W - 1));
      const code = this.landArr?.[i] ?? 0;
      if (code === MAP_INLAND && this.elev[i] > this.level + 1) return this.elev[i];
      if (this.rise < 0) {
        if (this.seaAt(x, z)) return this.level;
      } else if (code === MAP_OCEAN || this.elev[i] <= this.level) return this.level;
    }
    return null;
  }

  /** The detail layer's sun shadows (shadows.ts): a depth map along the sun
   *  over the ground ahead of the eye, sized to what's in view nearby. Off by
   *  night, faint under cloud, gone from high up (the detail's gone by then). */
  private renderShadows(eye: [number, number, number]) {
    const u = this.uniforms, sk = this.sky;
    u.uShadowOn.value = 0;
    // The first governor downgrade keeps the full near map but drops
    // the distant pass. Release it even when the sun has already set.
    const distant = this.shadowSize >= 2048 && this.shadowEvery === 1;
    if (!distant && this.farShadow) {
      this.farShadow.dispose();
      this.farShadow = null;
      u.uShadowFar.value = null;
      u.uShadowFarOff.value = 0;
    }
    if (this.shadowSize <= 0 || !this.layers.children.length) return;
    const sunNow = u.uSun.value as THREE.Vector3;
    const below = this.groundAt(eye[0], eye[2]) ?? this.level;
    const agl = (eye[1] - Math.max(below, this.level) * this.exag) / this.exag;
    const S = THREE.MathUtils.smoothstep;
    const on = S(sunNow.y, 0.03, 0.12) * (1 - sk.night) * (1 - 0.7 * sk.cloud) * (1 - S(agl, 2500, 4000));
    if (on < 0.01) return;
    if (!this.shadow) this.shadow = new SunShadow(this.shadowSize);
    const s = this.shadow;
    s.resize(this.shadowSize);
    // The first downgrade must not increase near redraws when dropping
    // the far map. Keep the same movement threshold on that rung.
    const high = s.size >= 2048;
    const reuse = this.camStill || (this.shadowEvery >= 4 && this.shadowEye.distanceToSquared(this.eyePos()) < (s.radius * 0.25) ** 2);
    if (!high && !s.stale && reuse && this.shadowEvery > 1 && ++this.shadowFrame % this.shadowEvery) {
      u.uShadowOn.value = on;
      return;
    }

    // The sun as drawn moves on only once it's turned 0.05°: in between, the
    // map can stay as it is (render skips the pass when nothing changed).
    if (this.shadowSun.dot(sunNow) < SUN_HOLD) this.shadowSun.copy(sunNow);
    const sun = this.shadowSun;
    const t = this.camera.target, f = this.forwardXZ;
    const d = Math.hypot(t[0] - eye[0], t[2] - eye[2]);
    // Covers the near ground in view: a bit past the target, or the eye's height, whichever's more.
    const want = Math.min(1800, Math.max(350, Math.max(d, agl) * 0.9 + 250));
    // In quarter-octave steps: a radius changing every frame would resize the texels (shimmer).
    const R = 350 * 2 ** (Math.ceil(Math.log2(want / 350) * 4) / 4);
    const ahead = Math.min(d, R * 0.75);
    const cx = eye[0] + f[0] * ahead, cz = eye[2] + f[1] * ahead;
    const c = this.shadowC.set(cx, Math.max(this.groundAt(cx, cz) ?? this.level, this.level) * this.exag, cz);

    // What else the casters' shaders read: the eye (fade rings), the ground map, exaggeration.
    const extra = Math.round(eye[0] / 4) * 73856093 ^ Math.round(eye[1] / 4) * 19349663 ^ Math.round(eye[2] / 4) * 83492791
      ^ (this.groundMap?.version ?? 0) * 2654435761 ^ Math.round(this.exag * 100);
    const far = distant ? (this.farShadow ??= new FarShadow()) : null;
    if (far) {
      const terrain = (this.groundMap?.terrainVersion ?? 0) * 2654435761 ^ Math.round(this.exag * 100);
      far.update(this.renderer, this.layers, terrain, c, sun, this.eyePos());
      u.uShadowFar.value = far.texture;
      (u.uShadowFarMat.value as THREE.Matrix4).copy(far.matrix);
      u.uShadowFarOff.value = far.texel;
    }
    u.uShadowOn.value = on;
    const nearDue = !high || (far ? far.nearDue() : ++this.shadowFrame % 3 === 0);
    if (!nearDue && !s.stale && s.radius === R &&
        this.shadowEye.distanceToSquared(this.eyePos()) < (R * 0.04) ** 2 &&
        this.shadowDir.dot(sun) > 0.99996 && this.shadowCentre.distanceToSquared(c) < (R * 0.04) ** 2) return;
    this.shadowEye.fromArray(eye);
    this.shadowDir.copy(sun);
    this.shadowCentre.copy(c);
    s.place(c, sun, R);
    if (s.render(this.renderer, this.layers, extra)) {
      u.uShadowMap.value = s.texture;
      (u.uShadowMat.value as THREE.Matrix4).copy(s.matrix);
      u.uShadowTexel.value = 1 / s.size;
      u.uShadowOff.value = s.texel;
    }
  }

  /** Draw the scene mirrored in the water plane in view (reflection.ts), for
   *  the water shaders to sample; off when there's none, from high up, or on
   *  the lower quality levels. */
  private renderReflection(eye: [number, number, number]) {
    const u = this.uniforms, r = this.reflection;
    u.uReflOn.value = 0;
    const last = this.reflLast;
    this.reflLast = null;
    if (!r || this.reflScale <= 0) return;
    const m = this.waterPlane();
    if (m === null) return;
    const y = m * this.exag;
    if ((eye[1] - y) / this.exag > 6000) return;
    // Every reflEvery-th frame (quality ladder) while the view is still; moving,
    // a reflection a frame old lags the water (and uneven frames judder).
    // Live tides change every frame. Compare to the last rendered plane,
    // so sub-millimetre drift cannot defeat the stationary cadence.
    if (last !== null && Math.abs(last - m) * this.exag < 0.001 && this.reflEvery > 1
      && r.canReuse(this.view, y, this.canvas.height) && ++this.reflFrame % this.reflEvery) {
      this.reflLast = last;
      u.uReflOn.value = 1;
      return;
    }
    if (!r.setup(this.view, y, 0.6 * this.exag)) return;
    u.uReflBias.value = r.resize(this.renderer, this.reflScale);
    const water = this.meshes.water, wv = water.visible;
    water.visible = false;
    const eyeU = u.uEye.value as THREE.Vector3;
    this.reflEye.copy(eyeU);
    eyeU.setFromMatrixPosition(r.cam.matrixWorld);
    this.reflIvp.copy(this.invViewProj);
    this.invViewProj.multiplyMatrices(r.cam.matrixWorld, r.cam.projectionMatrixInverse);
    u.uRefl.value = Scene.blankTex(); // never sample the target being drawn
    u.uReflPass.value = 1;
    this.renderer.setRenderTarget(r.rt);
    this.renderer.render(this.scene, r.cam);
    this.renderer.setRenderTarget(null);
    u.uReflPass.value = 0;
    this.invViewProj.copy(this.reflIvp);
    eyeU.copy(this.reflEye);
    water.visible = wv;
    u.uRefl.value = r.rt.texture;
    (u.uReflMat.value as THREE.Matrix4).copy(r.texMatrix);
    u.uReflLevel.value = m;
    u.uReflOn.value = 1;
    this.reflLast = m;
  }

  /** The water map over the grid (MAP_* per cell, edited in place as tiles
   *  land: elevChanged re-uploads it); null: heights alone. */
  setLand(land: Uint8Array | null) {
    const { x: w, y: h } = this.uniforms.uSize.value as THREE.Vector2;
    const ok = !!land && land.length === w * h;
    if (ok) {
      this.landTex.dispose();
      this.landTex = new THREE.DataTexture(land, w, h, THREE.RedFormat, THREE.UnsignedByteType);
      this.landTex.minFilter = this.landTex.magFilter = THREE.NearestFilter;
      this.landTex.unpackAlignment = 1;
      this.landTex.needsUpdate = true;
      this.uniforms.uLand.value = this.landTex;
    }
    this.landArr = ok ? land : null;
    this.lakes = ok ? new LakeCells(land, w, h) : null;
    this.uniforms.uHasLand.value = ok ? 1 : 0;
  }

  setMask(mask: Uint8Array, shore?: Uint8Array) {
    this.maskVersion++;
    (this.maskTex.image.data as Uint8Array).set(mask);
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const r = this.sendChanged(this.maskTex, gl.RG, gl.UNSIGNED_BYTE);
    if (shore) this.shore.has.set(shore);
    else if (r) this.shore.refresh(r.x0, r.y0, r.x1, r.y1); // synchronous flood
  }

  /** World x,z (m) for a lon/lat inside bbox. */
  static lonLatToWorld(bbox: [number, number, number, number], extent: [number, number], lon: number, lat: number): [number, number] {
    const [w, s, e, n] = bbox;
    return [((lon - w) / (e - w)) * extent[0], ((n - lat) / (n - s)) * extent[1]];
  }

  /** The camera as drawn this frame (see camera.ts); the logical camera until the rig has run. */
  pose: OrbitCamera | null = null;
  readonly rig = new CameraRig(this);
  private get drawn(): OrbitCamera {
    return this.pose ?? this.camera;
  }

  /** The drawn eye position (local metres). */
  eye(): [number, number, number] {
    return Scene.eyeOf(this.drawn);
  }

  /** The eye of any orbit camera (e.g. the logical one, before the rig). */
  static eyeOf(c: OrbitCamera): [number, number, number] {
    const cp = Math.cos(c.pitch);
    return [
      c.target[0] + c.distance * cp * Math.sin(c.yaw),
      c.target[1] + c.distance * Math.sin(c.pitch),
      c.target[2] + c.distance * cp * Math.cos(c.yaw),
    ];
  }

  /** Canvas size in CSS pixels, read once per frame (reading it after DOM
   *  writes, e.g. label moves, would force a layout each time). */
  cssW = 1;
  cssH = 1;
  private syncCamera() {
    const w = (this.cssW = this.canvas.clientWidth);
    const h = (this.cssH = this.canvas.clientHeight);
    const size = this.renderer.getSize(this.sizeV);
    if (size.x !== w || size.y !== h) this.renderer.setSize(w, h, false);
    const d = this.drawn.distance;
    const v = this.view;
    v.aspect = w / Math.max(1, h);
    v.near = Math.max(0.5, d / 800);
    v.far = d * 12 + (this.far ? 450000 : 60000);
    v.updateProjectionMatrix();
    const eye = this.eye();
    v.position.set(...eye);
    v.lookAt(...this.drawn.target);
    if (this.drawn.roll) v.rotateZ(this.drawn.roll);
    v.updateMatrixWorld();
    return eye;
  }

  /** The camera's view volume this frame (local coords; see inView). */
  readonly frustum = new THREE.Frustum();
  private frustumM = new THREE.Matrix4();
  private boxTmp = new THREE.Box3();
  /** Whether a local box (min x, y, z, max x, y, z; y as drawn before the
   *  Earth's curvature) can be on screen, allowing for the curvature drop. */
  inView(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const e = this.uniforms.uEye.value as THREE.Vector3;
    const dx = Math.max(x0 - e.x, 0, e.x - x1), dz = Math.max(z0 - e.z, 0, e.z - z1);
    const fx = Math.max(Math.abs(x0 - e.x), Math.abs(x1 - e.x)), fz = Math.max(Math.abs(z0 - e.z), Math.abs(z1 - e.z));
    const dropMin = (dx * dx + dz * dz) / 12742000, dropMax = (fx * fx + fz * fz) / 12742000;
    this.boxTmp.min.set(x0, y0 - dropMax, z0);
    this.boxTmp.max.set(x1, y1 - dropMin, z1);
    return this.frustum.intersectsBox(this.boxTmp);
  }
  /** Download priority for a local box (see loadQueue.ts): on screen first,
   *  then toward the middle of the view, then nearer. Higher is sooner. */
  viewPriority(x0: number, z0: number, x1: number, z1: number, top = 3000) {
    const e = this.uniforms.uEye.value as THREE.Vector3;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const dx = cx - e.x, dz = cz - e.z, dist = Math.max(1, Math.hypot(dx, dz));
    const f = this.forwardXZ;
    const centre = (dx * f[0] + dz * f[1]) / dist; // -1 behind .. 1 straight ahead
    const near = Math.max(0, Math.max(Math.abs(x0 - e.x) - (x1 - x0) / 2, 0) + Math.max(Math.abs(z0 - e.z) - (z1 - z0) / 2, 0));
    return (this.inView(x0, -100, z0, x1, top * this.exag, z1) ? 100 : 0) + 15 * centre - 12 * Math.log2(1 + near / 500);
  }
  /** Camera look direction on the ground (unit x, z). */
  forwardXZ: [number, number] = [0, -1];
  /** Camera target velocity (m/s, smoothed), for loading ahead. */
  readonly velocity: [number, number] = [0, 0];
  private lastTarget: [number, number] | null = null;
  /** Where the target will be in t seconds at this speed (at most maxM away). */
  lead(t: number, maxM: number): [number, number] {
    let vx = this.velocity[0] * t, vz = this.velocity[1] * t;
    const m = Math.hypot(vx, vz);
    if (m > maxM) { vx *= maxM / m; vz *= maxM / m; }
    return [this.camera.target[0] + vx, this.camera.target[2] + vz];
  }
  /** Highest point of the window's elevation (m), for view tests. */
  maxElev = 1000;

  render(time: number) {
    const eye = this.syncCamera();
    this.frustumM.multiplyMatrices(this.view.projectionMatrix, this.view.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.frustumM);
    {
      const fx = this.drawn.target[0] - eye[0], fz = this.drawn.target[2] - eye[2], fl = Math.hypot(fx, fz) || 1;
      this.forwardXZ = [fx / fl, fz / fl];
      const t = this.camera.target, nowS = performance.now() / 1000, dts = this.lastRender ? Math.min(0.1, nowS - this.lastRender) : 0;
      if (this.lastTarget && dts > 0) {
        const k = Math.min(1, dts / 0.5);
        const vx = (t[0] - this.lastTarget[0]) / dts, vz = (t[2] - this.lastTarget[1]) / dts;
        // A world shift jumps the target: ignore jumps faster than any flight.
        const limit = this.flying ? WARP_SPEED * 1.2 : 2000;
        if (Math.hypot(vx, vz) < limit) { this.velocity[0] += (vx - this.velocity[0]) * k; this.velocity[1] += (vz - this.velocity[1]) * k; }
      }
      this.lastTarget = [t[0], t[2]];
    }
    loads.pump();
    const now = performance.now() / 1000;
    const dt = this.lastRender ? Math.min(0.1, now - this.lastRender) : 0;
    this.lastRender = now;
    this.fade = Math.min(1, this.fade + dt / FADE_S);
    const u = this.uniforms;
    u.uExag.value = this.exag;
    u.uLevel.value = this.level;
    u.uRise.value = this.rise;
    u.uBedDatum.value = this.datum;
    advanceWaterTravel(u.uWaterTravel.value as THREE.Vector3, this.sky.wind, time - (u.uTime.value as number));
    u.uTime.value = time;
    (u.uEye.value as THREE.Vector3).set(...eye);
    const sk = this.sky;
    (u.uSun.value as THREE.Vector3).set(...sk.key).normalize();
    (u.uSunColor.value as THREE.Vector3).set(...sk.keyColor);
    (u.uSunDisc.value as THREE.Vector3).set(...sk.sunDir);
    (u.uMoonDir.value as THREE.Vector3).set(...sk.moonDir);
    u.uMoonLit.value = sk.moonLit;
    (u.uMoonNorth.value as THREE.Vector3).set(...this.moonNorth);
    u.uMoonSize.value = this.moonSize;
    (u.uZenith.value as THREE.Vector3).set(...sk.zenith);
    (u.uHorizon.value as THREE.Vector3).set(...sk.horizon);
    (u.uAmbient.value as THREE.Vector3).set(...sk.ambient);
    (u.uGlow.value as THREE.Vector3).set(...sk.glow);
    u.uKeyGlint.value = sk.keyGlint;
    (u.uFogColor.value as THREE.Vector3).set(...sk.horizon);
    this.renderer.setClearColor(this.fog.setRGB(...sk.horizon), 1); // (scratch colour: nothing allocated per frame)
    u.uNight.value = sk.night;
    u.uCloud.value = sk.cloud;
    u.uRain.value = sk.rain;
    (u.uWind.value as THREE.Vector2).set(...sk.wind);
    u.uGust.value = sk.gust;
    (u.uHaze.value as THREE.Vector4).set(this.hazeStrength, sk.rayleigh, sk.marine, sk.mieGlow);
    u.uFogNear.value = sk.fogNear;
    u.uFogFar.value = sk.fogFar;
    // Wind across the screen, for the rain's slant.
    const right = this.tmpV.setFromMatrixColumn(this.view.matrixWorld, 0);
    (u.uWindScreen.value as THREE.Vector2).set(right.x * sk.wind[0] + right.z * sk.wind[1], 0);
    (u.uResolution.value as THREE.Vector2).set(this.canvas.clientWidth, this.canvas.clientHeight);
    u.uUseImagery.value = this.hasImagery && this.useImagery;
    u.uShowSwash.value = this.showSwash;
    u.uRunup.value = this.runup;
    u.uMhhw.value = this.mhhw;
    u.uFade.value = this.fade;
    u.uWaveExag.value = this.waveExag;
    u.uChop.value = this.chop;
    u.uBase.value = (this.minElev - 12) * this.exag;
    this.invViewProj.multiplyMatrices(this.view.matrixWorld, this.view.projectionMatrixInverse);
    const tanHalf = Math.tan((this.view.fov * Math.PI) / 360);
    u.uPixelAngle.value = (2 * tanHalf) / Math.max(1, this.canvas.clientHeight);
    const offs = [u.uWaveOff.value, u.uWavePOff.value] as THREE.Vector2[][];
    [[u.uWave0, u.uWave1, u.uWave2], [u.uWaveP0, u.uWaveP1, u.uWaveP2]].forEach((slots, k) =>
      slots.forEach((s, i) => {
        const o = ((s.value as THREE.DataTexture).userData.off as [number, number] | undefined) ?? [0, 0];
        offs[k][i].set(o[0], o[1]);
      }));
    const sw = u.uSwell.value as THREE.Vector4[];
    const sd = u.uSwellDir.value as THREE.Vector2[];
    if (this.far) {
      // Explore: the eye's own height above what's under it.
      const below = this.groundAt(eye[0], eye[2]);
      const agl = eye[1] - Math.max(below ?? 0, this.level) * this.exag;
      this.waveFade = 1 - THREE.MathUtils.smoothstep(agl, Scene.WAVES_NEAR, Scene.WAVES_FAR);
    } else {
      const under = this.groundAt(this.camera.target[0], this.camera.target[2]);
      const agl = eye[1] - Math.max(under ?? 0, this.level) * this.exag;
      this.waveFade = 1 - THREE.MathUtils.smoothstep(agl, Scene.WAVES_MAX - 1500, Scene.WAVES_MAX);
    }
    // No waves: a flat sea needs only a coarse grid.
    u.uAerial.value = this.far ? 1 - this.waveFade : 0;
    const flat = this.waveFade <= 0;
    const wantGeom = flat ? this.flatWater : this.waterGeom;
    if (this.meshes.water.geometry !== wantGeom) {
      this.meshes.water.geometry = wantGeom;
      this.gridRows = flat ? FLAT_WATER : this.quality.waterGrid;
    }
    // The water grid, once the waves' reach this frame is known.
    const crest = this.swells.reduce((a, s) => a + (s ? 0.8 * s.h : 0), 0) * this.waveFade * this.waveExag * this.exag;
    const pitch = -Math.asin(THREE.MathUtils.clamp(this.view.getWorldDirection(this.tmpV).y, -1, 1));
    const bottom = gridBottom(pitch, tanHalf, eye[1] - this.level * this.exag, crest), span = 1.12 + bottom;
    // Water is opaque past 4 m of depth; the rest is for the deepest trough.
    const trough = this.swells.reduce((a, s) => a + (s ? 1.1 * s.h : 0), 0) * this.waveFade * this.waveExag;
    u.uSeaHide.value = this.meshes.water.visible ? 5 + trough : 0;
    u.uGridBottom.value = bottom;
    u.uGridAngle.value = (tanHalf * span) / this.gridRows;
    u.uGridAspect.value = ((this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight)) * 2.24) / span;
    for (let i = 0; i < 3; i++) {
      const s = this.swells[i];
      if (s && this.waveFade > 0) {
        sw[i].set(s.h * this.waveFade, s.period, (2 * Math.PI) / s.period, 1);
        sd[i].set(s.dir[0], s.dir[1]);
      } else sw[i].set(0, 10, 0.6, 0);
    }
    // Window tiles dissolve in and grow out of the ring under them over
    // TILE_FADE_S; the whole window blends in/out as the camera nears/leaves.
    const fades = u.uTileFade.value as number[];
    // Blends advance at most a 30 fps frame's worth per frame: a stall
    // pauses them instead of landing a big step in one frame.
    const bdt = Math.min(dt, 1 / 30);
    this.ease.step(bdt / Scene.TILE_FADE_S);
    // Tiles start growing once what they grow out of is drawn (rings + map).
    const canGrow = this.canGrow;
    for (let i = 0; i < 9; i++) {
      const g = this.tileLeaving[i] ? 0 : this.tileTarget[i];
      const d = this.tileDist(i, eye);
      const closing = Number.isFinite(this.tileD[i]) ? Math.max(0, this.tileD[i] - d) : 0;
      this.tileD[i] = d;
      if (g > this.tileProg[i]) {
        if (canGrow || this.tileProg[i] > 0) {
          // Distance-based: a tile near the eye dissolves in over TILE_FADE_S;
          // a far one over up to TILE_FADE_FAR_S, but coming closer advances
          // it too, so it sharpens as you approach rather than on a timer.
          const s = THREE.MathUtils.smoothstep(d, Scene.TILE_NEAR_M, Scene.TILE_FAR_M);
          const rate = 1 / (Scene.TILE_FADE_S + (Scene.TILE_FADE_FAR_S - Scene.TILE_FADE_S) * s);
          // Approach adds at most the near rate again, so a fast pass can't step the morph.
          const approach = Math.min(closing / Scene.TILE_APPROACH_M, bdt / Scene.TILE_FADE_S);
          this.tileProg[i] = Math.min(g, this.tileProg[i] + bdt * rate + approach);
        }
      } else this.tileProg[i] = this.tileLeaving[i] ? Math.max(0, this.tileProg[i] - bdt / Scene.TILE_FADE_S) : g;
    }
    if (this.far) {
      const [tx, , tz] = this.camera.target;
      const inside = tx >= 0 && tz >= 0 && tx <= this.extent[0] && tz <= this.extent[1];
      const want = this.camera.distance < Scene.NEAR_MAX && inside;
      this.winFade = want ? Math.min(1, this.winFade + bdt / Scene.TILE_FADE_S) : Math.max(0, this.winFade - bdt / Scene.TILE_FADE_S);
      this.nearOn = this.winFade > 0;
      for (const k of ['terrain', 'water'] as const) this.meshes[k].visible = this.nearOn && (k === 'water' || (!this.clip && !this.quadOn));
      if (this.labelBox) this.labelBox.style.display = this.nearOn ? '' : 'none';
    }
    for (let i = 0; i < 9; i++) fades[i] = this.tileProg[i] * (this.far ? this.winFade : 1);
    if (this.far) {
      const [tx, , tz] = this.camera.target;
      // The rings draw under window tiles that aren't in yet (see FarField).
      this.far.exag = this.exag;
      this.far.rise = this.rise;
      this.far.level = this.level;
      if (!this.quadOn) this.far.update(tx, tz, this.viewRange, this.nearOn, (...b) => this.inView(...b));
    }
    this.updateTree(eye);
    this.updateClip(eye);
    this.placeLabels();
    this.onRender?.();
    if (this.quadOn && this.quad && this.groundMap) {
      if (this.streaming) this.quad.cullHeightPass(this.groundMap.bounds);
      // Buildings and trees stand on the quadtree's triangles.
      if (this.viewRange < DETAIL_MAX) this.groundMap.update(`q|${this.quad.signature()}`, [this.quad.heightGroup]);
    } else if (this.groundMap && this.ringMap && this.far && this.heightWindow) {
      // Rings only, over the window: what its tiles grow out of. Then
      // everything, over the buildings: what they stand on.
      const tide = this.level.toFixed(2);
      if (this.nearOn) {
        this.ringMap.place(this.extent[0] / 2, this.extent[1] / 2, Math.max(this.extent[0], this.extent[1]) * 1.04);
        this.ringMap.update(`${this.far.prepareHeights(this.ringMap.bounds)}|${tide}`, [this.far.heightGroup]);
      }
      if (this.viewRange < DETAIL_MAX) {
        const ringSig = `${this.far.prepareHeights(this.groundMap.bounds)}|${tide}`;
        this.heightWindow.visible = this.nearOn;
        // The LOD surface shifts a little as the eye moves: redraw in steps.
        const c = this.clip;
        const lodSig = c ? `${Math.round(c.eye[0] / 8)},${Math.round(c.eye[1] / 8)},${Math.round(c.hEye / 16)}` : '';
        const terrain = `${ringSig}|${fades.map((f) => Math.round(f * Scene.MAP_STEPS)).join(',')}|${this.nearOn}|${this.elevVer}|${this.ease.signature(Scene.MAP_STEPS)}|${(u.uRMap.value as THREE.Vector3).toArray().join(',')}`;
        this.groundMap.update(`${terrain}|${lodSig}`, [this.far.heightGroup, this.heightWindow], terrain);
      }
    }
    if (this.nearOn) {
      const easing = this.ease.takeChanged();
      this.updateSoftElev(easing);
      this.updateElevGrad(easing?.rect);
      this.elevDirty = null;
    }
    this.camStill = this.lastView.equals(this.frustumM);
    this.lastView.copy(this.frustumM);
    this.renderShadows(eye);
    this.renderReflection(eye);
    this.post?.begin();
    this.renderer.render(this.scene, this.view);
    if (sk.rain > 0.01) {
      this.renderer.autoClear = false;
      this.renderer.render(this.rainScene, this.rainCam);
      this.renderer.autoClear = true;
    }
    this.post?.end();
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

  /** Where a screen point's ray meets the level plane at height y (world units), or null above the horizon. For the benches (scripts/). */
  rayToPlane(clientX: number, clientY: number, y: number): [number, number] | null {
    this.syncCamera();
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.view);
    const { origin: o, direction: d } = ray.ray;
    if (d.y > -1e-3) return null;
    const s = (y - o.y) / d.y;
    if (s < 0) return null;
    return [o.x + d.x * s, o.z + d.z * s];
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
    this.setFocus(null, String);
    this.labelBox?.remove();
    for (const d of this.disposables) d.dispose();
    this.ease.dispose();
    this.far?.dispose();
    this.quad?.dispose();
    this.post?.dispose();
    this.reflection?.dispose();
    this.shadow?.dispose();
    this.farShadow?.dispose();
    this.renderer.dispose();
  }
}
