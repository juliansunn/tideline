// The small things on a street, where they really are: stop signs, traffic
// lights, hydrants, benches and bins mapped in OpenStreetMap, from Overture's
// "infrastructure" points. Only round the car (groundRide.ts): from the air
// they're under a pixel. Models are a few plain shapes each, made here.

import * as THREE from 'three';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { overtureBase, BASE_Z } from './overture';
import { COMMON } from './shaders';
import type { RoadIndex } from './roadIndex';
import type { Scene } from './scene';

const KINDS = ['stop', 'signal', 'hydrant', 'bench', 'bin'] as const;
type Kind = (typeof KINDS)[number];
const CLASS: Record<string, Kind> = { stop: 'stop', traffic_signals: 'signal', fire_hydrant: 'hydrant', bench: 'bench', waste_basket: 'bin' };
/** Drawn this near (m), at most this many of a kind; picked again after moving this far, or this often (s: the ground under them sharpens). */
const FAR = 260, MAX = 400, REPICK_M = 25, REPICK_S = 2;
type Spot = { lon: number; lat: number; kind: Kind };

const lonOf = (x: number) => (x / 2 ** BASE_Z) * 360 - 180;
const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** BASE_Z))) * 180) / Math.PI;
const tileX = (lon: number) => ((lon + 180) / 360) * 2 ** BASE_Z;
const tileY = (lat: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** BASE_Z; };

/** The street things of one tile. */
export function spotsOf(data: ArrayBuffer, x: number, y: number): Spot[] {
  const L = new VectorTile(new PbfReader(new Uint8Array(data))).layers.infrastructure, out: Spot[] = [];
  for (let i = 0; i < (L?.length ?? 0); i++) {
    const f = L.feature(i), kind = f.type === 1 ? CLASS[String(f.properties.class)] : undefined;
    if (!kind) continue;
    const p = f.loadGeometry()[0]?.[0];
    if (!p || p.x < 0 || p.y < 0 || p.x >= L.extent || p.y >= L.extent) continue; // (the edge's are the neighbour's too)
    out.push({ kind, lon: lonOf(x + p.x / L.extent), lat: latOf(y + p.y / L.extent) });
  }
  return out;
}

