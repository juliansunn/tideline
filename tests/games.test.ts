import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { loadAsync() { return Promise.reject(new Error('no models in tests')); } } }));

import { Aircraft } from '../src/sim/aircraft';
import type { CraftId } from '../src/sim/craft';
import type { Scene } from '../src/sim/scene';
import { fair, wrap, type Level } from '../src/sim/games/kit';
import { Kraken, findLair, type KrakenEvent } from '../src/sim/games/kraken';
import { CourseLine, GAP, SkyRush, type Course, type Ghost, type RushEvent } from '../src/sim/games/skyRush';
import { beats, board, freshPilot, loadCourse, loadLog, medalFor, record, saveCourse } from '../src/lib/playLog';

const store = new Map<string, string>();
beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.window ??= { addEventListener() {}, removeEventListener() {} };
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
});
beforeEach(() => store.clear());

type Ground = (x: number, z: number) => number;
const DT = 1 / 30;

function fly(level: Level, craft: CraftId, ground: Ground = () => 50) {
  const s = {
    shared: {}, layers: new THREE.Group(), flying: false, exag: 1, level: 0,
    camera: { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0.4, distance: 3000 },
    rig: { cancelMove() {}, easeFromHere() {} }, flyLook: { yaw: 0, pitch: 0, held: false },
    farField: { lonLat: (x: number, z: number) => [x, z], toLocal: (lon: number, lat: number) => [lon, lat] },
    groundAt: ground,
  } as unknown as Scene;
  const plane = new Aircraft(s);
  plane.easy = level === 'little' ? { x: 0, y: 0, aim: null } : null;
  plane.tune = fair;
  plane.boost = { fuel: 0.4, on: false };
  plane.setCraft(craft);
  plane.start();
  return { s, plane };
}
/** The stick towards a point, as a fair player would hold it. */
function aimAt(plane: Aircraft, x: number, y: number, z: number) {
  const p = plane.where(), d = Math.hypot(x - p.x, z - p.z);
  const turn = wrap(Math.atan2(p.x - x, p.z - z) - p.heading), climb = Math.atan2(y - p.y, Math.max(d, 20));
  const hover = !(plane as unknown as { fm: { spec: { stall: number } } }).fm.spec.stall;
  plane.stick = { roll: THREE.MathUtils.clamp(-turn * 2.2, -1, 1), pitch: THREE.MathUtils.clamp(hover ? (y - p.y) / 12 : climb * 2, -1, 1), yaw: 0 };
}

function rush(level: Level, craft: CraftId, o: { ground?: Ground; course?: Course; ghost?: Ghost | null; boost?: boolean; secs?: number; steer?: boolean } = {}) {
  const { s, plane } = fly(level, craft, o.ground);
  const game = new SkyRush(s, plane, level, o.course ?? { lon: 0, lat: 0, heading: 0, seed: 5 }, o.ghost ?? null), events: RushEvent[] = [];
  game.onEvent = (e) => events.push(e);
  plane.respawn = () => game.spot();
  plane.onCrash = () => game.crashed();
  plane.place(game.spot());
  const rings = () => (game as unknown as { rings: { x: number; y: number; z: number }[] }).rings;
  for (let t = 0; t < (o.secs ?? 400) && !game.over; t += DT) {
    if (level !== 'little' && o.steer !== false) aimAt(plane, rings()[0].x, rings()[0].y, rings()[0].z);
    if (plane.boost) plane.boost.on = o.boost ?? true;
    plane.update(DT);
    game.update(DT);
  }
  return { game, plane, events, rings };
}

