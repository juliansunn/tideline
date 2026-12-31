// Connected flooding on an elevation grid.
//
// A flat water level floods every low cell ("bathtub" model), which wrongly
// fills ponds and basements behind dunes. Here water only spreads from the
// open sea through neighbouring cells that are below the level, so low ground
// cut off from the ocean stays dry. Wave runup then spreads a limited distance
// inland from that waterline, up to level + runup.

export const WATER = 255;
/** Mask G for swash: the runup multiplier of the wave that reached the cell,
 *  as round(255 * fac / FAC_MAX) (1 -> 142). The shaders decode it. */
export const swashCode = (fac: number) => Math.max(1, Math.round((255 * fac) / FAC_MAX));
export const INTERTIDAL = 96; // mask value: must match the shaders' 0.2..0.6 band
export const MAX_SWASH_M = 90; // runup travels at most this far inland from the waterline

export type FloodScratch = { queue?: Int32Array; dist?: Uint16Array };

/** Runup multiplier per place, on a coarse grid covering the same area
 *  (e.g. the wave grid): exposed shore > 1, sheltered < 1. */
export type RunupField = { fac: Float32Array; width: number; height: number };
export const FAC_MIN = 0.4, FAC_MAX = 1.8;
/** Share of the swash code lost by MAX_SWASH_M from the waterline. */
const SWASH_TAPER = 0.8;
const FAC_BUCKETS = 16;

/** Land the sea can't enter: cells the map calls land (land[i] = 1) at least
 *  SHORE_BUFFER_M from mapped water (core, from erodeLand) that lie below
 *  `below` m; no mapped land is a flood seed. The map
 *  draws the shore at about high water, so ground it still calls land that
 *  lies below the high tide is held dry by levees or dunes (the Sacramento
 *  delta's islands sit metres below the channels around them; the South Bay
 *  behind its salt pond levees), and a coarse DEM often misses the levee, so
 *  heights alone would let the sea pour in. */
export type FloodGuard = { land: Uint8Array; core: Uint8Array; below: number } | null;
/** What the water map says a cell is (world.ts land grid): no map, land, the sea, or a river, lake or slough. */
export const MAP_NONE = 0, MAP_LAND = 1, MAP_OCEAN = 2, MAP_INLAND = 3;
/** Levees are assumed to hold until the sea rises past this (m): above it, heights alone decide. */
export const LEVEE_HOLD_M = 1;
/** Mapped land up to this far above mean higher high water (m) is protected: spring and king tides. */
export const PROTECT_ABOVE_MHHW_M = 0.5;
/** Land this close to mapped water (m) floods by heights alone: the map's shoreline is only so exact, and beaches must still take the tide. */
export const SHORE_BUFFER_M = 30;
/** The height (m MLLW) below which mapped land is protected, for a sea raised by rise (m) over a place with this MHHW. */
export const guardBelow = (rise: number, mhhw: number) => (rise <= LEVEE_HOLD_M ? mhhw + PROTECT_ABOVE_MHHW_M : -Infinity);

const fourLand = MAP_LAND * 0x01010101, fourOcean = MAP_OCEAN * 0x01010101;

/** Count only mapped land and open water. Most aligned groups are a single code. */
export function countLand(map: Uint8Array) {
  let land = 0, ocean = 0;
  const words = map.byteOffset % 4 === 0 ? new Uint32Array(map.buffer, map.byteOffset, map.length >> 2) : null;
  let i = 0;
  if (words) for (let k = 0; k < words.length; k++) {
    const codes = words[k];
    if (codes === fourLand) land += 4;
    else if (codes === fourOcean) ocean += 4;
    else if (codes !== 0) {
      for (let j = i; j < i + 4; j++) {
        if (map[j] === MAP_LAND) land++;
        else if (map[j] === MAP_OCEAN) ocean++;
      }
    }
    i += 4;
  }
  for (; i < map.length; i++) {
    if (map[i] === MAP_LAND) land++;
    else if (map[i] === MAP_OCEAN) ocean++;
  }
  return { land, ocean };
}

/** The rows [y0, y1) between the first and last that differ in a and b (width × height grids), or null when none do. */
export function changedRows(a: Uint8Array, b: Uint8Array, width: number, height: number): [number, number] | null {
  // Four bytes at a time when the rows line up.
  const wide = width % 4 === 0 && a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0;
  const A = wide ? new Uint32Array(a.buffer, a.byteOffset, a.length >> 2) : a, B = wide ? new Uint32Array(b.buffer, b.byteOffset, b.length >> 2) : b;
  const w = wide ? width >> 2 : width;
  const same = (y: number) => { for (let i = y * w, e = i + w; i < e; i++) if (A[i] !== B[i]) return false; return true; };
  let y0 = 0;
  while (y0 < height && same(y0)) y0++;
  if (y0 === height) return null;
  let y1 = height;
  while (y1 > y0 && same(y1 - 1)) y1--;
  return [y0, y1];
}

/** land with every cell within r cells (a square) of a non-land cell cleared.
 *  With out and y0..y1: only those rows of out are redone (land changed on rows within r of them). */
