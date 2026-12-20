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

describe('Governor with frame costs (GPU timer)', () => {
  // vsync: an interval is the cost rounded up to whole refresh periods.
  const vsync = (cost: number) => Math.ceil(cost / 16.7 - 1e-6) * 16.7;
  function runCost(g: Governor, c: { t: number }, cost: (l: number) => number, dur: number) {
    const end = c.t + dur;
    let k = 0;
    while (c.t < end) { const x = cost(g.level) + (k++ % 2 ? 0.3 : -0.3); const dt = vsync(x); c.t += dt; g.frame(dt, c.t, true, x); }
    return g.level;
  }

  it("keeps a step that trims a little under vsync (issue #60)", () => {
    // Rung 0 costs 18.5 ms (frames snap to 33), each rung below ~1 ms less:
    // each rung gains; rung 2 (16.1 ms) makes every vsync. Intervals alone saw no gain at rung 1.
    const g = new Governor(10, 0), c = { t: 0 };
    runCost(g, c, () => 10, 2000);
    const seen = new Set<number>();
    const end = c.t + 60000;
    while (c.t < end) { runCost(g, c, (l) => 18.5 - l * 1.2, 100); seen.add(g.level); }
    expect(g.level).toBe(2);
    expect(Math.max(...seen)).toBeLessThanOrEqual(3);
  });

  it("doesn't step down for frames lost elsewhere (other apps on the GPU)", () => {
    // Drawing costs 8 ms, but frames come every 33 ms: a level down buys nothing.
    const g = new Governor(10, 0), c = { t: 0 };
    let end = c.t + 30000;
    while (c.t < end) { c.t += 16.7; g.frame(16.7, c.t, true, 8); }
    end = c.t + 30000;
    while (c.t < end) { c.t += 33.4; g.frame(33.4, c.t, true, 8); }
    expect(g.level).toBe(0);
  });

  it('climbs back quickly from a cautious start', () => {
    const g = new Governor(10, 9), c = { t: 0 };
    runCost(g, c, (l) => 6 / 0.88 ** (9 - l), 25000);
    expect(g.level).toBeLessThanOrEqual(4);
    // and settles where there's still room for the level above's cost
    runCost(g, c, (l) => 6 / 0.88 ** (9 - l), 60000);
    expect(g.level).toBe(3);
  });

  it('never steps down while loading, and judges afresh after', () => {
    const g = new Governor(10, 0), c = { t: 0 };
    g.holdDown = true;
    // Loading: 40 ms frames, hitches and all.
    runCost(g, c, () => 40, 20000);
    const end = c.t + 3000;
    while (c.t < end) { c.t += 70; g.frame(70, c.t, true, 70); }
    expect(g.level).toBe(0);
    // Loaded (the engine restarts judging then), and it holds: stays.
    g.holdDown = false;
    g.reset(c.t);
    expect(runCost(g, c, () => 14, 20000)).toBe(0);
    // Loaded and really slow: down it goes.
    expect(runCost(g, c, (l) => 22 * 0.88 ** l, 20000)).toBeGreaterThan(0);
  });

  it('may still step up while loading', () => {
    const g = new Governor(10, 5), c = { t: 0 };
    g.holdDown = true;
    expect(runCost(g, c, () => 5, 20000)).toBeLessThan(5);
  });

  it('calls frames that keep coming late contended (not a level to remember)', () => {
    const g = new Governor(10, 0), c = { t: 0 };
    expect(g.contended).toBe(true); // too soon to say
    runCost(g, c, () => 12, 15000);
    expect(g.contended).toBe(false);
    // Another app on the GPU: frames late, drawing cheap.
    const end = c.t + 15000;
    while (c.t < end) { c.t += 33.4; g.frame(33.4, c.t, true, 8); }
    expect(g.level).toBe(0);
    expect(g.contended).toBe(true);
  });

  it("doesn't step down when the timer reads over budget but frames make every vsync (M5, #60)", () => {
    // Quiet Retina M5 at rung 0: GPU time 9-18 ms (p75 ~16), yet 60 fps with no late frame.
    const g = new Governor(10, 0), c = { t: 0 };
    let k = 0;
    const end = c.t + 60000;
    while (c.t < end) { const x = [9, 16, 16.5, 12, 17.7, 15.5][k++ % 6]; c.t += 16.7; g.frame(16.7, c.t, true, x); }
    expect(g.level).toBe(0);
  });

  it('stays at the best level when it has frame time to spare', () => {
    const g = new Governor(10, 0), c = { t: 0 };
    expect(runCost(g, c, () => 14.5, 30000)).toBe(0);
  });

  it('steps up only with room for the level above', () => {
    // Level 2 costs 13 ms: frames make 60 fps, but level 1 (~14.8) would not leave a margin.
    const g = new Governor(10, 2), c = { t: 0 };
    expect(runCost(g, c, (l) => 13 / 0.88 ** (2 - l), 30000)).toBe(2);
    // With real headroom it climbs.
    const h = new Governor(10, 2), d = { t: 0 };
    expect(runCost(h, d, (l) => 9 / 0.88 ** (2 - l), 30000)).toBe(0);
  });

  it("doesn't flap between levels when one is right at the edge", () => {
    const g = new Governor(10, 0), c = { t: 0 };
    runCost(g, c, () => 10, 2000);
    let changes = 0, last = g.level;
    const end = c.t + 120000;
    while (c.t < end) { runCost(g, c, (l) => 17 * 0.88 ** l, 100); if (g.level !== last) { changes++; last = g.level; } }
    expect(changes).toBeLessThanOrEqual(5);
    expect(g.level).toBeGreaterThanOrEqual(1);
  });

  it('aims for 30 fps with a 33 ms floor (phones)', () => {
    const g = new Governor(10, 3, 1000 / 30), c = { t: 0 };
    runCost(g, c, () => 10, 1000);
    // 27 ms frames at level 3 hold 30 fps: no reason to lose quality (nor room for level 2).
    expect(runCost(g, c, (l) => 27 * 0.88 ** (l - 3), 20000)).toBe(3);
    // 45 ms does not.
    expect(runCost(g, c, (l) => 45 * 0.88 ** (l - 3), 20000)).toBeGreaterThan(3);
  });

  it('reacts to sustained GPU overload late in an otherwise easy window', () => {
    const g = new Governor(10, 0);
    let t = 0;
    for (let i = 0; i < 105; i++) g.frame(16.7, t += 16.7, true, 10);
    for (let i = 0; i < 2; i++) g.frame(70, t += 70, true, 66);
    expect(g.level).toBe(0);
    expect(g.frame(70, t += 70, true, 66)).toBe(2);
    for (let i = 0; i < 15; i++) g.frame(70, t += 70, true, 66);
    expect(g.level).toBe(2); // still settling
  });

  it('keeps quality for isolated spikes and for long frames with cheap drawing', () => {
    const g = new Governor(10, 0);
    let t = 0;
    for (let i = 0; i < 300; i++) {
      const dt = i % 20 === 0 ? 70 : 16.7;
      g.frame(dt, t += dt, true, dt === 70 ? 65 : 16);
    }
    expect(g.level).toBe(0);
    for (let i = 0; i < 120; i++) g.frame(70, t += 70, true, 8);
    expect(g.level).toBe(0);
  });

  it('rolls back even emergency descents if they buy no frame time', () => {
    const g = new Governor(10, 0);
    let t = 0, worst = 0;
    for (let i = 0; i < 200; i++) {
      g.frame(70, t += 70, true, 66);
      worst = Math.max(worst, g.level);
    }
    expect(worst).toBe(4);
    expect(g.level).toBe(0);
  });
});
