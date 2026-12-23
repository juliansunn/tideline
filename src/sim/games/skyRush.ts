// Sky Rush: race the clock through rings hung over the real place. Each ring
// buys time, but less and less of it, so sooner or later cruising isn't fast
// enough: boost is. Boost comes from flying where it's dangerous, skimming the
// rooftops, trees and waves. That's the whole game: go low to go fast.
//
// A course is made from a seed, in metres from where it starts, so it's the same
// course for everyone who flies it here: a level changes how big the rings are,
// how high they hang and how much time they buy, never where they are. The best
// run is kept and flown again as a ghost.

import * as THREE from 'three';
import { clamp, ease } from '../flightModel';
import { loadCraft, type CraftId } from '../craft';
import type { Aircraft, Spot } from '../aircraft';
import type { Scene } from '../scene';
import { Bursts, glow, seeded, sideOf, type Level } from './kit';

/** Metres between rings: 5 s at cruise. */
export const GAP = 260;
/** Rings in sight ahead, and rings to a stage. */
const AHEAD = 4, STAGE = 8;
/** The course bends back towards its start beyond this (m), so it stays over the place it's about. */
const HOME = 1300;
/** This close (m) to something is skimming it. */
const SKIM = 15;
const MAX_COMBO = 8;
/** The most a clock can hold (s). */
const FULL = 45;
/** Seconds between the points of a ghost. */
const TICK = 0.25;

type Rules = {
  /** ring radius (m), height over the ground (m), and the seconds a ring buys: at the start, and in the long run */
  radius: [number, number]; high: [number, number]; low: [number, number]; buys: [number, number];
  clock: number;
  /** ring count that finishes the course (none: fly till the clock runs out) */
  last: number;
};
export const RULES: Record<Level, Rules> = {
  little: { radius: [38, 30], high: [100, 105], low: [80, 80], buys: [7.5, 6], clock: 40, last: 24 },
  big: { radius: [25, 16], high: [85, 70], low: [38, 22], buys: [6.4, 3.5], clock: 30, last: Infinity },
  ace: { radius: [18, 11], high: [65, 45], low: [24, 14], buys: [5.7, 3], clock: 25, last: Infinity },
};
/** Points for bronze, silver, gold and the crown. */
export const RUSH_MEDALS: Record<Level, [number, number, number, number]> = {
  little: [1000, 5000, 11000, 20000], big: [4000, 12000, 25000, 45000], ace: [3000, 10000, 22000, 40000],
};

export type Course = { lon: number; lat: number; heading: number; seed: number };
/** A run to race: points in lon, lat, height (m), heading, bank, one every TICK s; when each ring was caught (s). */
export type Ghost = { craft: CraftId; path: number[][]; rings: number[] };
export type RushEvent = { kind: 'ring' | 'bull' | 'miss' | 'skim' | 'bridge' | 'stage' | 'crash' | 'over'; points: number; combo: number; stage: number };

type Ring = {
  /** metres from the start of the course; the way through (unit) */
  x: number; z: number; dx: number; dz: number;
  r: number; over: number; y: number; wantY: number; n: number; age: number;
};

/** The course itself, ring by ring: plain numbers, the same every time. */
export class CourseLine {
  private random: () => number;
  private x = 0;
  private z = 0;
  private a: number;
  private n = 0;
  constructor(seed: number, heading: number) { this.random = seeded(seed); this.a = heading; }

  /** The next ring's place, the way to it, and how high it hangs (0 low .. 1 high). */
  next() {
    const n = this.n++, hard = 1 - Math.exp(-n / 22), bend = this.random() - 0.5, up = this.random();
    if (n) {
      this.a += bend * (0.8 + 1.1 * hard);
      const away = Math.hypot(this.x, this.z), home = Math.atan2(this.x, this.z) - this.a;
      this.a += clamp(Math.atan2(Math.sin(home), Math.cos(home)), -0.8, 0.8) * clamp((away - HOME) / 600, 0, 1);
    }
    const dx = -Math.sin(this.a), dz = -Math.cos(this.a);
    this.x += dx * GAP;
    this.z += dz * GAP;
    return { x: this.x, z: this.z, dx, dz, up: n < 2 ? 1 : up, n, hard };
  }
}

