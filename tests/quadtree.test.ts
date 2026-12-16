import { describe, expect, it } from 'vitest';
import { gridMeshHeight } from '../src/sim/meshHeight';
import { isSea } from '../src/sim/terrain/waterMask';
import {
  boxDistance, latOfY, lodK, lonOfX, rangeOf, selectTiles, tileGrid, xOfLon, yOfLat, type Box, type TileSource,
} from '../src/sim/terrain/tiles';

describe('tile maths', () => {
  it('lon/lat and tile coordinates round-trip', () => {
    for (const [lon, lat] of [[-122.02, 36.96], [-104.99, 39.74], [0, 0], [151.2, -33.9]]) {
      for (const z of [0, 5, 12, 16]) {
        expect(lonOfX(xOfLon(lon, z), z)).toBeCloseTo(lon, 9);
        expect(latOfY(yOfLat(lat, z), z)).toBeCloseTo(lat, 9);
      }
    }
  });

  it('a level hands over at twice the distance of the next', () => {
    const k = lodK(800, 45, 1.3);
    expect(rangeOf(10, 1000, k) / rangeOf(11, 1000, k)).toBeCloseTo(2, 9);
  });
});

describe('tile mesh geomorph', () => {
  // At full morph a child's vertices must lie on its parent's triangles
  // (cells split along the b–c diagonal), so the hand-over changes nothing.
  it('morph targets are the parent mesh, for every quadrant', () => {
    const n = 16, g = tileGrid(n), side = n + 1;
    const parentH: number[] = [];
    for (let k = 0; k < side * side; k++) parentH.push(Math.sin(k * 1.7) * 50 + k * 0.3);
    const pv = (i: number, j: number) => parentH[j * side + i];
    for (const [qx, qy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      for (let k = 0; k < side * side; k++) {
        const u = g.uv[k * 2], v = g.uv[k * 2 + 1];
        // parent uv of a child uv; parent vertex index of an "end"
        const toP = (cu: number, cv: number): [number, number] => [(qx + cu) / 2, (qy + cv) / 2];
        const idx = (cu: number, cv: number) => { const [pu, pq] = toP(cu, cv); return [Math.round(pu * n), Math.round(pq * n)] as const; };
        const [ai, aj] = idx(g.ends[k * 4], g.ends[k * 4 + 1]);
        const [bi, bj] = idx(g.ends[k * 4 + 2], g.ends[k * 4 + 3]);
        // the ends are parent vertices
        const [pau, pav] = toP(g.ends[k * 4], g.ends[k * 4 + 1]);
        expect(pau * n).toBeCloseTo(ai, 9);
        expect(pav * n).toBeCloseTo(aj, 9);
        const target = (pv(ai, aj) + pv(bi, bj)) / 2;
        const [pu, pq] = toP(u, v);
        expect(target).toBeCloseTo(gridMeshHeight(pu, pq, side, side, pv), 9);
      }
    }
  });

  // A tile arriving in place of an ancestor two or more levels up starts in
  // the ancestor's mesh: its vertices sit on that mesh, and its own
  // triangles must then reproduce it exactly (the ancestor's edges and b–c
  // diagonals are edges of the finer grid).
  it('a descendant on its ancestor\'s mesh draws exactly that mesh', () => {
    const n = 16, side = n + 1;
    const anc = (i: number, j: number) => Math.sin(i * 1.3) * 40 + Math.cos(j * 0.7) * 25 + i * j * 0.2;
    const ancAt = (u: number, v: number) => gridMeshHeight(u, v, side, side, anc);
    for (const k of [2, 3]) {
      const s = 2 ** -k;
      for (const [ox, oy] of [[0, 0], [1, 2], [3, 1]].map(([a, b]) => [(a % 2 ** k) * s, (b % 2 ** k) * s])) {
        const child = (i: number, j: number) => ancAt(ox + (i / n) * s, oy + (j / n) * s);
        for (let q = 0; q < 200; q++) {
          const u = (q * 0.6180339) % 1, v = (q * 0.4142135) % 1;
          expect(gridMeshHeight(u, v, side, side, child)).toBeCloseTo(ancAt(ox + u * s, oy + v * s), 9);
        }
      }
    }
  });

  it('has a skirt on all four edges', () => {
    const g = tileGrid(8);
    const sk = [...g.skirt].filter((s) => s === 1).length;
    expect(sk).toBe(4 * 9);
    expect(g.index.length).toBe((8 * 8 + 4 * 8) * 6);
  });
});

// A flat world in tile units: x, z in metres = Mercator tile coords at z0 × 40,000 km.
function flatSource(ready: (z: number, x: number, y: number) => boolean): TileSource {
  const W = 40_075_016;
  return {
    box(z, x, y): Box { const s = W / 2 ** z; return { x0: x * s, z0: y * s, x1: (x + 1) * s, z1: (y + 1) * s, y0: 0, y1: 0 }; },
    visible: () => true,
    ready,
  };
}

describe('tile selection', () => {
  const W = 40_075_016;
  // Eye 2 km above a point at ~36° N (tile coords chosen to be inside the world)
  const eye: [number, number, number] = [W * 0.161, 2000, W * 0.397];
  const opts = { eye, k: lodK(800, 45, 1.3), texel0: W / 256, rootZ: 2, maxZ: 16, horizon: Infinity };

  it('covers the world without overlaps, sharper near the eye, neighbours within a level', () => {
    const sel = selectTiles(flatSource(() => true), opts);
    expect(sel.want.length).toBe(0);
    // No overlap and full cover: areas sum to the world.
    const bits = (m: number) => ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1)) / 4;
    const area = sel.draw.reduce((a, [z, , , m]) => a + 4 ** -z * bits(m), 0);
    expect(area).toBeCloseTo(1, 9);
    const keys = new Set(sel.draw.map(([z, x, y]) => `${z}/${x}/${y}`));
    for (const [z, x, y] of sel.draw) for (let a = 1; a <= z; a++) expect(keys.has(`${z - a}/${x >> a}/${y >> a}`)).toBe(false);
    // Under the eye: the deepest level.
    const at = (z: number) => [z, Math.floor((eye[0] / W) * 2 ** z), Math.floor((eye[2] / W) * 2 ** z)];
    const deepest = Math.max(...sel.draw.map(([z]) => z));
    expect(keys.has(at(deepest).join('/'))).toBe(true);
    expect(deepest).toBeGreaterThanOrEqual(14);
    // Edge neighbours differ by at most one level.
    const levelAt = (px: number, pz: number) => sel.draw.find(([z, x, y]) => { const s = W / 2 ** z; return px >= x * s && px < (x + 1) * s && pz >= y * s && pz < (y + 1) * s; })![0];
    for (const [z, x, y] of sel.draw) {
      const s = W / 2 ** z, e = s * 1e-6;
      for (const [px, pz] of [[(x + 0.5) * s, y * s - e], [(x + 1) * s + e, (y + 0.5) * s], [(x + 0.5) * s, (y + 1) * s + e], [x * s - e, (y + 0.5) * s]]) {
        if (px < 0 || pz < 0 || px >= W || pz >= W) continue;
        expect(Math.abs(levelAt(px, pz) - z)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('draws the parent until all its children are in, and asks for them', () => {
    const sel = selectTiles(flatSource((z) => z <= 9), opts);
    expect(Math.max(...sel.draw.map(([z]) => z))).toBe(9);
    const want = sel.want.map((w) => w.z);
    expect(want).toContain(10);
    expect(want).toContain(11); // prefetched a level further
    // Coarser wanted tiles come first.
    const p10 = Math.max(...sel.want.filter((w) => w.z === 10).map((w) => w.prio));
    const p11 = Math.max(...sel.want.filter((w) => w.z === 11).map((w) => w.prio));
    expect(p10).toBeGreaterThan(p11);
  });

  it('children that are in draw; their parent fills only the missing quadrants', () => {
    // Everything to z9, plus three of the four z10 children under the eye.
    const ez = 10, ex = Math.floor((eye[0] / W) * 2 ** ez), ey = Math.floor((eye[2] / W) * 2 ** ez);
    const missing = `${ez}/${ex}/${ey}`;
    const sel = selectTiles(flatSource((z, x, y) => z <= 9 || (z === 10 && (x >> 1) === ex >> 1 && (y >> 1) === ey >> 1 && `${z}/${x}/${y}` !== missing)), opts);
    const parent = sel.draw.find(([z, x, y]) => z === 9 && x === ex >> 1 && y === ey >> 1)!;
    expect(parent[3]).toBe(1 << ((ey & 1) * 2 + (ex & 1)));
    expect(sel.draw.filter(([z]) => z === 10).length).toBe(3);
    const bits = (m: number) => ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1)) / 4;
    expect(sel.draw.reduce((a, [z, , , m]) => a + 4 ** -z * bits(m), 0)).toBeCloseTo(1, 9);
  });

  it('box distance is zero inside the box', () => {
    expect(boxDistance([5, 5, 5], { x0: 0, z0: 0, x1: 10, z1: 10, y0: 0, y1: 10 })).toBe(0);
    expect(boxDistance([13, 5, 14], { x0: 0, z0: 0, x1: 10, z1: 10, y0: 0, y1: 10 })).toBeCloseTo(5, 9);
  });
});

describe('land and water', () => {
  it('needs the mask to tell the sea from dry land below sea level', () => {
    expect(isSea(-80, -1, -1, 1.5, 0)).toBe(true); // no mask: by height (the old rule)
    expect(isSea(-80, 0, 0, 1.5, 0)).toBe(false); // Death Valley: land
    expect(isSea(-80, 0, 0, 1.5, 5)).toBe(false); // ...even with a big rise
    expect(isSea(-30, 1, 0, 1.5, 0)).toBe(true); // seafloor
    expect(isSea(5, 1, 0, 1.5, 0)).toBe(true); // soft DEM shoreline inside the ocean polygon
    expect(isSea(40, 1, 0, 1.5, 0)).toBe(false); // a cliff the polygon overlaps
    expect(isSea(0.5, 0, 1, 1.5, 0)).toBe(true); // a slough near sea level
    expect(isSea(1, 0, 0, 1.5, 0)).toBe(false); // low land at today's sea: dry (South Bay)
    expect(isSea(-4, 0, 0, 1.5, 0)).toBe(false); // sunken island behind levees: dry (the delta)
    expect(isSea(2.5, 0, 0, 1.5, 2)).toBe(true); // a sea level rise covers the band above today's sea
    expect(isSea(-4, 0, 0, 1.5, 0.5)).toBe(false); // ...but levees hold a small rise
    expect(isSea(-4, 0, 0, 1.5, 2)).toBe(true); // ...and are overtopped by a big one
  });
});

it('preserves every triangle exactly once across complementary draw masks', async () => {
  const { quadrantRanges } = await import('../src/sim/terrain/tiles');
  const grid=tileGrid(32);
  const {packed,ranges}=quadrantRanges(grid);
  function triangles(indices: Uint16Array|Uint32Array) {
    const result=[];
    for(let i=0;i<indices.length;i+=3) result.push(indices.slice(i,i+3).join(','));
    return result.sort();
  }
  const original=triangles(grid.index);
  const draw=(mask:number)=>triangles(packed.subarray(ranges[mask].start,ranges[mask].start+ranges[mask].count));
  for(let mask=0;mask<8;mask++) expect([...draw(mask),...draw(15-mask)].sort()).toEqual(original);
});

it('can draw loaded descendants if a root request fails without overdrawing a ready ancestor',()=>{
  const ready=new Set(['1/0/0','2/2/0']);
  const src:TileSource={
    box:()=>({x0:0,x1:1,y0:0,y1:1,z0:0,z1:1}),
    visible:()=>true,ready:(z,x,y)=>ready.has([z,x,y].join('/'))
  };
  const select=()=>selectTiles(src,{eye:[0,0,0],k:1,texel0:4,rootZ:0,maxZ:2,horizon:10,fillMissingRoots:true});
  expect(select().draw).toEqual([[1,0,0,15],[2,2,0,15]]);
  ready.add('0/0/0');
  expect(select().draw).toEqual([[1,0,0,15],[0,0,0,14]]);
});
