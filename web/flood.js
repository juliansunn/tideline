// Connected flooding on an elevation grid.
//
// A flat water level floods every low cell ("bathtub" model), which wrongly
// fills ponds and basements behind dunes. Here water only spreads from the
// open sea through neighbouring cells that are below the level, so low ground
// cut off from the ocean stays dry. Wave runup then spreads a limited distance
// inland from that waterline, up to level + runup.

export const WATER = 255;
export const SWASH = 255;

/** Cells on the grid edge that are clearly sea (below `seaBelow` m MLLW). */
export function findOceanSeeds(elev, width, height, seaBelow = -0.5) {
  const seeds = [];
  const add = (i) => {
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
 * @param {Float32Array} elev metres above MLLW, row-major, row 0 = north
 * @param {number} width
 * @param {number} height
 * @param {Int32Array} seeds ocean cells to start from
 * @param {number} level still-water level (m MLLW)
 * @param {number} runup extra reach of waves above the level (m)
 * @param {number} maxSwashCells how far inland (in cells) runup may travel
 * @param {Uint8Array} [out] RG pairs: R = water, G = swash zone
 * @param {object} [scratch] reusable buffers
 * @returns {{mask: Uint8Array, wet: number, swash: number}}
 */
export function flood(elev, width, height, seeds, level, runup, maxSwashCells, out, scratch = {}) {
  const n = width * height;
  const mask = out && out.length === n * 2 ? out : new Uint8Array(n * 2);
  mask.fill(0);
  if (!scratch.queue || scratch.queue.length < n) {
    scratch.queue = new Int32Array(n);
    scratch.dist = new Uint16Array(n);
  }
  const queue = scratch.queue;
  const dist = scratch.dist;
  let head = 0;
  let tail = 0;

  for (let k = 0; k < seeds.length; k++) {
    const i = seeds[k];
    if (elev[i] < level && mask[i * 2] === 0) {
      mask[i * 2] = WATER;
      queue[tail++] = i;
    }
  }
  while (head < tail) {
    const i = queue[head++];
    const x = i % width;
    if (x > 0) tail = visitWater(i - 1, elev, level, mask, queue, tail);
    if (x < width - 1) tail = visitWater(i + 1, elev, level, mask, queue, tail);
    if (i >= width) tail = visitWater(i - width, elev, level, mask, queue, tail);
    if (i < n - width) tail = visitWater(i + width, elev, level, mask, queue, tail);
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
      const neighbours = [
        x > 0 ? i - 1 : -1,
        x < width - 1 ? i + 1 : -1,
        i >= width ? i - width : -1,
        i < n - width ? i + width : -1,
      ];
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

function visitWater(j, elev, level, mask, queue, tail) {
  if (mask[j * 2] === 0 && elev[j] < level) {
    mask[j * 2] = WATER;
    queue[tail++] = j;
  }
  return tail;
}
