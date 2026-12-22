import { describe, expect, it, vi, beforeAll } from 'vitest';
import * as THREE from 'three';

// No models in node: the loader fails quietly and the craft flies without one.
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { loadAsync() { return Promise.reject(new Error('no models in tests')); } } }));

import { Aircraft } from '../src/sim/aircraft';
import { CRAFTS } from '../src/sim/craft';
import type { Scene } from '../src/sim/scene';

beforeAll(() => {
  (globalThis as unknown as { window: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
});

/** A flat world: ground at 'ground' m, sea at 0, local x/z = lon/lat. */
function world(ground = 50) {
  const s = {
    shared: {}, layers: new THREE.Group(), flying: false, exag: 1, level: 0,
    camera: { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0.4, distance: 3000 },
    rig: { cancelMove() {}, easeFromHere() {} }, flyLook: { yaw: 0, pitch: 0, held: false },
    farField: { lonLat: (x: number, z: number) => [x, z], toLocal: (lon: number, lat: number) => [lon, lat] },
    groundAt: () => ground,
  };
  return s as unknown as Scene;
}

const fly = (a: Aircraft, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 60) a.update(1 / 60); };

describe('flight', () => {
  it('hands off, every craft flies straight and level at its cruise', () => {
    for (const c of CRAFTS) {
      const s = world();
      const a = new Aircraft(s);
      a.setCraft(c.id);
      a.start();
      const f0 = a.state();
      fly(a, 20);
      const f = a.state();
      expect(Math.abs(f.altFt - f0.altFt), c.id).toBeLessThan(5);
      expect(f.knots / 1.944, c.id).toBeCloseTo(c.cruise, 0);
    }
  });

  it('diving into the ground is a crash, then it flies again above it', () => {
    for (const c of CRAFTS.filter((k) => k.stall)) {
      const a = new Aircraft(world());
      a.setCraft(c.id);
      a.start();
      a.stick = { pitch: -1, roll: 0, yaw: 0 };
      let t = 0;
      while (!a.state().crashed && t < 60) { a.update(1 / 60); t += 1 / 60; }
      expect(a.state().crashed, c.id).toBe(true);
      a.stick = { pitch: 0, roll: 0, yaw: 0 };
      fly(a, 4);
      const f = a.state();
      expect(f.crashed, c.id).toBe(false);
      expect(f.aglFt / 3.281, c.id).toBeGreaterThan(200);
      expect(f.knots / 1.944, c.id).toBeCloseTo(c.cruise, 0);
    }
  });

  it('F on the unicorn toots: a sound, a push, and puffs that clear; other craft just slow down', () => {
    const keys: Record<string, (e: unknown) => void> = {};
    const add = vi.spyOn(window, 'addEventListener').mockImplementation(((k: string, f: (e: unknown) => void) => { keys[k] = f; }) as never);
    const press = () => keys.keydown({ code: 'KeyF', key: 'f', timeStamp: 0, target: {}, preventDefault() {} });
    for (const id of ['unicorn', 'dragon'] as const) {
      const a = new Aircraft(world()), puffs = (a as unknown as { puffs: { count: number } }).puffs;
      const heard = vi.fn();
      a.onToot = heard;
      a.setCraft(id);
      a.start();
      const v = a.state().knots;
      press();
      a.update(1 / 60);
      const toots = id === 'unicorn';
      expect(heard, id).toHaveBeenCalledTimes(toots ? 1 : 0);
      expect(a.state().knots > v + 5, id).toBe(toots);
      fly(a, 0.5);
      expect(puffs.count > 10, id).toBe(toots);
      fly(a, 3);
      expect(puffs.count, id).toBe(0);
      if (!toots) expect(a.state().knots).toBeLessThan(v);
    }
    add.mockRestore();
  });

  it('a level, gentle touchdown lands, rolls to a stop, and takes off again', () => {
    const a = new Aircraft(world());
    a.start();
    a.nudgeSpeed(-1);
    a.stick = { pitch: -0.25, roll: 0, yaw: 0 };
    fly(a, 120);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 20);
    expect(a.state().onGround).toBe(true);
    expect(a.state().knots).toBeLessThan(2);
    a.nudgeSpeed(1);
    fly(a, 12);
    a.stick = { pitch: 0.6, roll: 0, yaw: 0 };
    fly(a, 5);
    expect(a.state().onGround).toBe(false);
    expect(a.state().crashed).toBe(false);
    expect(a.state().aglFt).toBeGreaterThan(100);
  });

  it('water: floats land on it, wheels crash', () => {
    for (const [id, crashed] of [['pelican', false], ['skylark', true]] as const) {
      const a = new Aircraft(world(-5));
      a.setCraft(id);
      a.start();
      a.nudgeSpeed(-1);
      a.stick = { pitch: -0.25, roll: 0, yaw: 0 };
      let t = 0;
      while (!a.state().crashed && !a.state().onGround && t < 120) { a.update(1 / 60); t += 1 / 60; }
      expect(a.state().crashed, id).toBe(crashed);
    }
  });

  it('holds its height over hills: the ground below never moves it', () => {
    const s = world(0);
    (s as unknown as { groundAt: (x: number, z: number) => number }).groundAt = (_x, z) => 200 + 190 * Math.sin(z / 300);
    const a = new Aircraft(s);
    a.start();
    const y0 = a.state().altFt;
    for (let t = 0; t < 60; t += 1 / 60) { a.update(1 / 60); expect(Math.abs(a.state().altFt - y0)).toBeLessThan(1); }
  });

  it('sharper ground loading in above the craft lifts it, without a crash', () => {
    let g = 0;
    const s = world(0);
    (s as unknown as { groundAt: () => number }).groundAt = () => g;
    const a = new Aircraft(s);
    a.start();
    g = 600;
    fly(a, 1);
    expect(a.state().crashed).toBe(false);
    expect(a.state().aglFt).toBeGreaterThan(0);
  });

  it('let go of a climb and it levels off', () => {
    const a = new Aircraft(world(0));
    a.start();
    a.stick = { pitch: 1, roll: 0, yaw: 0 };
    fly(a, 3);
    expect(a.state().climbFpm / 196.85).toBeGreaterThan(20);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 3);
    expect(Math.abs(a.state().climbFpm / 196.85)).toBeLessThan(0.5);
  });

  it('a held turn comes back level when let go', () => {
    const a = new Aircraft(world());
    a.start();
    a.stick = { pitch: 0, roll: 1, yaw: 0 };
    fly(a, 3);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 4);
    const q = (a as unknown as { q: THREE.Quaternion }).q;
    const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
    expect(Math.abs(e.z)).toBeLessThan(0.03);
  });

  it('a full-stick circle takes 8-30 s for every craft', () => {
    for (const c of CRAFTS) {
      const a = new Aircraft(world(0));
      a.setCraft(c.id);
      a.start();
      a.stick = { pitch: 0, roll: 1, yaw: 0 };
      const h = (a as unknown as { fm: { heading: number } }).fm;
      const h0 = h.heading;
      let t = 0;
      while (t < 60 && Math.abs(h.heading - h0) < Math.PI * 2) { a.update(1 / 60); t += 1 / 60; }
      expect(t, c.id).toBeGreaterThan(8);
      expect(t, c.id).toBeLessThan(30);
    }
  });

  it('flying into a hill is a crash: nothing steers round it', () => {
    const s = world(0);
    (s as unknown as { groundAt: (x: number, z: number) => number }).groundAt = (_x, z) => (z < -6000 && z > -8000 ? 900 : 0);
    const a = new Aircraft(s);
    a.start(); // toward -z, clear of the first 5 km only
    let crashed = false;
    for (let t = 0; t < 150 && !crashed; t += 1 / 60) { a.update(1 / 60); crashed = a.state().crashed; }
    expect(crashed).toBe(true);
    fly(a, 3);
    expect(a.state().altFt / 3.281).toBeGreaterThan(1100); // back above the hill
  });

  it('the hovering craft stop, hover in place, and set down gently', () => {
    for (const id of ['chopper', 'airtaxi'] as const) {
      const a = new Aircraft(world(50));
      a.setCraft(id);
      a.start();
      a.nudgeSpeed(-1); // as slow as it goes: zero
      fly(a, 15);
      const p0 = a.state();
      fly(a, 5);
      const p1 = a.state();
      expect(p1.knots, id).toBeLessThan(0.5);
      expect(Math.hypot(p1.lat - p0.lat, p1.lon - p0.lon), id).toBeLessThan(2); // metres in the flat test world
      expect(Math.abs(p1.altFt - p0.altFt), id).toBeLessThan(3);
      a.stick = { pitch: -1, roll: 0, yaw: 0 }; // pushed: descend
      fly(a, 120);
      const f = a.state();
      expect(f.onGround, id).toBe(true);
    }
  });

  // What's drawn: nose above the horizon and right bank (degrees), and the heading (rad).
  const look = (a: Aircraft) => {
    const { q, fm } = a as unknown as { q: THREE.Quaternion; fm: { heading: number; bank: number; speed: number } };
    const nose = Math.asin(new THREE.Vector3(0, 0, -1).applyQuaternion(q).y) * 57.3;
    return { nose, bank: fm.bank * 57.3, heading: fm.heading, speed: fm.speed };
  };
  const airborne = (id: (typeof CRAFTS)[number]['id'] = 'skylark', ground = 0) => {
    const a = new Aircraft(world(ground));
    a.setCraft(id);
    a.start();
    return a;
  };
  const turnRate = (a: Aircraft) => { const h = look(a).heading; fly(a, 0.5); return Math.abs(look(a).heading - h) / 0.5; };

  it('pulling up in a turn turns tighter, either way; the nose stays near the horizon', () => {
    for (const c of CRAFTS) for (const roll of [-1, 1]) {
      const a = airborne(c.id);
      a.stick = { pitch: 0, roll, yaw: 0 };
      fly(a, 3);
      const easy = turnRate(a);
      a.stick = { pitch: 1, roll, yaw: 0 };
      for (let t = 0; t < 5; t += 1 / 60) { a.update(1 / 60); expect(look(a).nose, c.id).toBeLessThan(12); }
      expect(turnRate(a) / easy, c.id).toBeGreaterThan(1.6);
      expect(Math.sign(look(a).bank), c.id).toBe(roll);
    }
  });

  it('turn and pull pressed together, or the turn added to a climb, is a turn too', () => {
    const a = airborne();
    a.stick = { pitch: 1, roll: 1, yaw: 0 };
    for (let t = 0; t < 5; t += 1 / 60) { a.update(1 / 60); expect(look(a).nose).toBeLessThan(15); }
    const b = airborne();
    b.stick = { pitch: 1, roll: 0, yaw: 0 };
    fly(b, 3);
    expect(look(b).nose).toBeGreaterThan(35);
    b.stick = { pitch: 1, roll: -1, yaw: 0 };
    fly(b, 4);
    expect(look(b).nose).toBeLessThan(10);
  });

  it('keep pulling with the roll let go and the turn holds; let go of both and it levels', () => {
    const a = airborne();
    a.stick = { pitch: 0, roll: 1, yaw: 0 };
    fly(a, 2);
    a.stick = { pitch: 1, roll: 0, yaw: 0 };
    fly(a, 5);
    expect(look(a).bank).toBeGreaterThan(50);
    expect(look(a).nose).toBeLessThan(12);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 4);
    expect(Math.abs(look(a).bank)).toBeLessThan(2);
    expect(Math.abs(a.state().climbFpm)).toBeLessThan(100);
  });

  it('a gentle bank and a pull is a climbing turn; a push in a turn goes down', () => {
    const a = airborne();
    a.stick = { pitch: 0.6, roll: 0.25, yaw: 0 };
    fly(a, 3);
    expect(look(a).nose).toBeGreaterThan(15);
    expect(look(a).bank).toBeGreaterThan(10);
    const b = airborne();
    b.stick = { pitch: -0.5, roll: 1, yaw: 0 };
    fly(b, 3);
    expect(b.state().climbFpm).toBeLessThan(-1000);
  });

  it('nothing jerks: roll, pitch and turn all build up, whatever the stick does', () => {
    for (const c of CRAFTS) {
      const a = airborne(c.id);
      const q = (a as unknown as { q: THREE.Quaternion }).q, was = q.clone();
      let rate = 0;
      for (const [pitch, roll] of [[0, 1], [1, 1], [1, -1], [1, 0], [-1, 0], [0, 0], [0, -1], [-1, 1], [0, 0]]) {
        a.stick = { pitch, roll, yaw: 0 };
        for (let t = 0; t < 1.5; t += 1 / 60) {
          was.copy(q);
          a.update(1 / 60);
          const now = q.angleTo(was) * 60;
          expect(Math.abs(now - rate), c.id).toBeLessThan(0.75); // rad/s in one frame
          rate = now;
        }
        if (a.state().crashed) break;
      }
    }
  });

  it('flies the same at 20 and at 120 frames a second', () => {
    const at = (fps: number) => {
      const a = airborne();
      for (const [pitch, roll] of [[0, 1], [1, 1], [0, 0], [1, 0], [0, -1]]) {
        a.stick = { pitch, roll, yaw: 0 };
        for (let i = 0; i < 2 * fps; i++) a.update(1 / fps);
      }
      return { ...look(a), alt: a.state().altFt / 3.281 };
    };
    const slow = at(20), fast = at(120);
    expect(Math.abs(slow.heading - fast.heading)).toBeLessThan(0.1);
    expect(Math.abs(slow.alt - fast.alt)).toBeLessThan(5);
    expect(Math.abs(slow.bank - fast.bank)).toBeLessThan(2);
  });

  it('takes off without a jump in speed', () => {
    const a = airborne('skylark', 50);
    a.nudgeSpeed(-1);
    a.stick = { pitch: -0.25, roll: 0, yaw: 0 };
    fly(a, 120);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 20);
    expect(a.state().onGround).toBe(true);
    a.nudgeSpeed(1);
    a.stick = { pitch: 1, roll: 0, yaw: 0 };
    let v = look(a).speed;
    for (let t = 0; t < 12; t += 1 / 60) { a.update(1 / 60); expect(Math.abs(look(a).speed - v)).toBeLessThan(0.5); v = look(a).speed; }
    expect(a.state().onGround).toBe(false);
  });

  it("the rider's view banks with the craft, the chase view stays level", () => {
    const s = world(0), a = new Aircraft(s);
    a.start();
    a.stick = { pitch: 0, roll: 1, yaw: 0 };
    fly(a, 2);
    expect(s.camera.roll).toBe(0);
    a.view = 'cockpit';
    fly(a, 0.1);
    expect(s.camera.roll!).toBeLessThan(-0.7); // right bank: the view tips clockwise
  });

  it('behind the Skylark\'s dash, level flight looks a few degrees down at the ground ahead', () => {
    const s = world(0), a = new Aircraft(s);
    a.start();
    a.view = 'cockpit';
    fly(a, 1);
    expect(s.camera.pitch * 180 / Math.PI).toBeCloseTo(7, 0);
    expect(s.camera.roll!).toBeCloseTo(0, 3);
  });

  it('terrain drawn taller while flying: the map leaves the camera to the aircraft', async () => {
    const { MapNav } = await import('../src/sim/nav');
    const s = { exag: 1.2, flying: true, camera: { target: [0, 100, 0] } };
    const nav = Object.assign(Object.create(MapNav.prototype), { scene: s, exag: 1 });
    nav.settle(1 / 60, 0);
    expect(s.camera.target[1]).toBe(100);
  });

  function type(a: Aircraft, letters: string, options = {}) {
    for (const key of letters) {
      const event = { key, code: 'Key' + key.toUpperCase(), target: {}, timeStamp: 100, preventDefault() {}, ...options };
      a['down'](event as KeyboardEvent);
      a['up'](event as KeyboardEvent);
    }
  }

  it('ZOOM takes the saucer 5 km in a second, then restores cruise or stops with H', () => {
    const a = airborne('saucer');
    const cruise = a.state().knots;
    type(a, 'ZOOM');
    for (let i = 0; i < 10; i++) a.update(0.1);
    expect(a.state().lat).toBeCloseTo(-5000);
    expect(a.state().knots).toBeCloseTo(5000 * 1.944);
    type(a, 'zoom');
    expect(a.state().knots).toBe(cruise);
    type(a, 'zoomh');
    fly(a, 1);
    expect(a.state().warp).toBe(false);
    expect(a.state().lat).toBeCloseTo(-5000);
  });

  it('requires deliberate typing in the saucer and clears warp when changing rides or leaving flight', () => {
    const a = airborne('swift');
    type(a, 'zoom');
    expect(a.state().warp).toBe(false);
    a.setCraft('saucer');
    type(a, 'zoom', { metaKey: true });
    expect(a.state().warp).toBe(false);
    type(a, 'zo');
    type(a, 'o', { repeat: true });
    type(a, 'm');
    expect(a.state().warp).toBe(false);
    type(a, 'zoo');
    type(a, 'm', { timeStamp: 3000 });
    expect(a.state().warp).toBe(false);
    type(a, 'zoom');
    expect(a.state().warp).toBe(true);
    a.setCraft('skylark');
    expect(a.state().warp).toBe(false);
    a.setCraft('saucer');
    type(a, 'zoom');
    a.stop();
    a.start();
    expect(a.state().warp).toBe(false);
  });

  it('warp still hits narrow ridges and switches off on impact', () => {
    const s = world(0);
    const a = new Aircraft(s);
    a.setCraft('saucer');
    a.start();
    s.groundAt = (_x, z) => z < -115 && z > -135 ? 900 : 0;
    type(a, 'zoom');
    a.update(0.1);
    expect(a.state().crashed).toBe(true);
    expect(a.state().warp).toBe(false);
  });

  it('browser shortcuts are left alone, and Cmd let go lets go of every key', () => {
    const a = airborne() as unknown as { down(e: unknown): void; up(e: unknown): void; keys: Set<string> };
    let stopped = 0;
    const key = (code: string, more = {}) => ({ code, key: code, target: {}, preventDefault: () => { stopped++; }, ...more });
    a.down(key('KeyR', { metaKey: true }));
    expect(stopped).toBe(0);
    a.down(key('KeyD'));
    expect(a.keys.has('KeyD')).toBe(true);
    a.up(key('MetaLeft', { key: 'Meta' }));
    expect(a.keys.size).toBe(0);
  });

  it('hold course keeps a turn and a descent with the stick let go, until it is touched', () => {
    const a = airborne();
    a.stick = { pitch: -0.3, roll: 0.5, yaw: 0 };
    fly(a, 2);
    const bank = () => (a as unknown as { fm: { bank: number; gamma: number } }).fm;
    const was = { bank: bank().bank, gamma: bank().gamma };
    a.toggleHold();
    fly(a, 0.3); // still on the stick when it's pressed: that doesn't let go of it
    expect(a.state().holding).toBe(true);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 3);
    expect(bank().bank).toBeCloseTo(was.bank, 1);
    expect(bank().gamma).toBeCloseTo(was.gamma, 1);
    a.stick = { pitch: 0, roll: -0.5, yaw: 0 };
    fly(a, 0.1);
    expect(a.state().holding).toBe(false);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 5);
    expect(bank().bank).toBeCloseTo(0, 1);
  });

  it('flying into a building is a crash that says so; one that loads in around it is not', () => {
    const a = airborne();
    const z0 = a.state().lat;
    // A wall across the way, 300 m ahead (heading 0 is -z).
    let on = true;
    const tower = { hitAt: (_x: number, _y: number, z: number) => (on && z < z0 - 300 && z > z0 - 340 ? 'building' as const : null), roofAt: () => null };
    const b = airborne();
    let hit: string | null = null;
    b.solids = tower;
    for (let t = 0; t < 15 && !hit; t += 1 / 60) { b.update(1 / 60); hit = b.state().struck; }
    expect(hit).toBe('building');
    const c = airborne();
    on = false;
    c.solids = tower;
    while (c.state().lat > z0 - 315) c.update(1 / 60);
    on = true;
    for (let t = 0; t < 5; t += 1 / 60) { c.update(1 / 60); expect(c.state().crashed).toBe(false); }
  });

  it('a hovering craft can land on a flat roof and fly off it', () => {
    const a = new Aircraft(world(0));
    a.setCraft('chopper' as never);
    a.start();
    const roof = 40;
    a.solids = { hitAt: (_x, y) => (y < roof - 0.3 ? 'building' : null), roofAt: (_x, _z, y) => (roof <= y ? roof : null) };
    a.nudgeSpeed(-1);
    a.stick = { pitch: -0.5, roll: 0, yaw: 0 };
    let t = 0;
    while (!a.state().onGround && !a.state().crashed && t < 120) { a.update(1 / 60); t += 1 / 60; }
    expect(a.state().crashed).toBe(false);
    expect(a.state().onGround).toBe(true);
    expect(a.state().altFt / 3.281).toBeGreaterThan(roof);
    a.stick = { pitch: 1, roll: 0, yaw: 0 };
    fly(a, 3);
    expect(a.state().onGround).toBe(false);
    expect(a.state().crashed).toBe(false);
  });

  it('the chase camera comes in front of a building behind the craft, then goes back out', () => {
    const s = world(0), a = new Aircraft(s);
    a.start();
    fly(a, 1);
    const full = s.camera.distance;
    let wall = true;
    // a wall 12 m behind the craft (it flies towards -z, the camera trails at +z)
    a.solids = { hitAt: (_x, _y, z) => (wall && z > a.state().lat + 12 && z < a.state().lat + 40 ? 'building' : null), roofAt: () => null };
    fly(a, 0.1);
    expect(s.camera.distance).toBeLessThan(12);
    wall = false;
    fly(a, 4);
    expect(s.camera.distance).toBeCloseTo(full, 0);
  });
});