export class SkyRush {
  score = 0;
  combo = 1;
  got = 0;
  stage = 1;
  clock: number;
  /** Seconds flown. */
  t = 0;
  over = false;
  best = { combo: 1, bulls: 0, skims: 0, bridges: 0 };
  /** Points being made right now, close to something. */
  skimming = 0;
  onEvent: ((e: RushEvent) => void) | null = null;
  private rules: Rules;
  private line: CourseLine;
  private rings: Ring[] = [];
  private pool: THREE.Mesh[] = [];
  private group = new THREE.Group();
  private torus = new THREE.TorusGeometry(1, 0.075, 10, 48);
  private bursts: Bursts;
  private started = false;
  /** Last step's position from the start (m), to see the craft go through. */
  private was: { x: number; y: number; z: number } | null = null;
  private skimT = 0;
  private calm = 0;
  private bridgeT = 0;
  private path: number[][] = [];
  private caughtAt: number[] = [];
  private ghostMesh: THREE.Mesh | null = null;
  private turn = 0;

  constructor(private scene: Scene, private plane: Aircraft, private level: Level, readonly course: Course, private ghost: Ghost | null = null) {
    this.rules = RULES[level];
    this.clock = this.rules.clock;
    this.line = new CourseLine(course.seed, course.heading);
    for (let i = 0; i < AHEAD; i++) {
      const m = new THREE.Mesh(this.torus, glow(scene, 0xffc21a));
      m.frustumCulled = false;
      this.pool.push(m);
      this.group.add(m);
    }
    this.bursts = new Bursts(scene);
    this.group.add(this.bursts.group);
    if (ghost) {
      const mesh = this.ghostMesh = new THREE.Mesh(new THREE.BufferGeometry(), glow(scene, 0x9fe8ff, 0.32));
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.group.add(mesh);
      loadCraft(ghost.craft).then((m) => { mesh.geometry = m.body; }).catch(() => {});
    }
    while (this.rings.length < AHEAD) this.add();
    scene.layers.add(this.group);
    scene.warm?.(this.group); // (test scenes have none)
  }

  /** Where the course starts, and where a crash puts the craft back: on the way into the next ring. */
  spot(back = GAP * 0.62): Spot {
    const r = this.rings[0], [ox, oz] = this.origin(), first = !this.started;
    const x = ox + (first ? 0 : r.x - r.dx * back), z = oz + (first ? 0 : r.z - r.dz * back);
    const [lon, lat] = this.scene.farField!.lonLat(x, z);
    let y = Math.max(r.wantY, this.plane.surface(x, z).h + 40);
    for (let i = 0; i < 20 && this.plane.solids?.hitAt(x, y - 6, z); i++) y += 10;
    return { lon, lat, y, heading: Math.atan2(-r.dx, -r.dz) };
  }

  private origin() {
    return this.scene.farField!.toLocal(this.course.lon, this.course.lat);
  }

  private add() {
    const c = this.line.next(), k = this.rules, mix = (a: [number, number]) => a[0] + (a[1] - a[0]) * c.hard;
    const last = this.rings.at(-1), r = mix(k.radius);
    // It faces between the way in and the way out, so a sharp bend is as fair as a straight.
    if (last) {
      const dx = last.dx + c.dx, dz = last.dz + c.dz, d = Math.hypot(dx, dz) || 1;
      last.dx = dx / d;
      last.dz = dz / d;
    }
    const over = Math.max(r + 3, mix(k.low) + (mix(k.high) - mix(k.low)) * c.up);
    const ring: Ring = { x: c.x, z: c.z, dx: c.dx, dz: c.dz, r, over, y: 0, wantY: 0, n: c.n, age: 0 };
    ring.y = ring.wantY = this.heightOf(ring, last);
    this.rings.push(ring);
  }

  /** How high a ring hangs: over the ground and the rise before it, out of any building, and no steeper a climb than can be flown. */
  private heightOf(r: Ring, before?: Ring) {
    const [ox, oz] = this.origin(), x = ox + r.x, z = oz + r.z, sx = -r.dz, sz = r.dx;
    let ground = this.plane.surface(x, z).h;
    let y = ground + r.over;
    for (const s of [-1, 1]) ground = Math.max(ground, this.plane.surface(x + sx * r.r * s, z + sz * r.r * s).h);
    y = Math.max(y, ground + r.r + 3);
    for (let d = 40; d < GAP * 0.7; d += 40) y = Math.max(y, this.plane.surface(x - r.dx * d, z - r.dz * d).h + 16);
    if (before) y = Math.max(y, before.wantY - 120);
    const solid = () => !!this.plane.solids && [[0, 0], [-0.8, 0], [0.8, 0], [0, -0.8], [0, 0.8]].some(([a, b]) => this.plane.solids!.hitAt(x + sx * r.r * a, y + r.r * b, z + sz * r.r * a));
    for (let i = 0; i < 40 && solid(); i++) y += 8;
    return y;
  }

