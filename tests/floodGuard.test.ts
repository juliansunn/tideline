import { describe, expect, it } from 'vitest';
import { erodeLand, findOceanSeeds, flood, guardBelow, LEVEE_HOLD_M, MAP_INLAND, MAP_LAND } from '../src/sim/flood';
import { bakeWaveField, downsample, INLAND_BANK_M } from '../src/sim/waves';

// A delta in miniature: a channel (x = 0..2, -3 m) beside a sunken island
// (x = 4..11, -4 m) behind a levee the DEM missed (x = 3 is only -1 m).
const W = 12, H = 6, MHHW = 1.8;
const elev = new Float32Array(W * H);
const land = new Uint8Array(W * H);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    elev[i] = x < 3 ? -3 : x === 3 ? -1 : -4;
    land[i] = x >= 3 ? 1 : 0;
  }
const core = erodeLand(land, W, H, 1);
const wet = (mask: Uint8Array, x0: number) => { let n = 0; for (let y = 0; y < H; y++) for (let x = x0; x < W; x++) if (mask[(y * W + x) * 2]) n++; return n; };

describe('erodeLand', () => {
  it('clears land near water, keeps it at the grid edge', () => {
    for (let y = 0; y < H; y++) {
      expect(core[y * W + 3]).toBe(0); // next to the channel
      expect(core[y * W + 4]).toBe(1);
      expect(core[y * W + W - 1]).toBe(1); // the edge isn't water
    }
  });
});

describe('flood guard (land below the tide behind levees)', () => {
  it('without a map, heights alone flood the island', () => {
    const seeds = findOceanSeeds(elev, W, H);
    expect(wet(flood(elev, W, H, seeds, 1, 0, 0).mask, 4)).toBe(8 * H);
  });
  it('mapped land below high tide stays dry past the shore buffer, and is never a seed', () => {
    const guard = { land, core, below: guardBelow(0, MHHW) };
    const seeds = findOceanSeeds(elev, W, H, -0.5, guard);
    for (const s of seeds) expect(land[s]).toBe(0);
    const { mask } = flood(elev, W, H, seeds, 1.5, 0.5, 4, undefined, {}, null, guard);
    expect(wet(mask, 4)).toBe(0);
    expect(mask[0]).toBe(255); // the channel is still sea
  });
  it('a big sea level rise overtops the levees', () => {
    const guard = { land, core, below: guardBelow(LEVEE_HOLD_M + 1, MHHW) };
    const seeds = findOceanSeeds(elev, W, H, -0.5, guard);
    expect(wet(flood(elev, W, H, seeds, 3, 0, 0, undefined, {}, null, guard).mask, 4)).toBe(8 * H);
  });
});

describe('inland water and the swell', () => {
  it('the bake walls off rivers and sloughs, so the swell never reaches them', () => {
    const w = 40, h = 20, elev = new Float32Array(w * h).fill(-5), map = new Uint8Array(w * h).fill(MAP_INLAND);
    const g = downsample(elev, w, h, [10, 10], 2, map);
    expect(g.elev.every((e) => e === INLAND_BANK_M)).toBe(true);
    const f = bakeWaveField(g, 1, 12, 270);
    for (let i = 1; i < f.length; i += 4) expect(f[i]).toBe(0); // Kr: unreached
  });
  it('open water without a map bakes as before', () => {
    const w = 40, h = 20, elev = new Float32Array(w * h).fill(-5);
    const a = downsample(elev, w, h, [10, 10], 2), b = downsample(elev, w, h, [10, 10], 2, new Uint8Array(w * h).fill(MAP_LAND));
    expect(Array.from(b.elev)).toEqual(Array.from(a.elev));
  });
});
