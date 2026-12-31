// Driving and boating: the car and the boat out in the world (rideModel.ts is
// how they move). Here: the keys, what's underneath (road, bridge, wharf, open
// ground, water and how deep it is), what's in the way, and the camera.
//
// Position is kept in lon/lat, as the aircraft's is, so it stays put when the
// detailed window re-centres. Heights are as drawn (terrain × exaggeration),
// which eases to true scale while riding (Scene.grounded).

import * as THREE from 'three';
import type { Scene } from './scene';
import type { Detail } from './detail';
import type { Cars, PlayerCar } from './cars';
import { BoatFleet, boatDetail, loadBoatModels } from './boats/models';
import { BoatModel, CarModel, G, type Controls } from './rideModel';
import { RoadIndex, type RoadHit } from './roadIndex';
import { Spray } from './spray';
import { StreetProps } from './streetProps';
import { GroundCover } from './groundCover';
import { NearTrees } from './nearTrees';

export type RideKind = 'car' | 'boat';
export type RideState = {
  kind: RideKind;
  /** looking: waiting for the roads (or the water) here to load; none: there aren't any */
  phase: 'looking' | 'none' | 'riding';
  mph: number; knots: number;
  /** car: on a road, off it, on a bridge; boat: under way or aground */
  on: 'road' | 'ground' | 'bridge' | 'pier' | 'water' | 'aground';
  depthFt: number | null;
  /** in the water, about to be put back on the road */
  sunk: boolean;
  view: 'chase' | 'driver';
};

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyC', 'KeyX']);
/** Half the car's track and wheelbase, and its bumpers (m). */
const TRACK = 0.8, AXLE = 1.35, NOSE = 2.2, FLANK = 0.9;
/** Ground this much higher than the wheels is a step up onto something, not the road going up (m). */
const STEP_UP = 1.3;
/** Deeper than this (m) and the car is in the sea. */
const WADE = 0.7, SUNK_S = 1.8;
const BOAT_LEN = 8.5, DRAFT = 0.6;
const CAM = { car: 8.5, boat: 19 };
/** How long to look for a road or water before saying there's none (s). */
const LOOK_S = 25;
const SEED = 0x5eab0a7;

