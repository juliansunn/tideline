import { describe, expect, it } from 'vitest';
import { BoatModel, CarModel, type Controls } from '../src/sim/rideModel';
import { RoadIndex } from '../src/sim/roadIndex';
import { step } from '../src/sim/cars';

const DT = 1 / 60, ROAD = { grip: 1, pace: 1, slope: 0 };
const go = (o: Partial<Controls>): Controls => ({ throttle: 0, steer: 0, brake: false, ...o });
const run = (s: number, f: () => void) => { for (let t = 0; t < s; t += DT) f(); };

describe('car', () => {
  it('gets up to speed, brakes to a stop, and only then reverses', () => {
    const c = new CarModel();
    run(8, () => c.step(DT, go({ throttle: 1 }), ROAD));
    expect(c.ahead).toBeGreaterThan(27);
    run(1, () => c.step(DT, go({ throttle: -1 }), ROAD));
    expect(c.ahead).toBeGreaterThan(5);
    run(8, () => c.step(DT, go({ throttle: -1 }), ROAD));
    expect(c.ahead).toBeLessThan(-3);
  });
  it('steers right to the right, and slides with the handbrake on', () => {
    const c = new CarModel();
    c.vz = -18; // north
    let grip = 0, slide = 0;
    run(1, () => { c.step(DT, go({ steer: 1, throttle: 0.3 }), ROAD); grip = Math.max(grip, Math.abs(c.side)); });
    expect(c.vx).toBeGreaterThan(2); // east
    const d = new CarModel();
    d.vz = -18;
    run(1, () => { d.step(DT, go({ steer: 1, brake: true }), ROAD); slide = Math.max(slide, Math.abs(d.side)); });
    expect(slide).toBeGreaterThan(grip + 2);
  });
  it('stands still on the flat, and slows off the road', () => {
    const c = new CarModel();
    run(3, () => c.step(DT, go({}), ROAD));
    expect(c.speed).toBe(0);
    c.vz = -40;
    run(4, () => c.step(DT, go({ throttle: 1 }), { grip: 0.6, pace: 0.4, slope: 0 }));
    expect(c.speed).toBeLessThan(26);
  });
});

describe('boat', () => {
  it('climbs onto the plane bow up, tops out, and drifts to a stop', () => {
    const b = new BoatModel();
    let trim = 0;
    run(20, () => { b.step(DT, go({ throttle: 1 })); trim = Math.max(trim, b.trim); });
    expect(b.ahead).toBeGreaterThan(17);
    expect(b.ahead).toBeLessThan(23);
    expect(trim).toBeGreaterThan(b.trim + 0.04);
    run(30, () => b.step(DT, go({})));
    expect(b.speed).toBeLessThan(1);
  });
  it('skids round a turn, leaning into it', () => {
    const b = new BoatModel();
    b.vz = -15;
    run(1.5, () => b.step(DT, go({ throttle: 0.8, steer: 1 })));
    expect(b.heel).toBeGreaterThan(0.1);
    expect(b.vx).toBeGreaterThan(1);
    expect(b.side).toBeLessThan(-1); // still going the old way
  });
});

describe('roads', () => {
  const head = (n: number, bridge: number) => [n, 3, 0, 12, bridge, 0.5, 0, 1];
  const roads = new Float32Array([...head(3, 0), 0, 5, 100, 100, 5, 100, 300, 5, 100, ...head(2, 1), 200, 10, 0, 200, 20, 200]);
  const ix = new RoadIndex();
  ix.set([{ key: 'a', roads, ox: 1000, oz: 0, kx: 1, kz: 1 }]);
  it('finds the road beside a point, in local metres', () => {
    const [r] = ix.near(1050, 104, 20);
    expect(r.d).toBeCloseTo(4);
    expect([r.x, r.z, r.half, r.deck]).toEqual([1050, 100, 6, null]);
    expect(ix.near(1050, 160, 20)).toEqual([]);
  });
  it("gives a bridge its deck's height", () => {
    expect(ix.near(1201, 150, 5)[0].deck).toBeCloseTo(17.5);
  });
  it('lists the pieces of road about a point, to keep the grass off them', () => {
    const got = new Set<string>();
    ix.pieces(1190, 100, 30, (x0, z0, x1, z1, half, bridge) => got.add([x0, z0, x1, z1, half, bridge].join()));
    expect([...got].sort()).toEqual(['1000,100,1100,100,6,false', '1100,100,1300,100,6,false', '1200,0,1200,200,6,true'].filter((k) => !k.startsWith('1000')));
  });
});

describe('traffic', () => {
  it('stops behind a car standing in its lane', () => {
    const cum = new Float32Array([0, 300]);
    const lane = { cls: 3, pts: new Float32Array([0, 0, 0, 300, 0, 0]), cum, L: 300, bridge: false, seed: 0.5, busy: 1, deck: null, x0: 0, z0: 0, x1: 300, z1: 0, n: 1, v: 15, stops: [], cars: [{ s: 50, v: 15, h: 0.9, done: -1, wait: 0, brake: false }] };
    for (let t = 0; t < 30; t += DT) step(lane, DT, t, { s: 200, v: 0 });
    expect(lane.cars[0].s).toBeGreaterThan(180);
    expect(lane.cars[0].s + 2.3).toBeLessThan(200);
  });
});