// --- models: base at the origin, facing +z ---
const paint = (g: THREE.BufferGeometry, hex: string, x = 0, y = 0, z = 0) => {
  const q = g.index ? g.toNonIndexed() : g, c = new THREE.Color(hex), n = q.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(col, i * 3);
  q.setAttribute('color', new THREE.BufferAttribute(col, 3));
  q.deleteAttribute('uv');
  return q.translate(x, y, z);
};
const cyl = (r: number, h: number, n = 10, top = r) => new THREE.CylinderGeometry(top, r, h, n).translate(0, h / 2, 0);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const plate = (r: number, d: number) => new THREE.CylinderGeometry(r, r, d, 8).rotateY(Math.PI / 8).rotateX(Math.PI / 2);
const STEEL = '#8b9094', WOOD = '#7d5a3a';
const MODELS: Record<Kind, () => THREE.BufferGeometry[]> = {
  stop: () => [
    paint(cyl(0.035, 2.9, 6), STEEL), paint(plate(0.4, 0.02), '#f2f2ee', 0, 2.5, 0.05), paint(plate(0.37, 0.03), '#b3131b', 0, 2.5, 0.075),
    // STOP, in blocks: it reads as lettering from the road.
    ...[-0.21, -0.07, 0.07, 0.21].map((x) => paint(box(0.085, 0.19, 0.01), '#f2f2ee', x, 2.5, 0.105)),
    ...[-0.21, 0.07, 0.21].map((x) => paint(box(0.035, 0.1, 0.012), '#b3131b', x, 2.5, 0.12)),
  ],
  signal: () => [
    paint(cyl(0.11, 6, 10, 0.08), '#5c6166'), paint(box(4.6, 0.12, 0.12), '#5c6166', -2.2, 5.8, 0),
    ...[-4.2, -0.05].flatMap((x, i) => {
      const y = i ? 3.3 : 5.45, z = i ? 0.25 : 0.12;
      return [paint(box(0.42, 1.15, 0.26), '#22262a', x, y, z), ...(['#d8261c', '#4a3a10', '#123d22'] as const).map((c, k) => paint(new THREE.CircleGeometry(0.13, 12), c, x, y + 0.36 - k * 0.36, z + 0.135))];
    }),
  ],
  hydrant: () => [
    paint(cyl(0.17, 0.06), '#c9a21a'), paint(cyl(0.115, 0.6), '#c9a21a'), paint(new THREE.SphereGeometry(0.125, 10, 6), '#c9a21a', 0, 0.6, 0),
    paint(cyl(0.035, 0.09, 6), '#a8861a', 0, 0.7, 0), paint(box(0.38, 0.11, 0.11), '#a8861a', 0, 0.44, 0), paint(box(0.13, 0.13, 0.2), '#a8861a', 0, 0.42, 0.08),
  ],
  bench: () => [
    ...[-0.13, 0.02, 0.17].map((z) => paint(box(1.7, 0.04, 0.12), WOOD, 0, 0.45, z)), ...[0.62, 0.78].map((y) => paint(box(1.7, 0.12, 0.04), WOOD, 0, y, -0.24)),
    ...[-0.7, 0.7].flatMap((x) => [paint(box(0.06, 0.45, 0.4), '#33373a', x, 0.22, 0.02), paint(box(0.06, 0.5, 0.05), '#33373a', x, 0.65, -0.21)]),
  ],
  bin: () => [paint(cyl(0.24, 0.85, 12, 0.28), '#2f4a3c'), paint(cyl(0.3, 0.07, 12), '#22262a', 0, 0.85, 0)],
};

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in vec3 color;
in mat4 instanceMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
void main() {
  vec4 w = instanceMatrix * vec4(position, 1.0);
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = mat3(instanceMatrix) * normal;
  vCol = color;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  float sh = dot(n, uSun) > 0.0 ? sunShadow(vPos, n) : 1.0;
  // (Colours are linear; what's drawn is close to display values, as the cars are.)
  vec3 col = pow(vCol, vec3(0.6)) * 0.85 * (uAmbient * (0.75 + 0.35 * n.y) + uSunColor * max(dot(n, uSun), 0.0) * sh);
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), 1.0);
}`;

export class StreetProps {
  private mat: THREE.RawShaderMaterial;
  private meshes: Record<Kind, THREE.InstancedMesh>;
  private group = new THREE.Group();
  private tiles = new Map<string, Spot[] | null>();
  private retryAt = 0;
  private at: { x: number; z: number; t: number } | null = null;
  private disposed = false;

  constructor(private scene: Scene) {
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, uniforms: { ...scene.shared } });
    this.meshes = Object.fromEntries(KINDS.map((k) => {
      const m = new THREE.InstancedMesh(mergeGeometries(MODELS[k]())!, this.mat, MAX);
      m.count = 0;
      m.frustumCulled = false;
      m.matrixAutoUpdate = false;
      this.group.add(m);
      return [k, m];
    })) as unknown as Record<Kind, THREE.InstancedMesh>;
    this.group.visible = false;
    scene.layers.add(this.group);
  }

  get counts() { return Object.fromEntries(KINDS.map((k) => [k, this.meshes[k].count])); }

  hide() { this.group.visible = false; this.at = null; }

  update(lon: number, lat: number, roads: RoadIndex) {
    this.group.visible = true;
    const far = this.scene.farField!, [x, z] = far.toLocal(lon, lat), now = performance.now() / 1000;
    const reach = FAR / (111320 * Math.cos((lat * Math.PI) / 180)), tx = tileX(lon), ty = tileY(lat), dt = (tileX(lon + reach) - tx);
    for (let i = Math.floor(tx - dt); i <= Math.floor(tx + dt); i++) for (let j = Math.floor(ty - dt); j <= Math.floor(ty + dt); j++) {
      const key = `${i}/${j}`;
      if (this.tiles.has(key) || now < this.retryAt) continue;
      this.tiles.set(key, null);
      overtureBase(i, j).then((d) => { this.tiles.set(key, d ? spotsOf(d, i, j) : []); this.at = null; })
        .catch(() => { this.tiles.delete(key); this.retryAt = performance.now() / 1000 + 30; });
    }
    if (this.at && Math.hypot(x - this.at.x, z - this.at.z) < REPICK_M && now - this.at.t < REPICK_S) return;
    this.at = { x, z, t: now };
    if (!this.disposed) this.place(x, z, roads);
  }

  private place(cx: number, cz: number, roads: RoadIndex) {
    const s = this.scene, far = s.farField!, m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    for (const k of KINDS) this.meshes[k].count = 0;
    for (const list of this.tiles.values()) for (const p of list ?? []) {
      let [x, z] = far.toLocal(p.lon, p.lat);
      if (Math.abs(x - cx) > FAR || Math.abs(z - cz) > FAR) continue;
      const mesh = this.meshes[p.kind];
      if (mesh.count >= MAX) continue;
      const near = roads.near(x, z, 30), r = near[0];
      let yaw = 0;
      if (p.kind === 'stop' || p.kind === 'signal') {
        // Mapped on the road's own line: it belongs at the kerb, on the right
        // of whoever is coming up to the junction, facing them.
        if (!r || r.d > r.half + 6) continue;
        let { hx, hz } = r;
        const cross = near.find((o) => Math.abs(o.hx * hx + o.hz * hz) < 0.8);
        if (cross && (cross.x - x) * hx + (cross.z - z) * hz < 0) { hx = -hx; hz = -hz; }
        x = r.x - hz * (r.half + 0.9); z = r.z + hx * (r.half + 0.9);
        yaw = Math.atan2(-hx, -hz);
      } else if (r) {
        // At the kerb side of the pavement, facing the road; never standing in it.
        const dx = r.x - x, dz = r.z - z, d = Math.hypot(dx, dz) || 1;
        yaw = Math.atan2(dx, dz);
        if (r.d < r.half + 0.5) { x = r.x - (dx / d) * (r.half + 0.6); z = r.z - (dz / d) * (r.half + 0.6); }
      }
      const g = s.groundAt(x, z);
      if (g === null || g < s.level) continue;
      m.compose(v.set(x, g * s.exag, z), q.setFromAxisAngle(up, yaw), one);
      mesh.setMatrixAt(mesh.count++, m);
    }
    for (const k of KINDS) this.meshes[k].instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    this.group.removeFromParent();
    for (const k of KINDS) { this.meshes[k].geometry.dispose(); this.meshes[k].dispose(); }
    this.mat.dispose();
  }
}
