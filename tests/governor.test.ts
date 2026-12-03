import { describe, expect, it } from 'vitest';
import { Governor } from '../src/sim/governor';

// Feed frames of a given interval (ms) for a while; returns the level after.
function run(g: Governor, clock: { t: number }, ms: number, dur: number, jitter = 0) {
  const end = clock.t + dur;
  let i = 0;
  while (clock.t < end) {
    const dt = ms + (i++ % 2 ? jitter : -jitter);
    clock.t += dt;
    g.frame(dt, clock.t);
  }
  return g.level;
}

describe('Governor', () => {
  it('stays put when frames keep up', () => {
    const g = new Governor(8, 0), c = { t: 0 };
    expect(run(g, c, 16.7, 20000)).toBe(0);
  });

  it('steps down further the slower frames are', () => {
    const a = new Governor(8, 0), b = new Governor(8, 0), c1 = { t: 0 }, c2 = { t: 0 };
    run(a, c1, 16.7, 2000); run(b, c2, 16.7, 2000); // learn the refresh rate
    a.frame(22, c1.t += 22); b.frame(40, c2.t += 40);
    run(a, c1, 22, 1400); run(b, c2, 40, 2500);
    expect(a.level).toBeGreaterThanOrEqual(1);
    expect(a.level).toBeLessThanOrEqual(2);
    expect(b.level).toBeGreaterThan(a.level);
  });

  it('ignores the odd long frame', () => {
    const g = new Governor(8, 0), c = { t: 0 };
    for (let k = 0; k < 600; k++) { const dt = k % 20 === 0 ? 120 : 16.7; c.t += dt; g.frame(dt, c.t); }
    expect(g.level).toBe(0);
  });

  it('steps back up after a steady easy spell', () => {
    const g = new Governor(8, 3), c = { t: 0 };
    run(g, c, 16.7, 4000);
    expect(g.level).toBe(3);
    run(g, c, 16.7, 4000);
    expect(g.level).toBe(2);
  });

  it("doesn't pump between a level that fails and the one below", () => {
    // GPU-bound: level 2 and better are too slow (25 ms), level 3 is fine.
    const g = new Governor(8, 3), c = { t: 0 };
    const changes: number[] = [];
    let last = g.level;
    while (c.t < 120000) {
      const dt = g.level <= 2 ? 25 : 16.7;
      c.t += dt;
      g.frame(dt, c.t);
      if (g.level !== last) { changes.push(g.level); last = g.level; }
    }
    // One try up, back down, then left alone for at least the backoff.
    expect(changes.length).toBeLessThanOrEqual(6);
    expect(g.level).toBe(3);
  });

  it('learns a 120 Hz display', () => {
    const g = new Governor(8, 0), c = { t: 0 };
    run(g, c, 8.3, 3000);
    expect(g.period).toBeLessThan(9);
    // 60 fps on a 120 Hz screen is slow (and a level down fixes it).
    const end = c.t + 4000;
    while (c.t < end) { const dt = g.level === 0 ? 16.7 : 8.3; c.t += dt; g.frame(dt, c.t); }
    expect(g.level).toBeGreaterThan(0);
  });
});
