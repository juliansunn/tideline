// Static placements come from the detail worker. Only the pontoons need
// their own mesh; berthed and swinging boats share the instanced GLB fleet.
import * as THREE from 'three';
import { COMMON } from '../shaders';
import type { Scene } from '../scene';
import type { Detail } from '../detail';
import { BOAT_STRIDE, BOAT_TYPES, PONTOON_FREEBOARD, PONTOON_STRIDE } from './placement';
import { BoatFleet, boatDetail, loadBoatModels, type BoatInstance } from './models';
import type { Vessel } from './wakes';

const MAX_BOATS = 20000, MAX_PONTOONS = 20000;
/** Boats this far from the eye (m) at the top rung; less as the governor thins trees (thinD 900 → 500). */
const BOAT_FAR = 7000;
/** Re-pick the drawn instances when the view's centre moves this far (m). */
const REPICK_M = 400;

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in mat4 instanceMatrix;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uLevel;
out vec3 vPos;
out vec3 vN;
void main() {
  vec4 w = instanceMatrix * vec4(position, 1.0);
  w.y += uLevel * uExag;
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = normalize(mat3(instanceMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  float lambert = max(dot(n, uSun), 0.0);
  vec3 V = normalize(uEye - vPos);
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 30.0) * 0.35;
  vec3 col = vec3(0.52, 0.5, 0.46) * (uAmbient * (0.75 + 0.35 * n.y) + uSunColor * lambert) + uSunColor * spec;
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), 1.0);
}`;

/** Shortest turn across north, with a roughly two-minute settling time. */
export function mooringHeading(current: number, wind: THREE.Vector2, dt: number) {
  if (wind.lengthSq() <= 0.25) return current;
  const target = Math.atan2(-wind.x, wind.y);
  if (!Number.isFinite(current)) return target;
  const d = target - current;
  return current + Math.atan2(Math.sin(d), Math.cos(d)) * (1 - Math.exp(-dt / 40));
}

/** Placement uses a compact type index and a fractional seed. */
export function placedBoat(boats: Float32Array, i: number, x: number, z: number): BoatInstance {
  const type = BOAT_TYPES[boats[i + 4]], length = boats[i + 3];
  return { x, z, heading: boats[i + 2], length, swing: !!boats[i + 6],
    type: type === 'skiff' ? (length < 5 ? 'dinghy' : 'runabout') : type,
    seed: Math.floor(boats[i + 5] * 0x100000000) };
}

type BoatTile = ReturnType<Detail['boatTiles']>[number];

export class MooredBoats {
  enabled = true;
  private berthed?: BoatFleet;
  private underway?: BoatFleet;
  private disposed = false;
  private heading = NaN;
  private lastTime = 0;
  private moving: Vessel[] = [];
  private pontoons: THREE.InstancedMesh;
  private mat: THREE.RawShaderMaterial;
  /** What the instances were last written for. */
  private sig = '';
  /** Every boat in its slip round the view, and the slips (by seed) whose boat is out with harbour traffic (#94). */
  private placed: BoatInstance[] = [];
  private away = new Set<number>();
  private awayDirty = false;
  private awayAt = 0;
  /** Bumped when the boats round the view are re-picked. */
  slipsVersion = 0;
  get slips(): readonly BoatInstance[] { return this.placed; }
  /** Boats out of their slips (by seed): left out of the berthed fleet until they're back. */
  setAway(seeds: readonly number[]) { this.away = new Set(seeds); this.awayDirty = true; }
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private scene: Scene, private detail: Detail) {
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, uniforms: { ...scene.shared, uLevel: { value: 0 } } });
    this.pontoons = new THREE.InstancedMesh(new THREE.BoxGeometry(), this.mat, MAX_PONTOONS);
    this.pontoons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pontoons.count = 0;
    this.pontoons.visible = false;
    this.pontoons.frustumCulled = false;
    scene.warm(this.pontoons);
    scene.layers.add(this.pontoons);
    void loadBoatModels().then(models => {
      if (this.disposed) return;
      this.berthed = new BoatFleet(models, scene.shared);
      this.underway = new BoatFleet(models, scene.shared);
      // Both fleets share shader sources. Link once before the first arrivals.
      scene.warm(new THREE.Mesh(new THREE.BufferGeometry(), [this.berthed.material, this.berthed.depth]));
      scene.layers.add(this.berthed, this.underway);
      this.sig = '';
    }).catch(err => console.warn('Boat models unavailable', err));
  }

  get counts() { return { boats: this.berthed?.stats.drawn ?? 0, pontoons: this.pontoons.count }; }

  /** Include independent simulation fleets even when there is no live feed. */
  updateWakes(rung: number, time: number) {
    const sc = this.scene;
    const moving = this.moving;
    moving.length = 0;
    for (const layer of sc.layers.children) {
      if (!(layer instanceof BoatFleet) || !layer.visible || layer === this.berthed) continue;
      if (layer === this.underway) {
        for (const b of layer.instances) if (b.speed) moving.push(b as Vessel);
      } else sc.wakes.track(layer.instances, time, moving, layer);
    }
    sc.wakes.update(moving, sc.shared.uEye.value as THREE.Vector3, boatDetail(rung));
  }

  update(rung: number, vessels: Vessel[] = []) {
    const sc = this.scene, eye = sc.shared.uEye.value as THREE.Vector3;
    const far = BOAT_FAR * Math.min(1, Math.max(0.5, sc.thinD / 900));
    const on = this.enabled && eye.y - sc.level * sc.exag < far;
    this.mat.uniforms.uLevel.value = sc.level;
    this.pontoons.visible = on && this.pontoons.count > 0;
    const detail = boatDetail(rung);
    const px = sc.viewCamera.fov * Math.PI / 180 / Math.max(1, sc.cssH);
    const draw = (fleet: BoatFleet) => {
      fleet.level = sc.level;
      fleet.exag = sc.exag;
      fleet.detail = detail;
      fleet.update(sc.viewCamera, px);
    };
    const { berthed, underway } = this;
    if (underway) {
      underway.visible = vessels.length > 0;
      if (underway.visible) {
        underway.maxDistance = 160_000;
        underway.move(vessels);
        draw(underway);
      }
    }
    if (berthed) berthed.visible = on;
    if (!on) return;
    const list = this.detail.boatTiles();
    const cx = Math.round(eye.x / REPICK_M), cz = Math.round(eye.z / REPICK_M);
    const sig = `${list.map(t => `${t.key}:${t.ox.toFixed(1)},${t.oz.toFixed(1)}`).join('|')}|${cx},${cz}|${Math.round(far)}|${sc.rise < 0 ? sc.maskVersion : -1}`;
    if (sig !== this.sig) {
      this.sig = sig;
      this.write(list, eye, far);
    }
    // Slips emptied or filled since: at most a few times a second (scrubbing the timeline moves many).
    if (berthed && this.awayDirty && performance.now() - this.awayAt > 250) {
      this.awayDirty = false;
      this.awayAt = performance.now();
      berthed.set(this.placed.filter(b => !this.away.has(b.seed)));
    }
    if (berthed) {
      const time = sc.shared.uTime.value as number;
      this.heading = mooringHeading(this.heading, sc.shared.uWind.value as THREE.Vector2, Math.max(0, time - this.lastTime));
      this.lastTime = time;
      berthed.material.uniforms.uMoorHeading.value = this.heading || 0;
      berthed.maxDistance = far;
      draw(berthed);
    }
  }

  private write(list: BoatTile[], eye: THREE.Vector3, far: number) {
    const instances: BoatInstance[] = [];
    let np = 0;
    const R2 = (far + REPICK_M) ** 2;
    const { m, q, v, s, up } = this;
    for (const t of list) {
      const { boats, pontoons } = t.boats;
      for (let i = 0; i < pontoons.length; i += PONTOON_STRIDE) {
        if (np >= MAX_PONTOONS) break;
        const x = t.ox + pontoons[i] * t.kx, z = t.oz + pontoons[i + 1] * t.kz;
        if ((x - eye.x) ** 2 + (z - eye.z) ** 2 > R2 || (this.scene.rise < 0 && !this.scene.seaAt(x, z))) continue;
        q.setFromAxisAngle(up, -pontoons[i + 2]);
        m.compose(v.set(x, PONTOON_FREEBOARD - 0.5, z), q, s.set(pontoons[i + 4], 1, pontoons[i + 3]));
        m.toArray(this.pontoons.instanceMatrix.array, np * 16);
        np++;
      }
      for (let i = 0; i < boats.length; i += BOAT_STRIDE) {
        const x = t.ox + boats[i] * t.kx, z = t.oz + boats[i + 1] * t.kz;
        if ((x - eye.x) ** 2 + (z - eye.z) ** 2 > R2 || (this.scene.rise < 0 && !this.scene.seaAt(x, z))) continue;
        if (instances.length >= MAX_BOATS) break;
        instances.push(placedBoat(boats, i, x, z));
      }
    }
    this.placed = instances;
    this.slipsVersion++;
    if (this.berthed) this.awayDirty = false;
    this.berthed?.set(instances.filter(b => !this.away.has(b.seed)));
    this.pontoons.count = np;
    this.pontoons.visible = np > 0;
    const attr = this.pontoons.instanceMatrix;
    attr.clearUpdateRanges();
    if (np) { attr.addUpdateRange(0, np * 16); attr.needsUpdate = true; }
  }

  dispose() {
    this.disposed = true;
    this.berthed?.dispose();
    this.underway?.dispose();
    this.pontoons.removeFromParent();
    this.pontoons.geometry.dispose();
    this.pontoons.dispose();
    this.mat.dispose();
  }
}
