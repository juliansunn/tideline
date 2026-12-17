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
    // One decision each (the next waits for frames at the new level).
    run(a, c1, 19.5, 1300); run(b, c2, 40, 2500);
    expect(a.level).toBe(1);
    expect(b.level).toBe(2);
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

  it("doesn't sink when lower levels buy nothing", () => {
    // CPU-bound: 40 ms whatever the level. Two steps down, undone, then left alone.
    const g = new Governor(10, 0), c = { t: 0 };
    run(g, c, 16.7, 2000);
    const seen = new Set<number>();
    const end = c.t + 60000;
    while (c.t < end) { c.t += 40; g.frame(40, c.t); seen.add(g.level); }
    expect(Math.max(...seen)).toBeLessThanOrEqual(4);
    expect(g.level).toBe(0);
  });

  it('keeps stepping down while each step pays', () => {
    // GPU-bound: frame time shrinks with each level; fits at level 4.
    const g = new Governor(10, 0), c = { t: 0 };
    run(g, c, 16.7, 2000);
    const end = c.t + 30000;
    while (c.t < end) { const dt = Math.max(16.7, 30 * 0.88 ** g.level); c.t += dt; g.frame(dt, c.t); }
    expect(g.level).toBeGreaterThanOrEqual(4);
    expect(g.level).toBeLessThanOrEqual(6);
  });

  it('tries past a step that buys nothing when the next one pays', () => {
    // Level 1 scales something that isn't the cost; level 2 and below do help.
    const g = new Governor(10, 0), c = { t: 0 };
    run(g, c, 16.7, 2000);
    const cost = (l: number) => (l <= 1 ? 19.6 : 16.7);
    const end = c.t + 20000;
    while (c.t < end) { const dt = cost(g.level); c.t += dt; g.frame(dt, c.t); }
    expect(g.level).toBe(2);
  });

  it('ignores frames that are not steady (uploads, landing tiles)', () => {
    const g = new Governor(10, 0), c = { t: 0 };
    run(g, c, 16.7, 2000);
    for (let k = 0; k < 600; k++) { const busy = k % 3 !== 0; const dt = busy ? 45 : 16.7; c.t += dt; g.frame(dt, c.t, !busy); }
    expect(g.level).toBe(0);
  });

  it('judges every frame when nothing is steady for long', () => {
    const g = new Governor(10, 0), c = { t: 0 };
    run(g, c, 16.7, 2000);
    const end = c.t + 40000;
    while (c.t < end) { const dt = Math.max(16.7, 30 * 0.88 ** g.level); c.t += dt; g.frame(dt, c.t, false); }
    expect(g.level).toBeGreaterThan(0);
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