export function erodeLand(land: Uint8Array, width: number, height: number, r: number, out: Uint8Array = new Uint8Array(land.length), y0 = 0, y1 = height): Uint8Array {
  // A non-land run blocks its columns (plus r on either side) through
  // row y+r. Visit rows in order, so a later run can only extend that
  // deadline. Emit a row once we've seen the bottom of its square window.
  const blockedUntil = new Int32Array(width); // exclusive, zero means clear
  const last = Math.min(height, y1 + r);
  // Most map rows contain long runs of solid land or ocean. Aligned
  // groups of four identical codes have the same value on either endian.
  const words = width % 4 === 0 && land.byteOffset % 4 === 0
    ? new Uint32Array(land.buffer, land.byteOffset, land.length >> 2) : null;
  // One fully blocking row clears the whole output row until it expires.
  // Once even the latest blocker expires, the entire row is land.
  let next = y0, allBlockedUntil = 0, anyBlockedUntil = 0;
  for (let y = Math.max(0, y0 - r); y < last; y++) {
    const offset = y * width;
    // Merge overlapping ranges so even a checkerboard writes each column once.
    let start = 0, end = 0;
    for (let x = 0; x < width; x++) {
      let span = 1;
      if (words && !(x & 3)) {
        const codes = words[(offset + x) >> 2];
        if (codes === fourLand) { x += 3; continue; }
        if (codes === fourOcean || codes === 0) span = 4;
      }
      if (span === 1 && land[offset + x] === MAP_LAND) continue;
      if (x - r > end) {
        if (end) blockedUntil.fill(y + r + 1, start, end);
        start = x - r;
      }
      x += span - 1;
      end = x + r + 1;
    }
    if (end) {
      blockedUntil.fill(y + r + 1, start, end);
      anyBlockedUntil = y + r + 1;
      if (start === 0 && end >= width) allBlockedUntil = anyBlockedUntil;
    }
    // At the bottom edge there are no more blockers outside the grid.
    while (next < y1 && (next + r <= y || y === height - 1)) {
      const row = next * width;
      if (next < allBlockedUntil) out.fill(0, row, row + width);
      else if (next >= anyBlockedUntil) out.fill(1, row, row + width);
      else for (let col = 0; col < width; col++) out[row + col] = blockedUntil[col] <= next ? 1 : 0;
      next++;
    }
  }
  return out;
}
const guarded = (g: FloodGuard | undefined, elev: Float32Array, i: number) => !!g && g.core[i] === 1 && elev[i] < g.below;

/** Cells on the grid edge that are clearly sea (below `seaBelow` m MLLW and
 *  not mapped as land: a sunken island on the window edge is not the sea). */
