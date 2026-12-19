import { describe, expect, it } from 'vitest';
import { LoadModel, STAGES, STALL_MS, stageFrac } from '../src/lib/loadProgress';

const names = STAGES.map((s) => s.until);
/** Walk a load: stage ends at these times (ms), the bar sampled every 16 ms. */
function run(ends: number[], extra: Array<[number, string]> = []) {
  const m = new LoadModel();
  const events = [...ends.map((t, i) => [t, names[i]] as [number, string]), ...extra].sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  let e = 0;
  for (let t = 0; t <= ends.at(-1)! + 16; t += 16) {
    while (e < events.length && events[e][0] <= t) { m.event(events[e][1], events[e][0]); e++; }
    out.push(m.shown(t));
  }
  return { m, out };
}

describe('loading progress', () => {
  it('weights sum to 1', () => {
    expect(STAGES.reduce((a, s) => a + s.weight, 0)).toBeCloseTo(1, 6);
  });

  it('never goes back, stays below 1 until done, then is exactly 1', () => {
    const { m, out } = run([300, 320, 1900, 2000, 2250, 3400], [[500, 'net'], [600, 'net'], [2600, 'net']]);
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1]);
    expect(Math.max(...out.slice(0, -2))).toBeLessThan(1);
    expect(m.done).toBe(true);
    expect(out.at(-1)).toBe(1);
  });

  it('tracks the wait on a typical load: about half shown at half time', () => {
    const ends = [300, 320, 1900, 2000, 2250, 3350];
    const { out } = run(ends);
    const at = (f: number) => out[Math.floor((ends.at(-1)! * f) / 16)];
    expect(at(0.5)).toBeGreaterThan(0.4);
    expect(at(0.5)).toBeLessThan(0.6);
    expect(at(0.25)).toBeGreaterThan(0.15);
    expect(at(0.75)).toBeLessThan(0.85);
  });

  it('keeps moving when a stage overruns, but never past the next stage', () => {
    const m = new LoadModel();
    m.event('Scripts loaded', 0);
    m.event('Sketching the land', 0);
    const base = STAGES[0].weight + STAGES[1].weight, w = STAGES[2].weight;
    const a = m.target(STAGES[2].ms * 1.5), b = m.target(STAGES[2].ms * 2.5);
    expect(b).toBeGreaterThan(a);
    expect(m.target(1e7)).toBeLessThanOrEqual(base + w * 0.95 + 1e-9);
    expect(stageFrac(1e9)).toBeLessThanOrEqual(0.95 + 1e-9);
  });

  it('says it is stalled only after nothing real happened for a while', () => {
    const m = new LoadModel();
    m.event('Scripts loaded', 100);
    m.event('Sketching the land', 120);
    expect(m.stalled(120 + STALL_MS - 1)).toBeNull();
    expect(m.stalled(120 + STALL_MS + 1)).toMatch(/map data/);
    m.event('net', 120 + STALL_MS + 2);
    expect(m.stalled(120 + STALL_MS + 3)).toBeNull();
  });

  it('ignores stages out of order and starts again for a new place', () => {
    const m = new LoadModel();
    for (const n of names) m.event(n, 100);
    expect(m.done).toBe(true);
    m.event('Loading the view', 200); // after done: a new load from there
    expect(m.done).toBe(false);
    expect(m.label).toBe(STAGES[4].label);
    m.event('Scripts loaded', 300); // earlier stage while loading: ignored
    expect(m.label).toBe(STAGES[4].label);
  });
});
