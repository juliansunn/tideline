// Connected flooding on an elevation grid.
//
// A flat water level floods every low cell ("bathtub" model), which wrongly
// fills ponds and basements behind dunes. Here water only spreads from the
// open sea through neighbouring cells that are below the level, so low ground
// cut off from the ocean stays dry. Wave runup then spreads a limited distance
// inland from that waterline, up to level + runup.

export const WATER = 255;
export const SWASH = 255;
export const INTERTIDAL = 96; // mask value: must match the shaders' 0.2..0.6 band
export const MAX_SWASH_M = 90; // runup travels at most this far inland from the waterline

export type FloodScratch = { queue?: Int32Array; dist?: Uint16Array };

/** Cells on the grid edge that are clearly sea (below `seaBelow` m MLLW). */
export function findOceanSeeds(elev: Float32Array, width: number, height: number, seaBelow = -0.5): Int32Array {
  const seeds: number[] = [];
  const add = (i: number) => {
    if (elev[i] < seaBelow) seeds.push(i);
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
    if (mask[j * 2] === 0 && elev[j] < level) {
      mask[j * 2] = WATER;
      queue[tail++] = j;
    }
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
  if (runup > 0 && maxSwashCells > 0) {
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
        if (elev[j] >= top) continue;
        mask[j * 2 + 1] = SWASH;
        dist[j] = d;
        queue[tail++] = j;
        swash++;
      }
    }
  }
  return { mask, wet, swash };
}

/** Cells the sea reaches at `level` (1 = reached), e.g. mean higher high water. */
export function reachMask(elev: Float32Array, width: number, height: number, seeds: Int32Array, level: number): Uint8Array {
  const hi = flood(elev, width, height, seeds, level, 0, 0).mask;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = hi[i * 2] ? 1 : 0;
  return out;
}

/** R: dry now but reached by the sea at MHHW -> INTERTIDAL. */
export function markIntertidal(mask: Uint8Array, reach: Uint8Array) {
  for (let i = 0; i < reach.length; i++) if (mask[i * 2] === 0 && reach[i]) mask[i * 2] = INTERTIDAL;
}