describe('Sky Rush', () => {
  it('is the same course every time from a seed, and stays about its start', () => {
    const line = (seed: number) => { const c = new CourseLine(seed, 1); return Array.from({ length: 80 }, () => c.next()); };
    expect(line(9)).toEqual(line(9));
    expect(line(9)).not.toEqual(line(10));
    for (const seed of [1, 2, 3, 4]) for (const r of line(seed)) expect(Math.hypot(r.x, r.z)).toBeLessThan(2600);
  });

  it('little pilots finish with the controls let go, on every ride', () => {
    for (const craft of ['unicorn', 'dragon', 'roc', 'saucer', 'biplane', 'swift'] as const) {
      const { game } = rush('little', craft, { ground: (x, z) => 80 + 50 * Math.sin(x / 500) * Math.cos(z / 600) });
      expect(game.got, craft).toBeGreaterThanOrEqual(20);
      expect(game.over, craft).toBe(true);
    }
  });

  it('can be flown for a good while, but not for ever, and Ace is harder', () => {
    const got = (level: Level) => [5, 6, 7, 8].map((seed) => rush(level, 'dragon', { course: { lon: 0, lat: 0, heading: 0, seed } }).game);
    const big = got('big'), ace = got('ace'), mean = (g: SkyRush[]) => g.reduce((n, x) => n + x.got, 0) / g.length;
    for (const g of [...big, ...ace]) expect(g.over).toBe(true);
    expect(mean(big)).toBeGreaterThan(10);
    expect(mean(big)).toBeGreaterThan(mean(ace));
  });

  it('ends when nobody flies it, and a crash halves the combo but keeps the points', () => {
    const { game } = rush('big', 'dragon', { steer: false });
    expect(game.over).toBe(true);
    const g = rush('big', 'dragon', { secs: 25 }).game, points = g.score, combo = g.combo;
    expect(combo).toBeGreaterThan(1);
    g.crashed();
    expect(g.combo).toBe(Math.floor(combo / 2));
    expect(g.score).toBe(points);
  });

  it('fills the boost and pays for flying low, and a wreck comes back before the next ring', () => {
    const { game, plane, rings } = rush('big', 'dragon', { secs: 8 });
    plane.boost = { fuel: 0, on: false };
    const p = plane.where();
    plane.place({ lon: p.x, lat: p.z, y: 50 + 11, heading: p.heading });
    const events: string[] = [];
    game.onEvent = (e) => events.push(e.kind);
    plane.stick = { pitch: 0, roll: 0, yaw: 0 };
    for (let i = 0; i < 30; i++) { plane.update(DT); game.update(DT); }
    expect(plane.boost.fuel).toBeGreaterThan(0.25);
    plane.place({ ...{ lon: p.x, lat: p.z, heading: p.heading }, y: 200 });
    for (let i = 0; i < 3; i++) { plane.update(DT); game.update(DT); }
    expect(events).toContain('skim');
    const at = game.spot(), r = rings()[0];
    expect(Math.hypot(at.lon - r.x, at.lat - r.z)).toBeLessThan(GAP);
  });

  it('keeps a run to race', () => {
    const a = rush('big', 'dragon', { secs: 40 }).game.run();
    expect(a.path.length).toBeGreaterThan(100);
    expect(a.rings.length).toBeGreaterThan(3);
    const b = rush('big', 'unicorn', { ghost: a, secs: 20 }).game;
    expect(Math.abs(b.lead()!)).toBeLessThan(4);
  });
});

/** The same luck every run. */
const dice = (seed = 11) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

function fight(level: Level, craft: CraftId, o: { ground?: Ground; secs?: number; fire?: boolean } = {}) {
  const { s, plane } = fly(level, craft, o.ground ?? ((x, z) => (z < -300 ? -20 : 10)));
  const game = new Kraken(s, plane, level, { x: 0, z: 0, heading: 0 }, dice()), events: KrakenEvent[] = [];
  game.onEvent = (e) => events.push(e);
  plane.respawn = () => game.spot();
  plane.onCrash = () => game.crashed();
  plane.place(game.spot());
  const inside = game as unknown as { targets(): unknown[]; targetAt(t: unknown, out: THREE.Vector3): THREE.Vector3; lair(): { x: number; y: number; z: number } };
  let away = false;
  for (let t = 0; t < (o.secs ?? 400) && !game.over; t += DT) {
    if (level !== 'little') {
      // In at a target, firing; then out and round again.
      const c = inside.lair(), p = plane.where(), d = Math.hypot(p.x - c.x, p.z - c.z), target = inside.targets()[0], q = new THREE.Vector3(0, 90, 0);
      if (d < 230) away = true; else if (d > 520) away = false;
      if (target) inside.targetAt(target, q);
      if (away) aimAt(plane, p.x + (p.x - c.x), c.y + 170, p.z + (p.z - c.z)); else aimAt(plane, c.x + q.x, c.y + q.y, c.z + q.z);
      game.firing = o.fire ?? true;
    }
    plane.update(DT);
    game.update(DT);
  }
  return { game, plane, events, s };
}

