import { describe, expect, it } from 'vitest';
import { overrideFrame } from '../src/sim/cloudDeck';
import { totalCover } from '../src/sim/weatherField';

const frame = () => Float32Array.from([0.8, 0.6, 0.4, 5, 0.3, 0.2, 0.9, 0.5]);

describe('overrideFrame (sandbox weather over the live deck)', () => {
  it('clear skies empties every cell and the storm cells', () => {
    const f = frame(), storms = Float32Array.from([0.7, 0.2]);
    overrideFrame(f, storms, 0, 0);
    expect([...f]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect([...storms]).toEqual([0, 0]);
  });
  it('splits a cloud amount so the total cover matches it', () => {
    for (const c of [0.25, 0.5, 0.9, 1]) {
      const f = frame();
      overrideFrame(f, new Float32Array(2), c);
      expect(totalCover({ low: f[0], mid: f[1], high: f[2], rainMm: f[3] })).toBeCloseTo(c, 5);
      expect(f[3]).toBe(5); // rain untouched when not overridden
    }
  });
  it('leaves cover alone when only rain is set', () => {
    const f = frame();
    overrideFrame(f, new Float32Array(2), undefined, 8);
    expect([f[0], f[1], f[2], f[3], f[7]]).toEqual([...frame().slice(0, 3), 8, 8]);
  });
});
