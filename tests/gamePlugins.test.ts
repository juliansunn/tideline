import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { loadAsync() { return Promise.reject(new Error('no models in tests')); } } }));

import { GameWorld } from '../src/games/api';
import { GAMES, gamesFor } from '../src/games';
import { BalloonGame } from '../src/games/example/balloons';
import type { Engine } from '../src/sim/engine';
import { Aircraft } from '../src/sim/aircraft';
import type { Scene } from '../src/sim/scene';

const store = new Map<string, string>();
beforeAll(() => {
  (globalThis as unknown as { window: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});
beforeEach(() => store.clear());

/** A made-up landscape with an engine just big enough to play on. */
function setUp(o: { mode?: 'live' | 'playing' | 'paused'; alive?: () => boolean } = {}) {
  const scene = {
    shared: {}, layers: new THREE.Group(), flying: false, exag: 1, level: 0,
    camera: { target: [100, 0, 200], yaw: 0.5, pitch: 0.4, distance: 3000 },
    rig: { cancelMove() {}, easeFromHere() {} }, flyLook: { yaw: 0, pitch: 0, held: false },
    farField: { lonLat: (x: number, z: number) => [x, z], toLocal: (lon: number, lat: number) => [lon, lat] },
    groundAt: (x: number, z: number) => 80 + 60 * Math.sin(x / 500) * Math.cos(z / 400),
  } as unknown as Scene;
  const plane = new Aircraft(scene), hooks = new Set<(dt: number) => void>();
  const engine = {
    scene, t: 1_000_000, mode: o.mode ?? 'live', sim: { weather: null as unknown },
    setTime(t: number) { this.t = t; this.mode = 'paused'; },
    setSimWeather(w: object) { this.sim.weather = { ...(this.sim.weather as object), ...w }; },
    setSim(s: { weather: unknown }) { Object.assign(this.sim, s); },
    goLive() { this.mode = 'live'; },
    togglePlay() { this.mode = this.mode === 'playing' ? 'paused' : 'playing'; },
    addFrameHook(fn: (dt: number) => void) { hooks.add(fn); return () => hooks.delete(fn); },
  };
  const own = scene.layers.children.length, errors: unknown[] = [];
  const open = () => new GameWorld('test', plane, engine as unknown as Engine, { where: () => [37, -122], alive: o.alive, onError: (e) => errors.push(e) });
  const run = (seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) { plane.update(1 / 30); for (const h of [...hooks]) h(1 / 30); } };
  return { scene, plane, engine, hooks, errors, open, run, added: () => scene.layers.children.length - own };
}

describe('the list of games', () => {
  it('has names of their own that suit a save', () => {
    const ids = gamesFor('?debug').map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
  });
  it('shows the example only with ?debug', () => {
    expect(gamesFor('')).toBe(GAMES);
    expect(gamesFor('?debug').map((g) => g.id)).toContain('example');
  });
});

describe('GameWorld', () => {
  for (const mode of ['live', 'playing', 'paused'] as const) it(`puts everything back afterwards (${mode})`, () => {
    const s = setUp({ mode }), t = s.engine.t;
    s.plane.setCraft('biplane');
    s.plane.view = 'cockpit';
    const w = s.open(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), w.glow(0xffffff)), freed = vi.fn();
    mesh.geometry.addEventListener('dispose', freed);
    mesh.material.addEventListener('dispose', freed);
    w.add(mesh);
    w.onFrame(() => {});
    w.weather({ cloud: 1 });
    w.fly({ craft: 'dragon', easy: true, fair: true });
    s.plane.boost = { fuel: 1, on: true };
    s.plane.onCrash = () => {};
    expect([s.added(), s.hooks.size, s.plane.active]).toEqual([1, 1, true]);

    w.close();
    w.close(); // once is enough
    expect([s.added(), s.hooks.size, s.plane.active]).toEqual([0, 0, false]);
    expect(freed).toHaveBeenCalledTimes(2);
    expect([s.plane.craft, s.plane.view, s.plane.easy, s.plane.tune, s.plane.boost, s.plane.onCrash]).toEqual(['biplane', 'cockpit', null, null, null, null]);
    expect([s.engine.mode, s.engine.sim.weather]).toEqual([mode, null]);
    if (mode !== 'live') expect(s.engine.t).toBe(t);
  });

  it('does nothing for a game that carries on after it was left', () => {
    const s = setUp(), w = s.open();
    w.close();
    w.add(new THREE.Group());
    w.onFrame(() => {});
    w.fly();
    w.weather({ cloud: 1 });
    expect([s.added(), s.hooks.size, s.plane.active, s.engine.sim.weather]).toEqual([0, 0, false, null]);
  });

  it('leaves a world alone that has been replaced', () => {
    const s = setUp({ alive: () => false }), w = s.open();
    w.close();
    expect(s.engine.mode).toBe('paused');
  });

  it('stops a game that throws, not the frame', () => {
    const s = setUp(), w = s.open(), after = vi.fn();
    w.onFrame(() => { throw new Error('oops'); });
    w.onFrame(after);
    s.run(0.1);
    expect(s.errors).toHaveLength(1);
    expect(after.mock.calls.length).toBeGreaterThan(1);
  });

  it('turns easy flying and even speeds on and off between goes', () => {
    const s = setUp(), w = s.open();
    w.fly({ craft: 'swift', easy: true, fair: true });
    expect([!!s.plane.easy, !!s.plane.tune]).toEqual([true, true]);
    w.fly({});
    expect([s.plane.craft, s.plane.easy, s.plane.tune, s.plane.active]).toEqual(['swift', null, null, true]);
  });

  it('remembers one value a game, and survives a broken one', () => {
    const w = setUp().open();
    expect(w.load()).toBeNull();
    w.save({ best: 3 });
    expect(w.load()).toEqual({ best: 3 });
    store.set('tl-game-test', '{');
    expect(w.load()).toBeNull();
  });
});

describe('the example game', () => {
  it('can be played with the controls let go, ends, and goes again cleanly', () => {
    const s = setUp(), w = s.open();
    w.fly({ craft: 'roc', easy: true, fair: true });
    const first = new BalloonGame(w);
    s.run(61);
    expect(first.over).toBe(true);
    expect(first.popped).toBeGreaterThan(5);
    first.dispose();
    const second = new BalloonGame(w);
    expect([s.added(), s.hooks.size]).toEqual([1, 1]);
    s.run(20);
    expect(second.popped).toBeGreaterThan(1);
    expect(s.errors).toEqual([]);
  });
});