  /** Which way the next ring is when it's out of sight. */
  hint() {
    const r = this.rings[0], [ox, oz] = this.origin();
    return this.over ? 0 : sideOf(this.plane, ox + r.x, oz + r.z);
  }

  /** Rings ahead (+) or behind (-) of the ghost now. */
  lead(): number | null {
    if (!this.ghost) return null;
    let n = 0;
    while (n < this.ghost.rings.length && this.ghost.rings[n] <= this.t) n++;
    return this.got - n;
  }

  /** This run, to race later. */
  run(): Ghost {
    return { craft: this.plane.craft, path: this.path, rings: this.caughtAt };
  }

  private emit(kind: RushEvent['kind'], points = 0) {
    this.score += points;
    this.onEvent?.({ kind, points, combo: this.combo, stage: this.stage });
  }

  /** The plane flew into something: the clock runs on, and half the combo's gone. (Points made are kept.) */
  crashed() {
    this.combo = Math.max(1, Math.floor(this.combo / 2));
    this.skimT = this.skimming = 0;
    this.was = null;
    this.calm = 1.5;
    this.emit('crash');
  }

  update(dt: number) {
    const far = this.scene.farField;
    if (!far || dt <= 0 || !this.plane.active) return;
    dt = Math.min(dt, 0.1);
    const p = this.plane.where(), [ox, oz] = this.origin(), at = { x: p.x - ox, y: p.y, z: p.z - oz };
    if (!this.over) {
      this.t += dt;
      // The clock waits for the first ring, but not for ever.
      if (this.started || this.t > 9) {
        this.started = true;
        this.clock = Math.max(0, this.clock - dt);
      }
      if (this.t >= this.path.length * TICK) this.path.push(this.point(p));
      if (!p.down) {
        this.pass(at, ox, oz);
        this.skim(dt, p);
        this.was = at;
      }
      if (this.plane.easy && this.rings.length) {
        const r = this.rings[0];
        this.plane.easy.aim = { x: ox + r.x, y: r.y, z: oz + r.z };
      }
      if (this.clock <= 0 || this.got >= this.rules.last) {
        this.over = true;
        this.skimming = 0;
        this.emit('over');
      }
    }
    this.draw(dt, ox, oz, p);
  }

  private point(p: ReturnType<Aircraft['where']>) {
    const [lon, lat] = this.scene.farField!.lonLat(p.x, p.z), to = (v: number, d: number) => Number(v.toFixed(d));
    return [to(lon, 6), to(lat, 6), to(p.y / this.scene.exag, 1), to(p.heading, 2), to(p.bank, 2)];
  }

  /** Through the next ring, or past it? */
  private pass(at: { x: number; y: number; z: number }, ox: number, oz: number) {
    const r = this.rings[0], along = (q: { x: number; z: number }) => (q.x - r.x) * r.dx + (q.z - r.z) * r.dz;
    const d1 = along(at);
    if (d1 < 0) return;
    const w = this.was, d0 = w ? along(w) : 1;
    let hit = false, off = Infinity;
    if (w && d0 < 0) {
      const f = d0 / (d0 - d1), x = w.x + (at.x - w.x) * f - r.x, z = w.z + (at.z - w.z) * f - r.z, y = w.y + (at.y - w.y) * f - r.y;
      off = Math.hypot(x * -r.dz + z * r.dx, y * (this.level === 'little' ? 0.4 : 1));
      hit = off < r.r + (this.level === 'ace' ? 2 : this.level === 'big' ? 5 : 14);
    }
    this.started = true;
    if (hit) {
      const bull = off < r.r * 0.4, k = 1 - Math.exp(-this.got / 22), [a, b] = this.rules.buys;
      this.got++;
      this.caughtAt.push(Number(this.t.toFixed(2)));
      this.clock = Math.min(FULL, this.clock + a + (b - a) * k);
      if (this.plane.boost) this.plane.boost.fuel = Math.min(1, this.plane.boost.fuel + (this.level === 'little' ? 0.25 : bull ? 0.16 : 0.06));
      const points = (bull ? 200 : 100) * this.combo;
      this.combo = Math.min(MAX_COMBO, this.combo + 1);
      this.best.combo = Math.max(this.best.combo, this.combo);
      if (bull) this.best.bulls++;
      this.bursts.at(r.x + ox, r.y, r.z + oz, bull ? 0xffffff : 0xffc21a, r.r * 1.6);
      this.emit(bull ? 'bull' : 'ring', points);
      if (this.got % STAGE === 0) {
        this.stage++;
        this.emit('stage', 250 * this.stage);
      }
    } else {
      this.combo = 1;
      this.emit('miss');
    }
    this.rings.shift();
    this.add();
    this.pool.push(this.pool.shift()!);
  }

