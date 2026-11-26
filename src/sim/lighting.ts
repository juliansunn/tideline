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
  const vis = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const z0 = z[y * w + x];
      let occl = 0;
      for (let d = step; d < maxDist; d += step * (d < 200 ? 1 : 2)) {
        const ray = z0 + d * rise;
        if (ray > zmax) break;
        const fx = x + dirX * d;
        const fy = y + dirZ * d;
        if (fx < 0 || fy < 0 || fx > w - 1 || fy > h - 1) break;
        const t = z[Math.round(fy) * w + Math.round(fx)];
        const o = (t - ray) / (d * 0.06 + 3);
        if (o > occl) {
          occl = o;
          if (occl >= 1) break;
        }
      }
      const s = Math.min(1, Math.max(0, occl));
      vis[y * w + x] = 1 - s * s * (3 - 2 * s);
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
  const out = new Uint8Array(w * h * 2);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = y * w + x;
      let occ = 0;
      for (const r of radii) occ += Math.max(0, mean(x, y, r) - z[c]) / (r * step);
      const ao = Math.min(1, Math.max(0.3, 1 - occ * 1.2));
      out[c * 2] = Math.round(vis[c] * 255);
      out[c * 2 + 1] = Math.round(ao * 255);
    }
  return { data: out, width: w, height: h };
}
