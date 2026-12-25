// Heights that are replaced under ground already on screen (a coastal survey
// landing on a drawn window tile) ease over instead of stepping. The window's
// elevation array and texture take the new heights at once, so the sea, the
// waves and the probe are right straight away. What the terrain mesh (and the
// ground map under buildings and trees, the slopes it is shaded by and the
// seabed seen through the water) draws is new + (old − new) × weight,
// the weight running 1 → 0. GLSL and the CPU's at() read the same numbers.

import * as THREE from 'three';
import { joinRects, type Rect } from './textureEdits';

/** Tiles easing at once: the whole window, as surveys fetched together land together. */
export const EASE_LAYERS = 9;
/** Below this much change (m) there is nothing to ease. */
const MIN_STEP = 0.02;

export class HeightEase {
  private tw: number;
  private th: number;
  /** Per window slot: 1 → 0 while easing, and the layer its differences are in (-1: none). */
  private left = new Array<number>(9).fill(0);
  private layer = new Array<number>(9).fill(-1);
  private redrawn: Rect | null = null;
  private settled = false;
  private diff: Float32Array | null = null;
  private tex: THREE.DataArrayTexture | null = null;
  private blank = new THREE.DataArrayTexture(new Float32Array(1), 1, 1, 1);
  readonly uniforms = {
    uEase: { value: this.blank },
    uEaseSlot: { value: Array.from({ length: 9 }, () => new THREE.Vector2()) }, // weight, layer
  };

  constructor(private width: number, private height: number) {
    this.tw = width / 3;
    this.th = height / 3;
    this.format(this.blank);
  }

  private format(t: THREE.DataArrayTexture) {
    t.format = THREE.RedFormat;
    t.type = THREE.FloatType;
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
  }

  private weight(slot: number) {
    const k = this.left[slot];
    return k * k * (3 - 2 * k);
  }

  /** The heights of a drawn slot changed from old to now (window-sized arrays):
   *  carry on from what is drawn, wherever an earlier ease had got to. */
  hold(slot: number, old: Float32Array, now: Float32Array) {
    const { tw, th, width } = this, w = this.weight(slot), n = tw * th;
    const x0 = (slot % 3) * tw, y0 = Math.floor(slot / 3) * th;
    const changed = () => {
      for (let y = 0; y < th; y++) for (let x = 0, o = (y0 + y) * width + x0; x < tw; x++, o++) if (Math.abs(old[o] - now[o]) > MIN_STEP) return true;
      return false;
    };
    if (!changed()) return;
    let l = this.layer[slot];
    if (l < 0) {
      l = 0;
      while (this.layer.includes(l)) l++;
    }
    if (!this.diff || !this.tex) {
      this.diff = new Float32Array(n * EASE_LAYERS);
      this.tex = new THREE.DataArrayTexture(this.diff, tw, th, EASE_LAYERS);
      this.format(this.tex);
      this.uniforms.uEase.value = this.tex;
    }
    const d = this.diff;
    for (let y = 0, i = l * n; y < th; y++)
      for (let x = 0, o = (y0 + y) * width + x0; x < tw; x++, o++, i++) d[i] = (w > 0 ? d[i] * w : 0) + old[o] - now[o];
    this.layer[slot] = l;
    this.left[slot] = 1;
    this.tex.addLayerUpdate(l); // only this layer goes to the GPU
    this.tex.needsUpdate = true;
    this.send();
  }

  /** Advance by a share of the whole ease (0..1). */
  step(share: number) {
    if (!this.tex) return;
    for (let i = 0; i < 9; i++) {
      if (this.layer[i] < 0) continue;
      this.left[i] = Math.max(0, this.left[i] - share);
      if (!this.left[i]) { this.layer[i] = -1; this.settled = true; }
    }
    if (this.layer.every((l) => l < 0)) this.free();
    this.send();
  }

  /** The window moved by (di, dj) tiles east/north: eases go with their tiles. */
  shift(di: number, dj: number) {
    const left = this.left.slice(), layer = this.layer.slice();
    for (let i = 0; i < 9; i++) {
      const c = (i % 3) + di, r = Math.floor(i / 3) - dj, inside = c >= 0 && c < 3 && r >= 0 && r < 3;
      this.left[i] = inside ? left[r * 3 + c] : 0;
      this.layer[i] = inside ? layer[r * 3 + c] : -1;
    }
    this.send();
  }

  /** What to add to the new height at a texel (m). */
  at(x: number, y: number) {
    if (!this.diff) return 0;
    const c = Math.floor(x / this.tw), r = Math.floor(y / this.th), slot = r * 3 + c, l = this.layer[slot];
    return l < 0 ? 0 : this.weight(slot) * this.diff[l * this.tw * this.th + (y - r * this.th) * this.tw + (x - c * this.tw)];
  }

  /** Texels whose drawn heights changed since the last call, for the maps
   *  derived from them (slopes, the smoothed seabed): the easing tiles, once
   *  more after they settle (settled: some of it won't change again). Null: none. */
  takeChanged(): { rect: Rect; settled: boolean } | null {
    const { tw, th } = this;
    let now: Rect | null = null;
    this.layer.forEach((l, i) => {
      const x0 = (i % 3) * tw, y0 = Math.floor(i / 3) * th;
      if (l >= 0) now = joinRects(now, { x0, y0, x1: x0 + tw, y1: y0 + th });
    });
    const rect = joinRects(now, this.redrawn), settled = this.settled;
    this.redrawn = now;
    this.settled = false;
    return rect && { rect, settled };
  }

  /** What is drawn now, in steps of 1/n (for the ground map's redraws). */
  signature(n: number) {
    return this.diff ? this.uniforms.uEaseSlot.value.map((s) => Math.ceil(s.x * n)).join() : '';
  }

  private send() {
    this.uniforms.uEaseSlot.value.forEach((v, i) => v.set(this.layer[i] < 0 ? 0 : this.weight(i), Math.max(0, this.layer[i])));
  }

  private free() {
    this.tex?.dispose();
    this.tex = this.diff = null;
    this.uniforms.uEase.value = this.blank;
  }

  dispose() {
    this.free();
    this.blank.dispose();
  }
}

/** GLSL twin of HeightEase.at (needs COMMON's uSize). */
export const HEIGHT_EASE_GLSL = /* glsl */ `
uniform highp sampler2DArray uEase;
uniform vec2 uEaseSlot[9]; // weight, layer
float easeAt(ivec2 p) {
  p = clamp(p, ivec2(0), uSize - 1);
  ivec2 size = uSize / 3, t = p / size;
  vec2 s = uEaseSlot[t.y * 3 + t.x];
  return s.x > 0.0 ? s.x * texelFetch(uEase, ivec3(p - t * size, int(s.y + 0.5)), 0).r : 0.0;
}
`;