  /** Close to the ground, the sea, a roof, a tree: points and boost for as long as it lasts. */
  private skim(dt: number, p: ReturnType<Aircraft['where']>) {
    this.calm = Math.max(0, this.calm - dt);
    this.bridgeT = Math.max(0, this.bridgeT - dt);
    const solids = this.plane.solids, cx = Math.cos(p.heading), cz = -Math.sin(p.heading);
    let near = !p.onGround && !this.calm && p.y - this.plane.surface(p.x, p.z).h < SKIM;
    if (solids && !p.onGround && !this.calm)
      for (const [side, up] of [[-1, 0], [1, 0], [0, -1], [-0.7, -0.7], [0.7, -0.7], [0, 1]]) {
        for (const d of [8, SKIM]) if (!near && solids.hitAt(p.x + cx * side * d, p.y + up * d, p.z + cz * side * d)) near = true;
      }
    if (solids && !this.bridgeT) {
      for (let up = 6; up < 60; up += 4) {
        if (solids.hitAt(p.x, p.y + up, p.z) !== 'bridge') continue;
        this.bridgeT = 15;
        this.best.bridges++;
        this.emit('bridge', 500 * this.combo);
        break;
      }
    }
    if (near) {
      this.skimT += dt;
      this.skimming += 80 * this.combo * dt;
      if (this.plane.boost) this.plane.boost.fuel = Math.min(1, this.plane.boost.fuel + 0.32 * dt);
    } else if (this.skimT > 0) {
      const points = Math.round(this.skimming / 10) * 10, long = this.skimT > 0.35;
      this.skimT = this.skimming = 0;
      if (long && points) {
        this.best.skims++;
        this.emit('skim', points);
      }
    }
  }

  private draw(dt: number, ox: number, oz: number, p: ReturnType<Aircraft['where']>) {
    this.turn += dt;
    this.rings.forEach((r, i) => {
      const m = this.pool[i], u = (m.material as THREE.RawShaderMaterial).uniforms, x = r.x + ox, z = r.z + oz, away = Math.hypot(x - p.x, z - p.z);
      r.age += dt;
      // Sharper ground and buildings load in under it, until it's close: then it stays put.
      if (away > 150 && i === Math.floor(this.turn * 8) % AHEAD) r.wantY = this.heightOf(r, this.rings[i - 1]);
      r.y += (r.wantY - r.y) * ease(dt, 0.4);
      m.visible = !this.over;
      m.position.set(x, r.y, z);
      m.rotation.set(0, Math.atan2(r.dx, r.dz), 0);
      m.scale.setScalar(r.r * (1 - Math.exp(-r.age * 5)) * (i ? 1 : 1 + 0.03 * Math.sin(this.turn * 7)));
      m.scale.z *= 1.6;
      u.uTint.value.set(i === 0 ? (this.clock < 6 ? 0xff5a36 : 0xffc21a) : i === 1 ? 0x59d0ff : 0x3f86d8);
      m.updateMatrixWorld();
    });
    this.bursts.update(dt);
    const g = this.ghostMesh, path = this.ghost?.path;
    if (!g || !path) return;
    const f = this.t / TICK, i = Math.floor(f), a = path[i], b = path[i + 1];
    g.visible = !!b && !this.over;
    if (!b) return;
    const far = this.scene.farField!, k = f - i, mix = (n: number) => a[n] + (b[n] - a[n]) * k;
    const [x, z] = far.toLocal(mix(0), mix(1));
    g.position.set(x, mix(2) * this.scene.exag, z);
    g.rotation.set(0, a[3] + Math.atan2(Math.sin(b[3] - a[3]), Math.cos(b[3] - a[3])) * k, -mix(4), 'YXZ');
    // Not in the way of the view when it's right on top of you.
    (g.material as THREE.RawShaderMaterial).uniforms.uAlpha.value = 0.4 * clamp((Math.hypot(x - p.x, z - p.z) - 6) / 25, 0.1, 1);
    g.updateMatrixWorld();
  }

  dispose() {
    this.scene.layers.remove(this.group);
    this.torus.dispose();
    this.bursts.dispose();
    for (const m of this.pool) (m.material as THREE.Material).dispose();
    // (Its geometry is the craft's own, kept for the next flight.)
    if (this.ghostMesh) (this.ghostMesh.material as THREE.Material).dispose();
  }
}
