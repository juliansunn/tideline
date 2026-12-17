// Quadtree terrain, the parts without a GPU: Web Mercator tile maths, the
// level-of-detail metric, and which tiles to draw and fetch.
//
// One metric drives everything: a tile's imagery texel, projected to the
// screen, should be about `px` pixels. A level's *range* is the distance
// below which its texels get bigger than that, so the camera needs the next
// level down. Ranges double per level coarser, which keeps neighbours at most
// one level apart and lets a tile geomorph into its parent's shape before
// it hands over (see quadTerrain.ts).

export const EARTH_C = 40_075_016.686; // equatorial circumference (m)
export const TILE_PX = 256;
export const MAX_LAT = 85.0511;

export const tileCount = (z: number) => 2 ** z;
export const lonOfX = (x: number, z: number) => (x / tileCount(z)) * 360 - 180;
export const latOfY = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / tileCount(z)))) * 180) / Math.PI;
export const xOfLon = (lon: number, z: number) => ((lon + 180) / 360) * tileCount(z);
export const yOfLat = (lat: number, z: number) => {
  const r = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * tileCount(z);
};

/** True metres per texel of a level-z tile at a latitude (Mercator is conformal: same east and north). */
export const texelM = (z: number, lat: number) => (EARTH_C * Math.cos((lat * Math.PI) / 180)) / tileCount(z) / TILE_PX;

/** Screen factor: pixels per metre at distance 1, over the target texel size.
 *  range = texel metres × k. */
export const lodK = (screenH: number, fovDeg: number, px: number) => screenH / (2 * Math.tan((fovDeg * Math.PI) / 360)) / px;

/**
 * Below this distance level z's texels exceed the target: draw z + 1.
 * Measured in the frame things are drawn in: `texel0` is the width of a z0
 * texel there (the local frame maps degrees linearly, so a tile's width is
 * the same at every latitude). Near the origin that's the true size; far
 * away it keeps every level's range the same everywhere, which is what keeps
 * neighbouring tiles within one level of each other.
 */
export const rangeOf = (z: number, texel0: number, k: number) => (texel0 / tileCount(z)) * k;

export const keyOf = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

/** A tile's box in the local frame (m): x, z from its corners, y from its heights (as drawn, exaggerated). */
export type Box = { x0: number; z0: number; x1: number; z1: number; y0: number; y1: number };

export function boxDistance(e: readonly [number, number, number], b: Box) {
  const dx = Math.max(b.x0 - e[0], 0, e[0] - b.x1);
  const dy = Math.max(b.y0 - e[1], 0, e[1] - b.y1);
  const dz = Math.max(b.z0 - e[2], 0, e[2] - b.z1);
  return Math.hypot(dx, dy, dz);
}

/** Horizontal distance to the horizon from a height (m) above the sea. */
export const horizonM = (h: number) => Math.sqrt(2 * 6_371_000 * Math.max(0, h));

export interface TileSource {
  /** The tile's box in the local frame. */
  box(z: number, x: number, y: number): Box;
  /** Whether a box can be on screen. */
  visible(b: Box): boolean;
  /** Whether a tile's data is in and it can be drawn. */
  ready(z: number, x: number, y: number): boolean;
}

export type Selection = {
  /** Tiles to draw: they cover what's in view without overlapping. The
   *  fourth number is which quadrants to draw (bit q = 1 << (qy * 2 + qx)):
   *  a tile whose children are partly in draws only where they aren't. */
  draw: Array<[number, number, number, number]>;
  /** Tiles the view wants that aren't in yet, with how much (higher first). */
  want: Array<{ z: number; x: number; y: number; prio: number }>;
};

export type SelectOpts = {
  eye: readonly [number, number, number];
  k: number;
  /** width of a z0 texel in the local frame (see rangeOf) */
  texel0: number;
  rootZ: number;
  maxZ: number;
  /** Tiles beyond this horizontal distance are below the horizon. */
  horizon: number;
  /** Fetch this many levels past what can be drawn now (prefetch), at lower priority. */
  ahead?: number;
  /** Keep already-split tiles slightly beyond the split distance on retreat. */
  splits?: Set<string>;
  /** With no drawable ancestor, a delayed root must not block its entire subtree. */
  fillMissingRoots?: boolean;
};

/**
 * Walk the tree from the roots. A tile splits when the eye is inside its
 * range; it's drawn split only once all four children are in, so the view
 * never has holes and sharpens a level at a time. Below what's drawn, the
 * walk carries on (up to `ahead` levels) to queue what the view will want.
 */