describe('Kraken', () => {
  it('comes up out of the sea when there is any, and out of the ground when not', () => {
    const { plane } = fly('big', 'dragon', (x, z) => (z < -900 ? -20 : 10));
    const a = findLair(plane, 0, 0, 0);
    expect(a.sea).toBe(true);
    expect(a.z).toBeLessThan(-1000);
    const b = findLair(fly('big', 'dragon', () => 300).plane, 0, 0, 0);
    expect(b.sea).toBe(false);
  });

  it('little pilots win with the controls let go', () => {
    for (const craft of ['unicorn', 'dragon', 'saucer'] as const) {
      const { game } = fight('little', craft);
      expect(game.won, craft).toBe(true);
      expect(game.t).toBeLessThan(300);
    }
  });

  it('can be beaten by someone who aims, with more arms every wave', () => {
    const { game, events } = fight('big', 'dragon');
    expect(events.filter((e) => e.kind === 'pop').length).toBeGreaterThanOrEqual(4);
    expect(game.wave).toBeGreaterThanOrEqual(1);
    const pops = [1, 2].map((w) => events.filter((e) => e.kind === 'pop' && e.wave === w).length);
    if (game.wave > 2) expect(pops[1]).toBeGreaterThan(pops[0]);
  });

  it('always says what to do: the bulbs, counted, then the jewel', () => {
    const { game } = fight('big', 'dragon', { secs: 5, fire: false });
    expect(game.goal).toEqual({ kind: 'bulbs', done: 0, total: 4 });
    const arms = (game as unknown as { arms: { hp: number }[] }).arms;
    arms[0].hp = 0;
    expect(game.goal.done).toBe(1);
    for (const a of arms) a.hp = 0;
    expect(game.goal.kind).toBe('jewel');
  });

  it('wins if you only sit there: hearts run out', () => {
    const { s, plane } = fly('ace', 'saucer', (x, z) => (z < -300 ? -20 : 10));
    const game = new Kraken(s, plane, 'ace', { x: 0, z: 0, heading: 0 }, dice()); // by luck, one in twenty outlasts the loop
    plane.respawn = () => game.spot();
    plane.onCrash = () => game.crashed();
    for (let i = 0; i < 40 && !game.over; i++) {
      plane.place(game.spot());
      for (let t = 0; t < 6; t += DT) { plane.update(DT); game.update(DT); }
    }
    expect(game.over).toBe(true);
    expect(game.won).toBe(false);
  });

  it('giggles at a rainbow toot, close by', () => {
    const { game, plane } = fight('little', 'unicorn', { secs: 8 });
    const o = (game as unknown as { lair(): { x: number; y: number; z: number } }).lair();
    plane.place({ lon: o.x, lat: o.z + 2000, y: 200, heading: 0 });
    game.toot();
    expect(game.best.giggles).toBe(0);
    plane.place({ lon: o.x, lat: o.z + 300, y: 200, heading: 0 });
    game.toot();
    expect(game.best.giggles).toBe(1);
  });
});

describe('what the games remember', () => {
  it('gives medals, keeps bests and gives a sticker once', () => {
    expect([0, 10, 25, 99].map((s) => medalFor(s, [10, 20, 30, 40]))).toEqual([0, 1, 2, 4]);
    let log = loadLog();
    const a = record(log, 'rush', 'big', 500, 1, ['race']);
    expect(a.best).toBe(true);
    expect(a.stickers).toEqual(['race']);
    const b = record(a.log, 'rush', 'big', 400, 1, ['race', 'combo']);
    expect(b.best).toBe(false);
    expect(b.stickers).toEqual(['combo']);
    expect(b.log.pilots[log.pilot].best['rush-big']!.score).toBe(500);
    log = { pilot: '🐼', pilots: { ...b.log.pilots, '🐼': { ...freshPilot(), best: { 'rush-little': { score: 90, medal: 3 } } } } };
    expect(board(log, 'rush').map((r) => r.icon)).toEqual(['🐼', b.log.pilot]); // the medal counts, not the level
  });

  it('starts afresh from a broken log, and keeps only a few courses', () => {
    store.set('tl-play', '{"pilot":7,"pilots":{"x":1}}');
    expect(loadLog().pilots['🦊'].level).toBe('big');
    const course = { lon: 0, lat: 0, heading: 0, seed: 1 };
    for (let i = 0; i < 9; i++) saveCourse(String(i), { course, best: null });
    expect(loadCourse('8')).not.toBeNull();
    expect(loadCourse('0')).toBeNull();
  });

  it('the better ghost has more rings, then the quicker last one', () => {
    const g = (...rings: number[]): Ghost => ({ craft: 'dragon', path: [], rings });
    expect(beats(g(), null)).toBe(false);
    expect(beats(g(5), null)).toBe(true);
    expect(beats(g(5, 9), g(4))).toBe(true);
    expect(beats(g(5, 9), g(5, 8))).toBe(false);
  });
});
