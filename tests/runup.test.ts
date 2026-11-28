import { describe, expect, it } from 'vitest';
import { findOceanSeeds, flood } from '../src/sim/flood';

// Sea along the west edge, a gentle beach rising east. The north half of the
// shore is exposed (runup x1.6), the south half sheltered (x0.5).
describe('local runup', () => {
  it('pushes swash further up exposed shore than sheltered shore', () => {
    const W = 60, H = 40;
    const elev = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) elev[y * W + x] = -3 + x * 0.1;
    const seeds = findOceanSeeds(elev, W, H);
    const fac = new Float32Array(6 * 4);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) fac[y * 6 + x] = y < 2 ? 1.6 : 0.5;
    const reach = (mask: Uint8Array, y: number) => { let n = 0; for (let x = 0; x < W; x++) if (mask[(y * W + x) * 2 + 1]) n++; return n; };
    const local = flood(elev, W, H, seeds, 0, 1, 50, undefined, {}, { fac, width: 6, height: 4 }).mask;
    const flat = flood(elev, W, H, seeds, 0, 1, 50).mask;
    expect(reach(flat, 5)).toBe(reach(flat, 35));
    expect(reach(local, 5)).toBeGreaterThan(reach(flat, 5));
    expect(reach(local, 35)).toBeLessThan(reach(flat, 35));
  });
});
