// Which blocks need the terrain shader's lake and shoreline paths. A
// false positive just costs shading time. Pad the queries for texture
// filtering so a block sharing a wet edge never gets the dry variant.
import { MAP_INLAND } from './flood';

/** Cells (land map texels) per side of one coarse square. */
const SIDE = 32;

class WaterCells {
  private cols: number;
  readonly has: Uint8Array;

  constructor(private data: Uint8Array | Uint16Array, private w: number, private h: number) {
    this.cols = Math.ceil(w / SIDE);
    this.has = new Uint8Array(this.cols * Math.ceil(h / SIDE));
  }

  /** The map changed in x0..x1 × y0..y1 (end not included). */
  refresh(x0: number, y0: number, x1: number, y1: number) {
    const { data, w, h, cols, has } = this;
    const flood = data instanceof Uint16Array;
    for (let cy = Math.floor(y0 / SIDE); cy * SIDE < y1; cy++) for (let cx = Math.floor(x0 / SIDE); cx * SIDE < x1; cx++) {
      const ex = Math.min(w, (cx + 1) * SIDE), ey = Math.min(h, (cy + 1) * SIDE);
      let found = 0;
      for (let y = cy * SIDE; y < ey && !found; y++) {
        const start = y * w + cx * SIDE, end = y * w + ex;
        if (flood) {
          for (let k = start; k < end; k++) if (data[k]) { found = 1; break; }
        } else {
          for (let k = start; k < end; k++) if (data[k] === MAP_INLAND) { found = 1; break; }
        }
      }
      has[cy * cols + cx] = found;
    }
  }

  /** Any water in (or a couple of cells from) x0..x1 × y0..y1? */
  any(x0: number, y0: number, x1: number, y1: number) {
    const cx0 = Math.floor(Math.max(0, x0 - 2) / SIDE), cx1 = Math.floor(Math.min(this.w - 1, x1 + 2) / SIDE);
    const cy0 = Math.floor(Math.max(0, y0 - 2) / SIDE), cy1 = Math.floor(Math.min(this.h - 1, y1 + 2) / SIDE);
    for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) if (this.has[y * this.cols + x]) return true;
    return false;
  }
}

export class LakeCells extends WaterCells {
  constructor(land: Uint8Array, w: number, h: number) {
    super(land, w, h);
    this.refresh(0, 0, w, h);
  }
}

/** Starts with the empty RG8 texture. One word per texel, nonzero for
 * either channel (sea/intertidal or swash), regardless of byte order. */
export class FloodCells extends WaterCells {
  constructor(mask: Uint8Array, w: number, h: number) {
    super(new Uint16Array(mask.buffer, mask.byteOffset, w * h), w, h);
  }
}