export function findOceanSeeds(elev: Float32Array, width: number, height: number, seaBelow = -0.5, guard?: FloodGuard): Int32Array {
  const seeds: number[] = [];
  const add = (i: number) => {
    if (elev[i] < seaBelow && !(guard && guard.land[i] === 1)) seeds.push(i);
  };
  for (let x = 0; x < width; x++) {
    add(x);
    add((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    add(y * width);
    add(y * width + width - 1);
  }
  return Int32Array.from(seeds);
}

/**
 * @param elev metres above MLLW, row-major, row 0 = north
 * @param seeds ocean cells to start from
 * @param level still-water level (m MLLW)
 * @param runup extra reach of waves above the level (m)
 * @param maxSwashCells how far inland (in cells) runup may travel
 * @param out RG pairs: R = water, G = swash zone
 */
export function flood(
  elev: Float32Array,
  width: number,
  height: number,
  seeds: Int32Array,
  level: number,
  runup: number,
  maxSwashCells: number,
  out?: Uint8Array,
  scratch: FloodScratch = {},
  local?: RunupField | null,
  guard?: FloodGuard,
): { mask: Uint8Array; wet: number; swash: number } {
  const n = width * height;
  const mask = out && out.length === n * 2 ? out : new Uint8Array(n * 2);
  mask.fill(0);
  if (!scratch.queue || scratch.queue.length < n || !scratch.dist) {
    scratch.queue = new Int32Array(n);
    scratch.dist = new Uint16Array(n);
  }
  const queue = scratch.queue;
  const dist = scratch.dist;
  let head = 0;
  let tail = 0;

  const visitWater = (j: number) => {
    if (mask[j * 2] === 0 && elev[j] < level && !guarded(guard, elev, j)) {
      mask[j * 2] = WATER;
      queue[tail++] = j;
    }
  };

  // Local mode: a cell also caps at its own place's runup, so swash from an
  // exposed stretch doesn't run sideways along the beach into a sheltered one.
  let capAt: ((j: number) => number) | null = null;
  let code = swashCode(1);
  // The code tapers with distance from the waterline: the shaders read it as
  // how high the swash runs, so on a flat shelf (hydro-flattened lidar
  // beaches are dead level) the sheet stops partway up instead of flooding
  // the whole flat at once as a rectangle.
  const taper = (c: number, d: number) => Math.max(1, Math.round(c * (1 - SWASH_TAPER * Math.min(1, d / maxSwashCells))));
  const visitSwash = (j: number, d: number, top: number) => {
    if (mask[j * 2] !== 0 || mask[j * 2 + 1] !== 0 || elev[j] >= top || guarded(guard, elev, j)) return;
    if (capAt && elev[j] >= capAt(j)) return;
    mask[j * 2 + 1] = taper(code, d);
    dist[j] = d;
    queue[tail++] = j;
    swash++;
  };

  for (let k = 0; k < seeds.length; k++) visitWater(seeds[k]);
  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    if (x > 0) visitWater(i - 1);
    if (x < width - 1) visitWater(i + 1);
    if (i >= width) visitWater(i - width);
    if (i < n - width) visitWater(i + width);
  }
  const wet = tail;

  let swash = 0;
  if (runup > 0 && maxSwashCells > 0 && local) {
    // Local runup: each stretch of waterline pushes swash to its own height.
    // Highest first, so a cell goes to the strongest wave that reaches it.
    const { fac, width: gw, height: gh } = local;
    const facAt = (i: number) => {
      const x = i % width, y = (i - x) / width;
      return fac[Math.min(gh - 1, ((y * gh) / height) | 0) * gw + Math.min(gw - 1, ((x * gw) / width) | 0)];
    };
    capAt = (j) => level + runup * Math.min(FAC_MAX, Math.max(FAC_MIN, facAt(j)));
    const buckets: number[][] = Array.from({ length: FAC_BUCKETS }, () => []);
    for (let k = 0; k < wet; k++) {
      const i = queue[k];
      const x = i % width;
      if (
        (x > 0 && mask[(i - 1) * 2] === 0) ||
        (x < width - 1 && mask[(i + 1) * 2] === 0) ||
        (i >= width && mask[(i - width) * 2] === 0) ||
        (i < n - width && mask[(i + width) * 2] === 0)
      ) {
        const f = Math.min(FAC_MAX, Math.max(FAC_MIN, facAt(i)));
        buckets[Math.round(((f - FAC_MIN) / (FAC_MAX - FAC_MIN)) * (FAC_BUCKETS - 1))].push(i);
      }
    }
    for (let bk = FAC_BUCKETS - 1; bk >= 0; bk--) {
      if (!buckets[bk].length) continue;
      const f = FAC_MIN + ((FAC_MAX - FAC_MIN) * bk) / (FAC_BUCKETS - 1);
      const top = level + runup * f;
      code = swashCode(f);
      head = 0;
      tail = 0;
      for (const i of buckets[bk]) { queue[tail++] = i; dist[i] = 0; }
      while (head < tail) {
        const i = queue[head++];
        const d = dist[i] + 1;
        if (d > maxSwashCells) continue;
        const x = i % width;
        if (x > 0) visitSwash(i - 1, d, top);
        if (x < width - 1) visitSwash(i + 1, d, top);
        if (i >= width) visitSwash(i - width, d, top);
        if (i < n - width) visitSwash(i + width, d, top);
      }
    }
  } else if (runup > 0 && maxSwashCells > 0) {
    const top = level + runup;
    head = 0;
    tail = 0;
    // Start from water cells that touch dry ground.
    for (let k = 0; k < wet; k++) {
      const i = queue[k];
      const x = i % width;
      if (
        (x > 0 && mask[(i - 1) * 2] === 0) ||
        (x < width - 1 && mask[(i + 1) * 2] === 0) ||
        (i >= width && mask[(i - width) * 2] === 0) ||
        (i < n - width && mask[(i + width) * 2] === 0)
      ) {
        queue[tail++] = i;
        dist[i] = 0;
      }
    }
    while (head < tail) {
      const i = queue[head++];
      const d = dist[i] + 1;
      if (d > maxSwashCells) continue;
      const x = i % width;
      const neighbours = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i >= width ? i - width : -1, i < n - width ? i + width : -1];
      for (const j of neighbours) {
        if (j < 0 || mask[j * 2] !== 0 || mask[j * 2 + 1] !== 0) continue;
        if (elev[j] >= top || guarded(guard, elev, j)) continue;
        mask[j * 2 + 1] = taper(code, d);
        dist[j] = d;
        queue[tail++] = j;
        swash++;
      }
    }
  }
  return { mask, wet, swash };
}

/** Cells the sea reaches at `level` (1 = reached), e.g. mean higher high water. */
export function reachMask(elev: Float32Array, width: number, height: number, seeds: Int32Array, level: number, guard?: FloodGuard): Uint8Array {
  const hi = flood(elev, width, height, seeds, level, 0, 0, undefined, {}, null, guard).mask;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = hi[i * 2] ? 1 : 0;
  return out;
}

/** R: dry now but reached by the sea at MHHW -> INTERTIDAL. */
export function markIntertidal(mask: Uint8Array, reach: Uint8Array) {
  for (let i = 0; i < reach.length; i++) if (mask[i * 2] === 0 && reach[i]) mask[i * 2] = INTERTIDAL;
}
