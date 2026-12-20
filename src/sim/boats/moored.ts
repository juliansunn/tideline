// The moored boats layer (issue #73): the boats placed in each detail tile
// (placement.ts, in the tile worker) drawn instanced, and the marinas'
// floating pontoons with them. Boats and pontoons float: they're drawn at the
// water's level (the tide, surge and any sea level what-if), so at a floating
// dock both rise and fall with the tide; fixed piers (detailBuild.ts) don't.
// Boats on moorings swing to head into the wind.
//
// PLACEHOLDER HULLS: the real boat models are #74 (src/sim/boats/models.ts),
// which takes the same instances ({x, z, heading, length, type, seed}); on
// merge, hullGeometry() below gives way to its meshes.
//
// Cost: one instanced draw per boat type and one for the pontoons; instances
// are rewritten only when the tiles, the wind's quarter or the view's area
// change, never per frame (the tide is a uniform). Drawn out to a distance
// that follows the quality governor's tree distance (scene.thinD): no
// setting of its own.

import * as THREE from 'three';
import { COMMON } from '../shaders';
import type { Scene } from '../scene';
import type { Detail } from '../detail';
import { BOAT_STRIDE, BOAT_TYPES, PONTOON_FREEBOARD, PONTOON_STRIDE } from './placement';