export class GroundRide {
  active = false;
  view: 'chase' | 'driver' = 'chase';
  /** On-screen controls, added to the keys. */
  stick = { throttle: 0, steer: 0 };
  readonly spray: Spray;
  readonly props: StreetProps;
  readonly cover: GroundCover;
  readonly trees: NearTrees;
  private kind: RideKind = 'car';
  private phase: RideState['phase'] = 'looking';
  private looked = 0;
  private car = new CarModel();
  private boat = new BoatModel();
  private index = new RoadIndex();
  private indexAt = 0;
  private lon = 0;
  private lat = 0;
  /** Drawn height of the wheels, or the water; its rate; and as eased for the eye. */
  private y = 0;
  private vy = 0;
  private bodyY = 0;
  private pitch = 0;
  private roll = 0;
  private exagSeen = 0;
  private on: RideState['on'] = 'road';
  private depth: number | null = null;
  private sunkT = -1;
  private safe: { lon: number; lat: number; yaw: number } | null = null;
  private bump = 0;
  private keys = new Set<string>();
  private abort = new AbortController();
  private camYaw = 0;
  private camPitch = 0.2;
  private camD = 0;
  /** how far back they asked the camera to be, and how far it was left (nearer where a wall's in the way) */
  private want = 0;
  private shown = 0;
  private prevDistance = 0;
  private fleet: BoatFleet | null = null;
  private disposed = false;
  private me: PlayerCar = { m: new THREE.Matrix4(), kind: 'suv', color: new THREE.Color('#c8102e'), vx: 0, vz: 0, braking: false, seen: true };
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);

  constructor(private scene: Scene, private detail: Detail, private cars: Cars) {
    this.spray = new Spray(scene);
    this.props = new StreetProps(scene);
    this.cover = new GroundCover(scene);
    this.trees = new NearTrees(scene, this.detail);
    void loadBoatModels().then((models) => {
      if (this.disposed) return;
      this.fleet = new BoatFleet(models, scene.shared);
      this.fleet.visible = false;
      scene.layers.add(this.fleet); // (its wake comes with it: MooredBoats.updateWakes)
    }).catch(() => {});
  }

  private get model() { return this.kind === 'car' ? this.car : this.boat; }

  /** Get in: at the nearest road, or the nearest water, to where the view is. */
  start(kind: RideKind) {
    const s = this.scene, far = s.farField;
    if (!far) return;
    const cam = s.camera, again = this.active;
    this.kind = kind;
    if (!again) {
      [this.lon, this.lat] = far.lonLat(cam.target[0], cam.target[2]);
      this.prevDistance = cam.distance;
      const o = { signal: this.abort.signal };
      window.addEventListener('keydown', this.down, o);
      window.addEventListener('keyup', this.up, o);
      window.addEventListener('blur', () => this.keys.clear(), o);
    }
    this.active = s.flying = s.grounded = true;
    this.phase = 'looking';
    this.looked = 0;
    this.sunkT = -1;
    this.safe = null;
    this.car.halt();
    this.boat.halt();
    this.model.yaw = cam.yaw;
    this.camYaw = cam.yaw;
    this.exagSeen = s.exag;
    Object.assign(s.flyLook, { yaw: 0, pitch: 0, held: false });
    s.rig.cancelMove();
    s.rig.easeFromHere(1600);
    // Roads and buildings load below 5 km: wait for them from low over the spot.
    cam.distance = Math.min(cam.distance, 900);
  }

  stop() {
    if (!this.active) return;
    const s = this.scene, cam = s.camera;
    this.active = s.flying = s.grounded = false;
    this.cars.player = null;
    if (this.fleet) this.fleet.visible = false;
    this.spray.clear();
    this.props.hide();
    this.cover.hide();
    this.trees.hide();
    s.shared.uNearGround.value = 0;
    this.keys.clear();
    this.stick = { throttle: 0, steer: 0 };
    this.abort.abort();
    this.abort = new AbortController();
    cam.distance = clamp(this.prevDistance || 2500, 1200, 8000);
    cam.pitch = 0.6;
    cam.roll = 0;
    s.rig.easeFromHere(1400);
  }

  private down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest?.('input, select, textarea, [contenteditable]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey || !KEYS.has(e.code)) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'KeyC') this.view = this.view === 'chase' ? 'driver' : 'chase';
    if (e.code === 'KeyX') this.rescue();
    this.keys.add(e.code);
  };
  private up = (e: KeyboardEvent) => { if (e.key === 'Meta') this.keys.clear(); else this.keys.delete(e.code); };
  private key = (...k: string[]) => (k.some((c) => this.keys.has(c)) ? 1 : 0);

  private controls(): Controls {
    if (this.phase !== 'riding' || this.sunkT >= 0) return { throttle: 0, steer: 0, brake: false };
    return {
      throttle: clamp(this.key('KeyW', 'ArrowUp') - this.key('KeyS', 'ArrowDown') + this.stick.throttle, -1, 1),
      steer: clamp(this.key('KeyD', 'ArrowRight') - this.key('KeyA', 'ArrowLeft') + this.stick.steer, -1, 1),
      brake: this.keys.has('Space'),
    };
  }

  /** Stuck: back to the nearest road, or to open water. */
  rescue() {
    this.model.halt();
    this.phase = 'looking';
    this.looked = 0;
    this.sunkT = -1;
  }

  // --- where to set off from ------------------------------------------------

  /** How high (drawn) a road is; null where it's mapped over water with nothing to hold it up. A wharf's road isn't mapped as a bridge: it's on the pier. */
  private roadY(h: RoadHit): number | null {
    if (h.deck !== null) return h.deck * this.scene.exag;
    const w = this.scene.waterAt(h.x, h.z);
    return w && w.depth > 0.3 ? this.detail.roofAt(h.x, h.z, 1e4) : this.ground(h.x, h.z);
  }

  private findRoad(x: number, z: number): boolean {
    // The tile we're in first: else the first neighbour to load wins, a kilometre off.
    const here = this.detail.roadTiles().some(({ box: [w, n, e, so] }) => this.lon >= w && this.lon <= e && this.lat <= n && this.lat >= so);
    if (!here && this.looked < LOOK_S * 0.6) return false;
    let hit: RoadHit | undefined;
    for (const r of [40, 150, 600, 1500]) {
      // Not a freeway or a bridge if there's a street about as near.
      const all = this.index.near(x, z, r).filter((h) => this.roadY(h) !== null);
      hit = all.find((h) => h.cls >= 2 && h.cls <= 5 && h.deck === null) ?? (r > 100 ? all[0] : undefined);
      if (hit) break;
    }
    if (!hit) return false;
    // Along it whichever way is nearer the way we face, in the right-hand lane.
    let { hx, hz } = hit;
    const fx = -Math.sin(this.car.yaw), fz = -Math.cos(this.car.yaw);
    if (hit.oneway ? hit.oneway < 0 : hx * fx + hz * fz < 0) { hx = -hx; hz = -hz; }
    const off = hit.oneway ? 0 : hit.half * 0.5;
    this.car.halt();
    this.car.yaw = Math.atan2(-hx, -hz);
    this.put(hit.x - hz * off, hit.z + hx * off, this.roadY(hit)!);
    return true;
  }

  private findWater(x: number, z: number): boolean {
    const s = this.scene;
    const ok = (px: number, pz: number) => {
      for (const [dx, dz] of [[0, 0], [25, 0], [-25, 0], [0, 25], [0, -25]]) { const w = s.waterAt(px + dx, pz + dz); if (!w || w.depth < 1.6) return false; }
      return true;
    };
    for (let r = 0; r <= 7000; r += r < 600 ? 40 : 150) {
      const n = Math.max(1, Math.ceil((2 * Math.PI * r) / 150));
      for (let k = 0; k < n; k++) {
        const a = (k / n) * 2 * Math.PI, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        if (!ok(px, pz)) continue;
        this.boat.halt();
        // Facing the way there's most room.
        let best = -1;
        for (let j = 0; j < 12; j++) {
          const yaw = (j / 12) * 2 * Math.PI;
          let d = 0;
          while (d < 1500 && (s.waterAt(px - Math.sin(yaw) * d, pz - Math.cos(yaw) * d)?.depth ?? 0) > 1.6) d += 50;
          if (d > best) { best = d; this.boat.yaw = yaw; }
        }
        this.put(px, pz, s.waterAt(px, pz)!.h * s.exag);
        return true;
      }
    }
    return false;
  }

  private put(x: number, z: number, y: number) {
    [this.lon, this.lat] = this.scene.farField!.lonLat(x, z);
    this.y = this.bodyY = y;
    this.vy = this.pitch = this.roll = 0;
    if (this.phase !== 'riding') {
      this.phase = 'riding';
      this.camYaw = this.model.yaw;
      this.scene.camera.distance = CAM[this.kind];
      this.scene.rig.easeFromHere(1800);
    }
  }

  // --- what's underneath ----------------------------------------------------

  private ground(x: number, z: number) {
    const s = this.scene;
    return (s.groundAt(x, z) ?? s.elevationAtWorld(x, z) ?? 0) * s.exag;
  }

  /** What holds a wheel up at a point, for a car whose wheels are at y. */
  private floor(x: number, z: number, y: number, roads: RoadHit[]): { h: number; on: RideState['on'] } {
    const g = this.ground(x, z), ex = this.scene.exag;
    let h = g, on: RideState['on'] = 'ground';
    for (const r of roads) {
      if (r.deck === null || r.d > r.half + 1.5) continue;
      const deck = Math.max(r.deck * ex, g + 0.25 * ex) + 0.04;
      if (deck <= y + STEP_UP && deck > h) { h = deck; on = 'bridge'; }
    }
    const roof = this.detail.roofAt(x, z, y + STEP_UP);
    if (roof !== null && roof > h) { h = roof; on = 'pier'; }
    return { h, on };
  }

  // --- every frame ----------------------------------------------------------

  update(dt: number) {
    const s = this.scene, far = s.farField;
    if (!this.active || !far || dt <= 0) return;
    dt = Math.min(dt, 0.1);
    if (this.exagSeen && s.exag !== this.exagSeen) {
      const k = s.exag / this.exagSeen;
      this.y *= k;
      this.bodyY *= k;
    }
    this.exagSeen = s.exag;
    const now = performance.now();
    if (now - this.indexAt > 300 || this.phase === 'looking') { this.indexAt = now; this.index.set(this.detail.roadTiles()); }
    const [x, z] = far.toLocal(this.lon, this.lat);
    if (this.phase === 'looking') {
      this.looked += dt;
      if (this.kind === 'car' ? this.findRoad(x, z) : s.tilesComplete && this.findWater(x, z)) { /* off we go */ }
      else if (this.looked > LOOK_S) this.phase = 'none';
    }
    if (this.phase !== 'riding') { this.wait(x, z); return; }
    const ng = s.shared.uNearGround;
    ng.value = Math.min(1, ng.value + dt / 1.5);
    const c = this.controls(), n = Math.ceil(dt / 0.0168);
    for (let i = 0; i < n; i++) if (this.kind === 'car') this.drive(dt / n, c); else this.sail(dt / n, c);
    if (this.kind === 'car') this.poseCar(dt, c);
    this.effects(dt);
    this.follow(dt);
  }

  /** Nothing to sit in yet: look at the place from above. */
  private wait(x: number, z: number) {
    const cam = this.scene.camera;
    cam.target[0] = x; cam.target[2] = z;
    cam.target[1] = Math.max(this.ground(x, z), this.scene.level * this.scene.exag);
    cam.pitch = 0.6; cam.roll = 0;
    this.cars.player = null;
    if (this.fleet) this.fleet.visible = false;
  }

  private drive(dt: number, c: Controls) {
    const s = this.scene, far = s.farField!, m = this.car;
    if (this.sunkT >= 0) {
      this.sunkT += dt;
      this.y -= 0.7 * dt;
      m.vx *= Math.exp(-dt * 3); m.vz *= Math.exp(-dt * 3);
      if (this.sunkT > SUNK_S) this.ashore();
      return;
    }
    const [x, z] = far.toLocal(this.lon, this.lat);
    const roads = this.index.near(x, z, 16);
    const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw);
    const here = this.floor(x, z, this.y, roads);
    const front = this.floor(x + fx * AXLE, z + fz * AXLE, this.y, roads).h, back = this.floor(x - fx * AXLE, z - fz * AXLE, this.y, roads).h;
    const road = here.on !== 'ground' || roads.some((r) => r.d < r.half + 0.6);
    this.on = here.on === 'ground' && road ? 'road' : here.on;
    const air = this.y > here.h + 0.25;
    if (air) m.vx *= 1; // no tyres on the ground: carries on as it was
    else m.step(dt, c, { grip: road ? 1 : 0.62, pace: road ? 1 : 0.42, slope: clamp((front - back) / (2 * AXLE), -0.8, 0.8) });

    let nx = x + m.vx * dt, nz = z + m.vz * dt;
    const block = this.struck(nx, nz, fx, fz);
    if (block && !this.struck(x, z, fx, fz)) {
      // Back off the way we came, most of the speed gone.
      this.bump = Math.min(1, m.speed / 12);
      m.vx *= -0.22; m.vz *= -0.22;
      nx = x; nz = z;
    }
    this.traffic(nx, nz, fx, fz);

    const w = here.on === 'ground' ? s.waterAt(nx, nz) : null;
    if (w && w.depth > WADE) { this.sunkT = 0; this.spray.burst(this.v.set(nx, w.h * s.exag, nz), 70, 6); return; }

    const under = this.floor(nx, nz, this.y, roads).h;
    // Up with the ground at once; down no faster than it falls, so crests can throw it.
    this.vy -= G * dt;
    this.y += this.vy * dt;
    if (this.y <= under) {
      if (this.vy < -5) this.bump = Math.max(this.bump, Math.min(1, -this.vy / 14));
      this.vy = clamp((under - (this.y - this.vy * dt)) / dt, -2, clamp(m.speed * 0.35, 0, 7));
      this.y = under;
    } else if (this.y - under < 0.35 && !air) { this.y = under; this.vy = Math.min(0, this.vy); } // small dips: the springs reach down
    [this.lon, this.lat] = far.lonLat(nx, nz);
    if (road && !air && this.on !== 'pier') this.safe = { lon: this.lon, lat: this.lat, yaw: m.yaw };
  }

  /** Whether the car, there, would be in a building or a tree. */
  private struck(x: number, z: number, fx: number, fz: number) {
    const y = this.y + 0.9;
    for (const [a, b] of [[NOSE, 0], [NOSE, FLANK], [NOSE, -FLANK], [-NOSE, FLANK], [-NOSE, -FLANK]]) {
      const h = this.detail.hitAt(x + fx * a - fz * b, y, z + fz * a + fx * b, false);
      if (h) return true;
    }
    return this.detail.trunkAt(x + fx * 1.3, z + fz * 1.3, 1);
  }

  /** Cars run into: both lose their speed, and we're pushed clear. */
  private traffic(x: number, z: number, fx: number, fz: number) {
    const m = this.car;
    for (const t of this.cars.nearPlayer) {
      if (Math.abs(t.y - this.y) > 3) continue;
      const dx = x - t.x, dz = z - t.z, along = dx * t.hx + dz * t.hz, side = -dx * t.hz + dz * t.hx;
      // Our own outline as seen from the other car.
      const cos = Math.abs(fx * t.hx + fz * t.hz), sin = Math.sqrt(1 - Math.min(1, cos * cos));
      const l = t.half + NOSE * cos + FLANK * sin, w = 0.95 + NOSE * sin + FLANK * cos;
      if (Math.abs(along) > l || Math.abs(side) > w) continue;
      const ends = (l - Math.abs(along)) < (w - Math.abs(side)) * 1.5;
      const nx = ends ? t.hx * Math.sign(along) : -t.hz * Math.sign(side), nz = ends ? t.hz * Math.sign(along) : t.hx * Math.sign(side);
      const rx = m.vx - t.hx * t.v, rz = m.vz - t.hz * t.v, closing = -(rx * nx + rz * nz);
      if (closing <= 0) continue;
      this.bump = Math.max(this.bump, Math.min(1, closing / 12));
      m.vx += nx * closing * 1.15; m.vz += nz * closing * 1.15;
      if (closing > 2) t.hold();
    }
  }

  /** Out of the water: back where we last had a road under us. */
  private ashore() {
    this.sunkT = -1;
    this.car.halt();
    const p = this.safe;
    if (!p) { this.rescue(); return; }
    this.car.yaw = p.yaw;
    const [x, z] = this.scene.farField!.toLocal(p.lon, p.lat);
    this.put(x, z, this.floor(x, z, 1e6, this.index.near(x, z, 16)).h);
    this.scene.rig.easeFromHere(700);
  }

  private sail(dt: number, c: Controls) {
    const s = this.scene, far = s.farField!, m = this.boat;
    m.step(dt, c);
    const [x, z] = far.toLocal(this.lon, this.lat);
    const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw), L = BOAT_LEN / 2;
    let nx = x + m.vx * dt, nz = z + m.vz * dt;
    // The keel, then the bow and stern: shallower than it draws, and they stop it.
    const deep = (px: number, pz: number) => { const w = s.waterAt(px, pz); return w ? w.depth : -1; };
    const way = m.ahead >= 0 ? 1 : -1, was = Math.min(deep(x, z), deep(x + fx * L * way, z + fz * L * way)), d = Math.min(deep(nx, nz), deep(nx + fx * L * way, nz + fz * L * way));
    this.on = d < DRAFT ? 'aground' : 'water';
    if (d < DRAFT && d <= was) {
      if (m.speed > 3) this.bump = Math.min(1, m.speed / 14);
      m.halt();
      nx = x; nz = z;
    }
    const y = (s.waterAt(nx, nz)?.h ?? s.level) * s.exag;
    const hits = (px: number, pz: number) => [L, 0, -L].some((a) => this.detail.hitAt(px + fx * a, y + 0.9, pz + fz * a, false));
    if (hits(nx, nz) && !hits(x, z)) {
      this.bump = Math.min(1, m.speed / 10);
      m.vx *= -0.3; m.vz *= -0.3;
      nx = x; nz = z;
    }
    this.depth = deep(nx, nz);
    this.y = this.bodyY = y;
    [this.lon, this.lat] = far.lonLat(nx, nz);
  }

  /** The car's attitude: on its four wheels, softened by the springs. */
  private poseCar(dt: number, c: Controls) {
    const m = this.car, [x, z] = this.scene.farField!.toLocal(this.lon, this.lat);
    const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw), roads = this.index.near(x, z, 16);
    const at = (a: number, b: number) => this.floor(x + fx * a - fz * b, z + fz * a + fx * b, this.y, roads).h;
    const fr = at(AXLE, TRACK), fl = at(AXLE, -TRACK), br = at(-AXLE, TRACK), bl = at(-AXLE, -TRACK);
    const grounded = this.y < (fr + fl + br + bl) / 4 + 0.5 && this.sunkT < 0;
    const accel = c.throttle * (m.ahead > 0.5 || c.throttle > 0 ? 1 : 0);
    // Squat under power, dive under braking, lean out of a turn.
    const lean = clamp(-m.side * 0.012 + m.steer * Math.min(1, m.speed / 15) * 0.045, -0.09, 0.09);
    const pitchT = grounded ? Math.atan2((fr + fl - br - bl) / 2, 2 * AXLE) + 0.018 * accel : this.sunkT >= 0 ? -0.25 : clamp(this.vy * 0.03, -0.35, 0.2);
    const rollT = grounded ? Math.atan2((fr + br - fl - bl) / 2, 2 * TRACK) : 0;
    this.pitch += (clamp(pitchT, -0.6, 0.6) - this.pitch) * ease(dt, 0.09);
    this.roll += (clamp(rollT, -0.5, 0.5) + lean - this.roll) * ease(dt, 0.09);
    const want = grounded ? Math.max(this.y, (fr + fl + br + bl) / 4) : this.y;
    this.bodyY = Math.abs(want - this.bodyY) > 2 ? want : this.bodyY + (want - this.bodyY) * ease(dt, 0.05);
    this.q.setFromEuler(this.e.set(this.pitch, m.yaw, this.roll, 'YXZ'));
    this.me.m.compose(this.v.set(x, this.bodyY + 0.05, z), this.q, this.one);
    Object.assign(this.me, { vx: m.vx, vz: m.vz, braking: c.brake || (c.throttle < 0 && m.ahead > 0.3) });
  }

  private effects(dt: number) {
    const s = this.scene, [x, z] = s.farField!.toLocal(this.lon, this.lat);
    const car = this.kind === 'car';
    this.cars.player = car ? this.me : null;
    this.me.seen = this.view === 'chase';
    if (this.fleet) this.fleet.visible = !car && this.view === 'chase';
    if (car) this.props.update(this.lon, this.lat, this.index); else this.props.hide();
    this.bump *= Math.exp(-dt / 0.18);
    const m = this.model, fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw), v = Math.abs(m.ahead);
    if (car) {
      // Dust behind the wheels off the road, tyre smoke in a slide.
      const slide = Math.abs(m.side);
      const rate = this.sunkT >= 0 ? 0 : this.on === 'ground' ? clamp(v / 12, 0, 1) * 26 : slide > 2.5 ? 22 : 0;
      this.spray.emit(dt * rate, () => {
        const b = Math.random() < 0.5 ? TRACK : -TRACK;
        return { x: x - fx * AXLE - fz * b, y: this.bodyY + 0.2, z: z - fz * AXLE + fx * b, vx: m.vx * 0.25 + (Math.random() - 0.5), vy: 0.6 + Math.random(), vz: m.vz * 0.25 + (Math.random() - 0.5), size: 0.7, grow: 2.2, life: 1.1, dust: this.on === 'ground' ? 1 : 0.35, fall: 0 };
      });
    } else {
      // Sheets thrown out from the shoulders of the bow, more off the outside of a turn.
      const hard = clamp((v - 4) / 12, 0, 1);
      this.spray.emit(dt * hard * 150, () => {
        const b = Math.random() < 0.5 + this.boat.heel ? 1 : -1, out = (1.6 + 3 * Math.random()) * (0.5 + hard), a = 0.6 + Math.random() * 1.6;
        return { x: x + fx * a - fz * b * 1.05, y: this.y + 0.25, z: z + fz * a + fx * b * 1.05, vx: m.vx * 0.55 - fz * b * out, vy: 0.8 + 2.2 * Math.random() * hard, vz: m.vz * 0.55 + fx * b * out, size: 0.16 + 0.22 * Math.random(), grow: 0.9, life: 0.75, dust: 0, fall: 6 };
      });
    }
    this.spray.update(dt);
  }

  /** Draw the boat, and the grass round the car (after the camera is set: Scene.onRender). */
  render(rung: number) {
    const f = this.fleet, s = this.scene;
    if (this.phase === 'riding' && this.active && this.kind === 'car') this.cover.update(rung, this.index); else this.cover.hide();
    if (this.phase === 'riding' && this.active) {
      const [x, z] = s.farField!.toLocal(this.lon, this.lat);
      this.trees.update(rung, this.view === 'driver' ? null : { x, y: this.bodyY + 1, z });
    } else this.trees.hide();
    if (!f?.visible) return;
    const [x, z] = s.farField!.toLocal(this.lon, this.lat), w = s.waterAt(x, z), m = this.boat;
    f.level = s.level; f.exag = s.exag; f.detail = boatDetail(Math.min(rung, 2));
    (f.material.uniforms.uTrim.value as THREE.Vector2).set(m.trim, m.heel);
    f.move([{ x, z, heading: -m.yaw, length: BOAT_LEN, type: 'runabout', seed: SEED, speed: m.speed, ...(w && w.h !== s.level ? { y: w.h } : {}) }]);
    f.update(s.viewCamera, (s.viewCamera.fov * Math.PI) / 180 / Math.max(1, s.cssH));
  }

  // --- the camera -----------------------------------------------------------

  private follow(dt: number) {
    const s = this.scene, cam = s.camera, look = s.flyLook, m = this.model, [x, z] = s.farField!.toLocal(this.lon, this.lat);
    const car = this.kind === 'car', driver = this.view === 'driver';
    if (!look.held) { const k = 1 - ease(dt, 0.35); look.yaw = wrap(look.yaw) * k; look.pitch *= k; }
    const shake = this.bump * 0.25 * Math.sin(performance.now() * 0.06);
    // Crests of the swell now: the eye keeps above them.
    const crest = car ? 0 : s.swells.reduce((a, w) => a + (w ? 0.6 * w.h : 0), 0) * s.waveExag * s.exag;
    cam.roll = 0;
    if (driver) {
      const yaw = m.yaw + look.yaw, pitch = clamp((car ? -this.pitch : -this.boat.trim * 0.4) + 0.04 + look.pitch, -1.2, 1.2), ahead = 20;
      const up = car ? 1.35 : 2.1 + crest * 0.6, fwd = car ? 0.3 : 0.4;
      const ex = x - Math.sin(m.yaw) * fwd, ey = this.bodyY + up + shake * 0.3, ez = z - Math.cos(m.yaw) * fwd;
      cam.target[0] = ex - Math.sin(yaw) * Math.cos(pitch) * ahead;
      cam.target[1] = ey - Math.sin(pitch) * ahead;
      cam.target[2] = ez - Math.cos(yaw) * Math.cos(pitch) * ahead;
      if (!this.camD) this.camD = cam.distance;
      cam.distance = ahead;
      cam.yaw = yaw; cam.pitch = pitch;
      cam.roll = car ? this.roll * 0.8 : -this.boat.heel * 0.5;
      this.camYaw = m.yaw;
      return;
    }
    if (this.camD) { cam.distance = this.camD; this.camD = 0; }
    // Behind the way it's going more than the way it points, so a slide shows.
    const slip = m.ahead > 4 ? Math.atan2(m.side, m.ahead) * 0.45 : 0;
    this.camYaw += wrap(m.yaw - slip - this.camYaw) * ease(dt, car ? 0.22 : 0.45);
    this.camPitch += (clamp((car ? 0.24 : 0.23) - (car ? this.pitch * 0.7 : 0), 0.05, 0.7) - this.camPitch) * ease(dt, 0.4);
    if (cam.distance !== this.shown) this.want = cam.distance > 80 || cam.distance < 5 ? CAM[this.kind] : cam.distance;
    cam.distance = this.want;
    cam.target[0] = x;
    cam.target[1] = this.bodyY + (car ? 0.7 : crest * 0.4) + shake;
    cam.target[2] = z;
    cam.yaw = this.camYaw + look.yaw;
    cam.pitch = clamp(this.camPitch + look.pitch, -0.1, 1.45);
    // Over the ground behind (or the swell), not in it.
    const r = cam.distance * Math.cos(cam.pitch), cx = cam.target[0] + r * Math.sin(cam.yaw), cz = cam.target[2] + r * Math.cos(cam.yaw);
    const low = Math.max(this.ground(cx, cz) + 0.9, s.level * s.exag + 0.9 + crest);
    cam.pitch = Math.max(cam.pitch, Math.asin(clamp((low - cam.target[1]) / cam.distance, -1, 1)));
    // This side of any wall between.
    const cp = Math.cos(cam.pitch), ax = Math.sin(cam.yaw) * cp, ay = Math.sin(cam.pitch), az = Math.cos(cam.yaw) * cp;
    for (let d = 2.5; d < this.want + 1; d += 0.75) {
      if (!this.detail.hitAt(cam.target[0] + ax * d, cam.target[1] + ay * d, cam.target[2] + az * d, false)) continue;
      cam.distance = Math.min(this.want, Math.max(2.5, d - 1.2));
      break;
    }
    this.shown = cam.distance;
  }

  state(): RideState {
    const v = this.phase === 'riding' ? this.model.speed : 0;
    return {
      kind: this.kind, phase: this.phase, mph: v * 2.237, knots: v * 1.944, on: this.on,
      depthFt: this.kind === 'boat' && this.phase === 'riding' && this.depth !== null ? Math.max(0, this.depth) * 3.281 : null,
      sunk: this.sunkT >= 0, view: this.view,
    };
  }

  dispose() {
    this.stop();
    this.disposed = true;
    this.fleet?.dispose();
    this.spray.dispose();
    this.props.dispose();
    this.cover.dispose();
    this.trees.dispose();
  }
}