export function selectTiles(src: TileSource, o: SelectOpts): Selection {
  const draw: Selection['draw'] = [];
  const want: Selection['want'] = [];
  const ahead = o.ahead ?? 2;
  const sight = (z: number, x: number, y: number) => {
    const b = src.box(z, x, y);
    const hd = Math.hypot(Math.max(b.x0 - o.eye[0], 0, o.eye[0] - b.x1), Math.max(b.z0 - o.eye[2], 0, o.eye[2] - b.z1));
    return hd > o.horizon || !src.visible(b) ? null : b;
  };
  const visit = (z: number, x: number, y: number, drawing: boolean, depth: number) => {
    const b = sight(z, x, y);
    if (!b) return;
    const d = boxDistance(o.eye, b);
    const id = o.splits ? keyOf(z,x,y) : '';
    const split = z < o.maxZ && d < rangeOf(z, o.texel0, o.k) * (o.splits?.has(id) ? 1.08 : 1);
    if (split) o.splits?.add(id);
    else o.splits?.delete(id);
    const kids: Array<[number, number, number]> = [[z + 1, 2 * x, 2 * y], [z + 1, 2 * x + 1, 2 * y], [z + 1, 2 * x, 2 * y + 1], [z + 1, 2 * x + 1, 2 * y + 1]];
    if (!src.ready(z, x, y)) {
      // Coarse first, then what the view needs soonest, then nearer. The
      // levels under it are queued too (fetched in parallel, not one round
      // trip per level), behind it.
      want.push({ z, x, y, prio: 1000 - z * 20 - depth * 60 - Math.log2(1 + d / 100) });
      if (split && depth < ahead) for (const [cz, cx, cy] of kids) visit(cz, cx, cy, drawing && !!o.fillMissingRoots, depth + 1);
      return;
    }
    if (!split) {
      if (drawing) draw.push([z, x, y, 15]);
      return;
    }
    if (drawing) {
      // Children that are in draw themselves; this tile fills in where they
      // aren't (children out of sight are neither fetched nor drawn). So
      // detail arrives a quarter at a time and never steps back to coarser.
      let mask = 0;
      kids.forEach(([cz, cx, cy], q) => {
        if (src.ready(cz, cx, cy)) visit(cz, cx, cy, true, 0);
        else if (sight(cz, cx, cy)) { mask |= 1 << q; visit(cz, cx, cy, false, depth + 1); }
      });
      if (mask) draw.push([z, x, y, mask]);
      return;
    }
    if (depth >= ahead) return;
    for (const [cz, cx, cy] of kids) visit(cz, cx, cy, false, depth + 1);
  };
  const n = tileCount(o.rootZ);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) visit(o.rootZ, x, y, true, 0);
  return { draw, want };
}

/**
 * The tile mesh: (n + 1)² vertices over a tile, plus a skirt hanging from
 * its edges (hides hairline cracks between tiles whose edge heights come
 * from different textures). For each vertex, where it moves when the tile
 * takes its parent's shape: odd vertices slide to the midpoint of the two
 * even ones on the parent's edge or diagonal through them (the parent's
 * cells are split along the b–c diagonal, as gridMeshHeight).
 */
export function tileGrid(n: number) {
  const side = n + 1;
  const count = side * side + 4 * side;
  const uv = new Float32Array(count * 2);
  const ends = new Float32Array(count * 4); // uv of the two parent vertices whose midpoint this one morphs to
  const skirt = new Float32Array(count);
  const put = (k: number, i: number, j: number, s: number) => {
    uv[k * 2] = i / n; uv[k * 2 + 1] = j / n;
    let a: [number, number] = [i, j], b: [number, number] = [i, j];
    const oi = i % 2 === 1, oj = j % 2 === 1;
    if (oi && !oj) { a = [i - 1, j]; b = [i + 1, j]; }
    else if (!oi && oj) { a = [i, j - 1]; b = [i, j + 1]; }
    else if (oi && oj) { a = [i + 1, j - 1]; b = [i - 1, j + 1]; }
    ends.set([a[0] / n, a[1] / n, b[0] / n, b[1] / n], k * 4);
    skirt[k] = s;
  };
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) put(j * side + i, i, j, 0);
  // Skirt vertices: north edge, east, south, west, each `side` long.
  const edge = (e: number, t: number): [number, number] => [[t, 0], [n, t], [n - t, n], [0, n - t]][e] as [number, number];
  for (let e = 0; e < 4; e++) for (let t = 0; t < side; t++) { const [i, j] = edge(e, t); put(side * side + e * side + t, i, j, 1); }
  const idx: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  for (let e = 0; e < 4; e++) for (let t = 0; t < n; t++) {
    const [i0, j0] = edge(e, t), [i1, j1] = edge(e, t + 1);
    const p = j0 * side + i0, q = j1 * side + i1, ps = side * side + e * side + t, qs = ps + 1;
    idx.push(p, ps, q, q, ps, qs);
  }
  return { uv, ends, skirt, index: count > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), side, count };
}

/** Pack all 15 quadrant combinations in one immutable index buffer. The grid
 * has even dimensions. No triangle crosses a half-tile boundary, including
 * the skirt, so rejecting whole triangles replaces fragment discard exactly. */
export function quadrantRanges(grid: ReturnType<typeof tileGrid>) {
  const { uv, index } = grid;
  const quadrants: number[][] = [[], [], [], []];
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i+1], c = index[i+2];
    const east = uv[a*2] + uv[b*2] + uv[c*2] >= 1.5;
    const south = uv[a*2+1] + uv[b*2+1] + uv[c*2+1] >= 1.5;
    quadrants[Number(east) + 2*Number(south)].push(a,b,c);
  }
  const packed = index instanceof Uint16Array ? new Uint16Array(index.length*8) : new Uint32Array(index.length*8);
  let offset=0;
  const ranges=Array.from({length:16},(_,mask)=>{
    const start=offset;
    quadrants.forEach((indices,q)=>{
      if (mask & (1<<q)) { packed.set(indices,offset); offset+=indices.length; }
    });
    return {start,count:offset-start};
  });
  return {packed,ranges};
}
