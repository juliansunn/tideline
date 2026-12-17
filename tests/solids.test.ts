import { describe, expect, it } from 'vitest';
import { ABS, BRIDGE, FLAT, PIER, TALLER, hitSolids, packSolids, roofOf } from '../src/sim/solids';
import { buildTile, GROUND_N } from '../src/sim/detailBuild';
import { CANOPY_PX } from '../src/sim/canopy';

const square = (x: number, z: number, r: number) => [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]].map(([a, b]) => ({ x: x + a, z: z + b }));
const s = packSolids({
  w: 1900, h: 1900,
  solids: [
    { ring: square(500, 500, 20), bottom: -50, top: 60, ground: 10, ax: 480, az: 480, flags: FLAT },
    { ring: square(900, 900, 100), bottom: 60, top: 67, ground: 0, ax: 800, az: 800, flags: ABS | BRIDGE | TALLER },
    // a road's deck 12 m above the sea: -1.4 to +0.9 about it
    { ring: square(300, 1500, 10), bottom: -1.4, top: 0.9, ground: 12, ax: 290, az: 1490, flags: ABS | BRIDGE },
    // a wharf 5 m over the sea
    { ring: square(1700, 300, 30), bottom: -1, top: 0.05, ground: 5, ax: 1670, az: 270, flags: ABS | PIER | FLAT },
  ],
  // a conifer and a broadleaf, 20 m tall
  trees: [1200, 1200, 10, 20, 1, 1, 1400, 1400, 10, 20, 1, 0],
})!;
const ground = () => 10;
const at = (x: number, y: number, z: number, exag = 1) => hitSolids(s, x, y, z, ground, exag);

describe('solids', () => {
  it('a building is solid inside its walls, up to its roof', () => {
    expect(at(500, 40, 500)).toBe('building');
    expect(at(500, 71, 500)).toBeNull();
    expect(at(521, 40, 500)).toBeNull();
    // taller terrain lifts its foot, not its height
    expect(at(500, 75, 500, 2)).toBe('building');
    expect(at(500, 81, 500, 2)).toBeNull();
  });
  it('flies under a bridge deck, not through it', () => {
    expect(at(900, 40, 900)).toBeNull();
    expect(at(900, 63, 900)).toBe('bridge');
    expect(at(900, 70, 900)).toBeNull();
  });
  it('an overpass: its deck rises with the land drawn taller, its thickness does not', () => {
    expect(at(300, 11.5, 1500)).toBe('bridge');
    expect(at(300, 9, 1500)).toBeNull();
    expect(at(300, 23.5, 1500, 2)).toBe('bridge');
    expect(at(300, 25.5, 1500, 2)).toBeNull();
    expect(at(300, 21, 1500, 2)).toBeNull();
  });
  it('a wharf can be flown into, or landed on', () => {
    expect(at(1700, 4.5, 300)).toBe('pier');
    expect(at(1700, 3, 300)).toBeNull();
    expect(roofOf(s, 1700, 300, 6, ground, 1)).toBeCloseTo(5.05, 5);
    expect(roofOf(s, 1700, 300, 11, ground, 2)).toBeCloseTo(10.05, 5);
  });
  it('a tree is its crown: wide low down for a conifer, round for a broadleaf', () => {
    expect(at(1200, 22, 1200)).toBe('tree');
    expect(at(1205, 28, 1200)).toBeNull();
    expect(at(1400, 22, 1403)).toBe('tree');
    expect(at(1400, 32, 1400)).toBeNull();
  });
  it('only a roof below counts as one to land on', () => {
    expect(roofOf(s, 500, 500, 75, ground, 1)).toBe(70);
    expect(roofOf(s, 500, 500, 60, ground, 1)).toBeNull();
    expect(roofOf(s, 900, 900, 80, ground, 1)).toBeNull();
  });
  it('a built tile keeps every tree it draws', () => {
    const cover = new Uint8Array(CANOPY_PX * CANOPY_PX).fill(60);
    const o = buildTile({ x: 2623, y: 6345, osm: null, overture: null, withTrees: true, sx: 89000, sy: 111000, exag: 1, cover, ground: new Float32Array(GROUND_N * GROUND_N).fill(20) });
    const drawn = o.trees.flatMap((t) => (t ? Array.from({ length: t.aRank.length }, (_, j) => Array.from(t.aInst.slice(j * 4, j * 4 + 4))) : []));
    expect(drawn.length).toBeGreaterThan(100);
    for (const [x, g, z, h] of drawn.slice(0, 200)) expect(hitSolids(o.solids!, x, g + h * 0.55, z, () => 20, 1)).toBe('tree');
  });
});
