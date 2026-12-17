// Which parts of the window have a lake or river on the land map, coarsely:
// the ground there draws with the lake shader, everywhere else with one that
// leaves it out. Just having that code in the shader cost about a third of a
// street-level frame, on ground that has no lake at all.

/** Cells (land map texels) per side of one coarse square. */
const SIDE = 32;
/** The land map's code for inland water (flood.ts MAP_*). */
const INLAND = 3;

export class LakeCells {
  private cols: number;
  private has: Uint8Array;

  constructor(private land: Uint8Array, private w: number, private h: number) {
    this.cols = Math.ceil(w / SIDE);
    this.has = new Uint8Array(this.cols * Math.ceil(h / SIDE));
    this.refresh(0, 0, w, h);
  }

  /** The land map changed in x0..x1 × y0..y1 (end not included). */
  refresh(x0: number, y0: number, x1: number, y1: number) {
    const { land, w, h, cols, has } = this;
    for (let cy = Math.floor(y0 / SIDE); cy * SIDE < y1; cy++) for (let cx = Math.floor(x0 / SIDE); cx * SIDE < x1; cx++) {
      const ex = Math.min(w, (cx + 1) * SIDE), ey = Math.min(h, (cy + 1) * SIDE);
      let found = 0;
      for (let y = cy * SIDE; y < ey && !found; y++) {
        for (let k = y * w + cx * SIDE, end = y * w + ex; k < end; k++) if (land[k] === INLAND) { found = 1; break; }
      }
      has[cy * cols + cx] = found;
    }
  }

  /** Any inland water in (or a couple of cells from) x0..x1 × y0..y1? */
  any(x0: number, y0: number, x1: number, y1: number) {
    const cx0 = Math.floor(Math.max(0, x0 - 2) / SIDE), cx1 = Math.floor(Math.min(this.w - 1, x1 + 2) / SIDE);
    const cy0 = Math.floor(Math.max(0, y0 - 2) / SIDE), cy1 = Math.floor(Math.min(this.h - 1, y1 + 2) / SIDE);
    for (let y = cy0; y <= cy1; y++) for (let x = cx0; x <= cx1; x++) if (this.has[y * this.cols + x]) return true;
    return false;
  }
}
