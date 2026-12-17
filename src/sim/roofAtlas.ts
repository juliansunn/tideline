// Roofs textured with the aerial photo of themselves. Each building's roof
// is cut out of the tile's photo (its footprint's box, padded) and packed with
// the others into one small texture (an atlas), so only roofs cost texture
// memory, not the whole tile. Vertices get atlas coordinates; the building
// shader uses them on faces that look up (roofs, parapet caps, rooftop units).

type Img = { data: Uint8ClampedArray; w: number; h: number };
export type Atlas = { data: Uint8Array; w: number; h: number };

const PAD = 2;

type Crop = { x0: number; y0: number; x1: number; y1: number; v0: number; v1: number; ax: number; ay: number; w: number; h: number };

export class RoofAtlas {
  private crops: Crop[] = [];

  /** A building: its box in tile fractions and the range of its vertices. */
  add(u0: number, v0: number, u1: number, v1: number, vStart: number, vEnd: number, img: Img) {
    const x0 = Math.max(0, Math.floor(u0 * img.w) - PAD), y0 = Math.max(0, Math.floor(v0 * img.h) - PAD);
    const x1 = Math.min(img.w, Math.ceil(u1 * img.w) + PAD), y1 = Math.min(img.h, Math.ceil(v1 * img.h) + PAD);
    if (x1 - x0 < 2 || y1 - y0 < 2 || vEnd <= vStart) return;
    this.crops.push({ x0, y0, x1, y1, v0: vStart, v1: vEnd, ax: 0, ay: 0, w: 0, h: 0 });
  }

  /** Pack (at most maxW wide and tall, shrinking every crop alike if they
   *  don't fit), copy the pixels, and write each vertex's atlas coordinates
   *  (uv, two per vertex) from its tile fraction (fracOf). */
  build(img: Img, pos: ArrayLike<number>, uv: Float32Array, fracOf: (x: number, z: number) => [number, number], maxW: number): Atlas | null {
    if (!this.crops.length) return null;
    let area = 0;
    for (const c of this.crops) area += (c.x1 - c.x0) * (c.y1 - c.y0);
    let s = Math.min(1, Math.sqrt((maxW * maxW * 0.8) / area));
    const W = Math.min(maxW, 1 << Math.ceil(Math.log2(Math.max(64, Math.sqrt(area * s * s * 1.3)))));
    const order = [...this.crops].sort((a, b) => b.y1 - b.y0 - (a.y1 - a.y0));
    let H = 0;
    for (let tries = 0; tries < 12; tries++) {
      let x = 0, y = 0, row = 0, ok = true;
      for (const c of order) {
        c.w = Math.max(2, Math.round((c.x1 - c.x0) * s)); c.h = Math.max(2, Math.round((c.y1 - c.y0) * s));
        if (x + c.w > W) { x = 0; y += row; row = 0; }
        if (c.w > W || y + c.h > maxW) { ok = false; break; }
        c.ax = x; c.ay = y; x += c.w; row = Math.max(row, c.h);
      }
      H = y + row;
      if (ok) break;
      s *= 0.88;
      if (tries === 11) return null;
    }
    H = Math.max(4, H);
    const data = new Uint8Array(W * H * 4);
    const src = img.data;
    // Per column of a crop: the two photo columns and the weight between them.
    const xa = new Int32Array(maxW), xb = new Int32Array(maxW), txs = new Float32Array(maxW);
    for (const c of this.crops) {
      const kx = (c.x1 - c.x0) / c.w, ky = (c.y1 - c.y0) / c.h;
      if (kx === 1 && ky === 1) {
        // Not scaled: the photo's rows as they are (opaque, so alpha is already 255).
        for (let j = 0; j < c.h; j++) {
          const s0 = ((c.y0 + j) * img.w + c.x0) * 4;
          data.set(src.subarray(s0, s0 + c.w * 4), ((c.ay + j) * W + c.ax) * 4);
        }
      } else {
        for (let i = 0; i < c.w; i++) {
          const fx = c.x0 + (i + 0.5) * kx - 0.5;
          xa[i] = Math.max(0, Math.min(img.w - 1, Math.floor(fx)));
          xb[i] = Math.min(img.w - 1, xa[i] + 1);
          txs[i] = Math.min(1, Math.max(0, fx - xa[i]));
        }
        for (let j = 0; j < c.h; j++) {
          // Bilinear from the photo.
          const fy = c.y0 + (j + 0.5) * ky - 0.5;
          const ya = Math.max(0, Math.min(img.h - 1, Math.floor(fy))), yb = Math.min(img.h - 1, ya + 1), ty = Math.min(1, Math.max(0, fy - ya));
          const ra0 = ya * img.w, rb0 = yb * img.w;
          let o = ((c.ay + j) * W + c.ax) * 4;
          for (let i = 0; i < c.w; i++, o += 4) {
            const tx = txs[i], a0 = (ra0 + xa[i]) * 4, b0 = (ra0 + xb[i]) * 4, c0 = (rb0 + xa[i]) * 4, d0 = (rb0 + xb[i]) * 4;
            for (let k = 0; k < 3; k++) data[o + k] = (src[a0 + k] * (1 - tx) + src[b0 + k] * tx) * (1 - ty) + (src[c0 + k] * (1 - tx) + src[d0 + k] * tx) * ty;
            data[o + 3] = 255;
          }
        }
      }
      for (let v = c.v0; v < c.v1; v++) {
        const [fu, fv] = fracOf(pos[v * 3], pos[v * 3 + 2]);
        const px = Math.min(c.x1, Math.max(c.x0, fu * img.w)), py = Math.min(c.y1, Math.max(c.y0, fv * img.h));
        uv[v * 2] = (c.ax + ((px - c.x0) / (c.x1 - c.x0)) * c.w) / W;
        uv[v * 2 + 1] = (c.ay + ((py - c.y0) / (c.y1 - c.y0)) * c.h) / H;
      }
    }
    return { data, w: W, h: H };
  }
}
