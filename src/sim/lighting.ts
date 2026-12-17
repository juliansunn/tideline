// Baked terrain lighting: soft sun shadows (ray-marched over the heightmap
// toward the sun) and ambient occlusion (how far each cell sits below the
// average of its surroundings at a few radii). Gives cliffs, valleys and
// headlands their depth. Works on a coarser grid; the GPU interpolates.

export type LightMap = { data: Uint8Array; width: number; height: number };

export function bakeLight(
  elev: Float32Array, width: number, height: number, cell: [number, number],
  exag: number, sun: [number, number, number], factor = 2,
): LightMap {
  const w = Math.ceil(width / factor);
  const h = Math.ceil(height / factor);
  const z = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let j = 0; j < factor; j++)
        for (let i = 0; i < factor; i++) {
          const sx = x * factor + i;
          const sy = y * factor + j;
          if (sx < width && sy < height) {
            s += elev[sy * width + sx];
            n++;
          }
        }
      z[y * w + x] = (s / n) * exag;
    }
  const cx = (cell[0] * (width - 1)) / (w - 1);
  const cz = (cell[1] * (height - 1)) / (h - 1);
  let zmax = -Infinity;
  for (let i = 0; i < z.length; i++) zmax = Math.max(zmax, z[i]);

  // Shadows.
  const hl = Math.hypot(sun[0], sun[2]) || 1;
  const dirX = sun[0] / hl / cx; // grid cells per metre along the sun direction
  const dirZ = sun[2] / hl / cz;
  const rise = sun[1] / hl; // metres up per metre along
  const step = Math.min(cx, cz);
  const maxDist = 4000;
  // All cells march the same ray. Precompute the linear index offsets
  // and how many steps fit before the ray leaves each column and row.
  const distances: number[] = [];
  for (let d = step; d < maxDist; d += step * (d < 200 ? 1 : 2)) {
    if (Math.abs(dirX * d) > w - 1 || Math.abs(dirZ * d) > h - 1) break;
    distances.push(d);
  }
  const limit = (size: number, dir: number) => {
    const count = new Int32Array(size);
    for (let i = 0; i < size; i++) {
      let k = 0;
      while (k < distances.length) {
        const p = i + dir * distances[k];
        if (p < 0 || p > size - 1) break;
        k++;
      }
      count[i] = k;
    }
    return count;
  };
  const nx = limit(w, dirX), ny = limit(h, dirZ);
  const offsets = Int32Array.from(distances, d => Math.round(dirZ * d) * w + Math.round(dirX * d));
  const rises = Float64Array.from(distances, d => d * rise);
  const softness = Float64Array.from(distances, d => d * 0.06 + 3);
  const out = new Uint8Array(w * h * 2);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const index = y * w + x, z0 = z[index];
      const end = Math.min(nx[x], ny[y]);
      let occl = 0;
      for (let k = 0; k < end; k++) {
        const ray = z0 + rises[k];
        if (ray > zmax) break;
        const diff = z[index + offsets[k]] - ray;
        if (diff <= 0) continue;
        const o = diff / softness[k];
        if (o > occl) {
          occl = o;
          if (occl >= 1) break;
        }
      }
      const s = Math.min(1, occl);
      out[index * 2] = Math.round(Math.fround(1 - s * s * (3 - 2 * s)) * 255);
    }

  // Ambient occlusion from a summed-area table.
  const sat = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += z[y * w + x];
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const mean = (x: number, y: number, r: number) => {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const s = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
    return s / ((x1 - x0) * (y1 - y0));
  };
  const radii = [3, 10, 30];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = y * w + x;
      let occ = 0;
      for (const r of radii) occ += Math.max(0, mean(x, y, r) - z[c]) / (r * step);
      const ao = Math.min(1, Math.max(0.3, 1 - occ * 1.2));
      out[c * 2 + 1] = Math.round(ao * 255);
    }
  return { data: out, width: w, height: h };
}