const MAX_BOATS = 20000, MAX_PONTOONS = 20000;
/** Boats this far from the eye (m) at the top rung; less as the governor thins trees (thinD 900 → 500). */
const BOAT_FAR = 7000;
/** Re-pick the drawn instances when the view's centre moves this far (m). */
const REPICK_M = 400;

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in vec3 color;
in float paint;
in mat4 instanceMatrix;
in vec3 instanceColor;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uLevel;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
void main() {
  vec4 w = instanceMatrix * vec4(position, 1.0);
  w.y += uLevel * uExag;
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = normalize(mat3(instanceMatrix) * normal);
  vCol = mix(color, instanceColor, paint);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  float lambert = max(dot(n, uSun), 0.0);
  vec3 V = normalize(uEye - vPos);
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 30.0) * 0.35;
  vec3 col = vCol * (uAmbient * (0.75 + 0.35 * n.y) + uSunColor * lambert) + uSunColor * spec;
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), 1.0);
}`;

type RGB = [number, number, number];
/** Parts: a convex outline (x, z points, bow toward -z) extruded from y0 to y1, coloured (null: the instance's paint). */
type Part = { outline: Array<[number, number]>; y0: number; y1: number; c: RGB | null };
function solid(parts: Part[]) {
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], paint: number[] = [];
  const tri = (a: number[], b: number[], c: number[], n: number[], k: RGB | null) => {
    for (const v of [a, b, c]) { pos.push(v[0], v[1], v[2]); nrm.push(n[0], n[1], n[2]); col.push(...(k ?? [1, 1, 1])); paint.push(k ? 0 : 1); }
  };
  for (const { outline: o, y0, y1, c } of parts) {
    const n = o.length;
    for (let i = 0; i < n; i++) {
      const [ax, az] = o[i], [bx, bz] = o[(i + 1) % n];
      const ex = bx - ax, ez = bz - az, l = Math.hypot(ex, ez) || 1;
      // Outward normal of a clockwise-from-above outline (x east, z south).
      const nx = ez / l, nz = -ex / l;
      tri([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [nx, 0, nz], c);
      tri([ax, y0, az], [bx, y1, bz], [ax, y1, az], [nx, 0, nz], c);
    }
    for (let i = 1; i + 1 < n; i++) {
      tri([o[0][0], y1, o[0][1]], [o[i + 1][0], y1, o[i + 1][1]], [o[i][0], y1, o[i][1]], [0, 1, 0], c);
      tri([o[0][0], y0, o[0][1]], [o[i][0], y0, o[i][1]], [o[i + 1][0], y0, o[i + 1][1]], [0, -1, 0], c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('paint', new THREE.Float32BufferAttribute(paint, 1));
  return g;
}
/** A box as a Part outline: half-width, z from, z to. */
const rect = (hw: number, z0: number, z1: number): Array<[number, number]> => [[-hw, z0], [hw, z0], [hw, z1], [-hw, z1]];
/** A hull's plan, 1 long (bow at z = -0.5), half-beam b. */
const hullPlan = (b: number): Array<[number, number]> => [[0, -0.5], [b * 0.75, -0.3], [b, -0.05], [b * 0.92, 0.5], [-b * 0.92, 0.5], [-b, -0.05], [-b * 0.75, -0.3]];
const WHITE: RGB = [0.86, 0.87, 0.86], GLASS: RGB = [0.05, 0.06, 0.08], MAST: RGB = [0.78, 0.78, 0.76], DARK: RGB = [0.12, 0.12, 0.13];
/** Placeholder hulls by type (1 m long: scaled by the boat's length). Waterline at y = 0. */
function hullGeometry(type: (typeof BOAT_TYPES)[number]) {
  switch (type) {
    case 'sail': return solid([
      { outline: hullPlan(0.155), y0: -0.05, y1: 0.09, c: null },
      { outline: rect(0.09, -0.08, 0.22), y0: 0.09, y1: 0.14, c: WHITE },
      { outline: rect(0.006, -0.11, -0.098), y0: 0.09, y1: 1.35, c: MAST },
      { outline: rect(0.004, -0.098, 0.25), y0: 0.24, y1: 0.255, c: MAST }, // boom
    ]);
    case 'motor': return solid([
      { outline: hullPlan(0.175), y0: -0.05, y1: 0.12, c: null },
      { outline: rect(0.13, -0.12, 0.3), y0: 0.12, y1: 0.22, c: WHITE },
      { outline: rect(0.125, -0.1, 0.0), y0: 0.14, y1: 0.205, c: GLASS },
      { outline: rect(0.1, -0.02, 0.22), y0: 0.22, y1: 0.28, c: WHITE }, // flybridge
    ]);
    case 'fishing': return solid([
      { outline: hullPlan(0.18), y0: -0.06, y1: 0.12, c: null },
      { outline: rect(0.12, -0.3, -0.05), y0: 0.12, y1: 0.26, c: WHITE },
      { outline: rect(0.118, -0.3, -0.28), y0: 0.17, y1: 0.24, c: GLASS },
      { outline: rect(0.006, -0.02, 0.0), y0: 0.26, y1: 0.6, c: DARK }, // mast
    ]);
    default: return solid([
      { outline: hullPlan(0.19), y0: -0.04, y1: 0.07, c: null },
      { outline: rect(0.05, 0.38, 0.47), y0: 0.07, y1: 0.12, c: DARK }, // outboard
    ]);
  }
}
/** Hull paint: mostly white, some navy, blue, green, red, cream (by seed). */
const PAINT: Array<[number, RGB]> = [[0.62, [0.9, 0.9, 0.89]], [0.72, [0.08, 0.13, 0.27]], [0.8, [0.17, 0.32, 0.55]], [0.86, [0.12, 0.3, 0.22]], [0.91, [0.55, 0.12, 0.1]], [1, [0.85, 0.8, 0.66]]];
const PONTOON: RGB = [0.52, 0.5, 0.46];

type BoatTile = ReturnType<Detail['boatTiles']>[number];

export class MooredBoats {
  enabled = true;
  private hulls: THREE.InstancedMesh[];
  private pontoons: THREE.InstancedMesh;
  private mat: THREE.RawShaderMaterial;
  /** What the instances were last written for. */
  private sig = '';
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private c = new THREE.Color();

  constructor(private scene: Scene, private detail: Detail) {
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, uniforms: { ...scene.shared, uLevel: { value: 0 } } });
    this.hulls = BOAT_TYPES.map((t) => this.mesh(hullGeometry(t), MAX_BOATS));
    this.pontoons = this.mesh(solid([{ outline: rect(0.5, -0.5, 0.5), y0: -0.6, y1: 0.4, c: null }]), MAX_PONTOONS);
  }
  private mesh(g: THREE.BufferGeometry, n: number) {
    const m = new THREE.InstancedMesh(g, this.mat, n);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    m.count = 0;
    m.frustumCulled = false;
    this.scene.layers.add(m);
    return m;
  }

  /** Counts as drawn (benches, debugging). */
  get counts() { return { boats: this.hulls.reduce((s, h) => s + h.count, 0), pontoons: this.pontoons.count }; }

  update() {
    const sc = this.scene;
    const eye = sc.shared.uEye.value as THREE.Vector3;
    // The water's level as drawn (tide, surge, any rise): the boats ride it.
    this.mat.uniforms.uLevel.value = sc.level;
    const far = BOAT_FAR * Math.min(1, Math.max(0.5, sc.thinD / 900));
    const height = eye.y - sc.level * sc.exag;
    const on = this.enabled && height < far;
    for (const h of this.hulls) h.visible = on;
    this.pontoons.visible = on;
    if (!on) return;
    const list = this.detail.boatTiles();
    const wind = sc.shared.uWind.value as THREE.Vector2;
    // Head to wind: the bow points where the wind comes from (uWind blows toward). Calm: they lie as they will.
    const windH = wind.lengthSq() > 0.25 ? Math.atan2(-wind.x, wind.y) : 0;
    const cx = Math.round(eye.x / REPICK_M), cz = Math.round(eye.z / REPICK_M);
    const sig = `${list.map((t) => `${t.key}:${t.ox.toFixed(1)},${t.oz.toFixed(1)}`).join('|')}|${cx},${cz}|${Math.round(windH * 18 / Math.PI)}|${Math.round(far)}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.write(list, eye, far, windH);
  }

  private write(list: BoatTile[], eye: THREE.Vector3, far: number, windH: number) {
    const n = new Array(this.hulls.length).fill(0);
    let np = 0;
    const R2 = (far + REPICK_M) ** 2;
    const { m, q, v, s, up, c } = this;
    for (const t of list) {
      const { boats, pontoons } = t.boats;
      for (let i = 0; i < pontoons.length; i += PONTOON_STRIDE) {
        if (np >= MAX_PONTOONS) break;
        const x = t.ox + pontoons[i] * t.kx, z = t.oz + pontoons[i + 1] * t.kz;
        if ((x - eye.x) ** 2 + (z - eye.z) ** 2 > R2) continue;
        q.setFromAxisAngle(up, -pontoons[i + 2]);
        m.compose(v.set(x, PONTOON_FREEBOARD - 0.4, z), q, s.set(pontoons[i + 4], 1, pontoons[i + 3]));
        m.toArray(this.pontoons.instanceMatrix.array, np * 16);
        c.setRGB(...PONTOON).toArray(this.pontoons.instanceColor!.array, np * 3);
        np++;
      }
      for (let i = 0; i < boats.length; i += BOAT_STRIDE) {
        const x = t.ox + boats[i] * t.kx, z = t.oz + boats[i + 1] * t.kz;
        if ((x - eye.x) ** 2 + (z - eye.z) ** 2 > R2) continue;
        const type = boats[i + 4], mesh = this.hulls[type];
        if (!mesh || n[type] >= MAX_BOATS) continue;
        const heading = boats[i + 6] ? windH + boats[i + 2] : boats[i + 2], L = boats[i + 3], seed = boats[i + 5];
        // heading: clockwise from north (-z); three's rotation about y is anticlockwise from above.
        q.setFromAxisAngle(up, -heading);
        m.compose(v.set(x, 0, z), q, s.set(L, L, L));
        m.toArray(mesh.instanceMatrix.array, n[type] * 16);
        const paint = type === 3 ? ([0.62, 0.64, 0.6] as RGB) : PAINT.find(([p]) => seed < p)![1];
        c.setRGB(...paint).toArray(mesh.instanceColor!.array, n[type] * 3);
        n[type]++;
      }
    }
    this.hulls.forEach((h, k) => { h.count = n[k]; h.instanceMatrix.needsUpdate = true; h.instanceColor!.needsUpdate = true; });
    this.pontoons.count = np;
    this.pontoons.instanceMatrix.needsUpdate = true;
    this.pontoons.instanceColor!.needsUpdate = true;
  }

  dispose() {
    for (const h of [...this.hulls, this.pontoons]) { this.scene.layers.remove(h); h.geometry.dispose(); h.dispose(); }
    this.mat.dispose();
  }
}
