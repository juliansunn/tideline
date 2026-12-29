// Close-up aerial imagery for the explore window: sharper tiles around what
// the camera looks at, laid over the window's own imagery (~4 m/px).
//   level 0: USGS imagery basemap z16 (~1.9 m/px), 8×8 tiles (~4 km)
//   level 1: USGS NAIP z17 at 512 px (~0.5 m/px), 4×4 tiles (~1 km), fetched directly
// Each level is a GPU atlas addressed toroidally (tile x mod N, y mod N), so
// re-centring only loads the new tiles; a tile is copied in on the GPU when
// it arrives and fades in (slower near the eye). The terrain shader shows a
// level only where it is magnified on screen and eases each level in with the
// eye's range, so it sharpens as you come closer.

import * as THREE from 'three';
import type { Scene } from './scene';
import { Cancelled, hostOf, loads } from './loadQueue';
import { gpuOnlyTex } from './gpuOnly';
import { tilesUrl } from './labels';
import { roadsWanted } from './roads';
import { Workers } from './terrain/workers';
import { NAIP_BLANK_BYTES, naipTileUrl } from '../data/elevation';
import { photoTileUrl, usgsTile } from '../data/imagery';

/** Per-tile fade-in: slower for the tiles nearest the eye (most magnified, most
 *  visible), quicker for the outer ones. */
const FADE_NEAR_S = 1.8, FADE_FAR_S = 0.6;
const FADE_S = FADE_FAR_S; // fading out
const D = Math.PI / 180;
type Level = {
  z: number; n: number; px: number; maxRange: number; maxLoads: number;
  url: (x: number, y: number) => string;
  atlas: THREE.DataTexture; fade: Float32Array;
  /** tile currently in each slot ('' = none) and whether it has arrived */
  slot: string[]; ready: boolean[];
  x0: number; y0: number; loads: number;
  pending: Set<string>; failed: Set<string>;
};

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => ((1 - Math.log(Math.tan(lat * D) + 1 / Math.cos(lat * D)) / Math.PI) / 2) * 2 ** z;
const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / D;

// Reserve all 8x8 slots even on the 6x6 layout so the fine level always
// starts at the same offset. Pack four fades per fragment uniform vector.
const FINE_OFFSET = 8 * 8;
export const CLOSE_FADE_COUNT = FINE_OFFSET + 4 * 4;

const LEVELS_GLSL = /* glsl */ `
uniform sampler2D uClose0;
uniform sampler2D uClose1;
uniform vec4 uCloseFade[${CLOSE_FADE_COUNT / 4}];
uniform vec4 uCloseMap0;  // local x, z of the level's north-west tile corner; tiles per metre (x, z)
uniform vec4 uCloseMap1;
uniform vec4 uCloseSlot0; // slot of that tile (x0 mod n, y0 mod n), n, texels per tile
uniform vec4 uCloseSlot1;
uniform vec2 uCloseW;     // per level: fades with the eye's range, so a level doesn't switch on as a block
// RGB and coverage, including missing (black) pixels. Atlases have no mipmaps.
vec4 closeLevel(sampler2D atlas, int fadeOffset, vec4 m, vec4 sl, float lw, vec2 xz, vec2 dx, vec2 dy) {
  if (sl.z < 1.0 || lw <= 0.0) return vec4(0.0);
  vec2 t = (xz - m.xy) * m.zw;               // tiles from the level's corner
  vec2 e = min(t, vec2(sl.z) - t);
  float edge = min(e.x, e.y);
  // Skip even the fade lookup once the level is too fine to see.
  float tpp = max(length(dx * m.zw), length(dy * m.zw)) * sl.w;
  if (edge <= 0.0 || tpp >= 3.0) return vec4(0.0);
  vec2 slot = floor(t) + sl.xy;
  slot -= step(vec2(sl.z), slot) * sl.z; // wraps at most once
  int index = fadeOffset + int(slot.y) * int(sl.z) + int(slot.x);
  float f = uCloseFade[index / 4][index % 4];
  if (f <= 0.0) return vec4(0.0);
  float w = f * lw * (1.0 - smoothstep(1.5, 3.0, tpp));
  // Feather the level's outer tile so its edge doesn't show.
  w *= smoothstep(0.0, 0.6, edge);
  vec2 f2 = clamp(fract(t), 0.5 / sl.w, 1.0 - 0.5 / sl.w); // stay inside the slot
  vec3 c = textureLod(atlas, (slot + f2) / sl.z, 0.0).rgb;
  w *= smoothstep(0.015, 0.05, max(c.r, max(c.g, c.b)));
  return vec4(c, w);
}
`;
/** The same for a vertex shader: no derivatives, the sharpest there is. */
export const CLOSEUP_POINT_GLSL = /* glsl */ `${LEVELS_GLSL}
vec3 closeUpPoint(vec2 xz, sampler2D imagery, vec2 uv) {
  vec4 fine = closeLevel(uClose1, ${FINE_OFFSET}, uCloseMap1, uCloseSlot1, uCloseW.y, xz, vec2(0.0), vec2(0.0));
  if (fine.a >= 1.0) return fine.rgb;
  vec4 near = closeLevel(uClose0, 0, uCloseMap0, uCloseSlot0, uCloseW.x, xz, vec2(0.0), vec2(0.0));
  return mix(mix(textureLod(imagery, uv, 0.0).rgb, near.rgb, near.a), fine.rgb, fine.a);
}
`;
/** GLSL for the terrain shader: the close-up colour at local x, z, mixed over base. */
export const CLOSEUP_GLSL = /* glsl */ `${LEVELS_GLSL}
vec3 closeUp(vec2 xz, sampler2D imagery, vec2 uv) {
  // Take derivatives before adjacent pixels can pick different levels.
  vec2 dx = dFdx(xz), dy = dFdy(xz), du = dFdx(uv), dv = dFdy(uv);
  // Finest first: only fetch coarser photos where they contribute (#54).
  vec4 fine = closeLevel(uClose1, ${FINE_OFFSET}, uCloseMap1, uCloseSlot1, uCloseW.y, xz, dx, dy);
  if (fine.a >= 1.0) return fine.rgb;
  vec4 near = closeLevel(uClose0, 0, uCloseMap0, uCloseSlot0, uCloseW.x, xz, dx, dy);
  vec3 base = near.rgb;
  if (near.a < 1.0) base = mix(textureGrad(imagery, uv, du, dv).rgb, near.rgb, near.a);
  return mix(base, fine.rgb, fine.a);
}
`;

export class CloseUp {
  private levels: Level[];
  private last = 0;
  private disposed = false;
  /** fetch + decode + paint roads (roads.ts) off the main thread */
  private workers = new Workers(2);
  private vectorTiles = roadsWanted() ? tilesUrl() : null;
  enabled = true;

  constructor(private scene: Scene, small: boolean) {
    const fades = scene.shared.uCloseFade.value as Float32Array;
    const mk = (offset: number, z: number, n: number, px: number, maxRange: number, maxLoads: number, url: Level['url']): Level => {
      const size = n * px;
      const atlas = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size, THREE.RGBAFormat);
      atlas.minFilter = atlas.magFilter = THREE.LinearFilter;
      atlas.generateMipmaps = false;
      atlas.colorSpace = THREE.NoColorSpace;
      atlas.needsUpdate = true;
      gpuOnlyTex(atlas); // filled on the GPU (copyTextureToTexture) from then on
      const fade = fades.subarray(offset, offset + n * n);
      fade.fill(0);
      return { z, n, px, maxRange, maxLoads, url, atlas, fade, slot: new Array(n * n).fill(''), ready: new Array(n * n).fill(false), x0: 0, y0: 0, loads: 0, pending: new Set(), failed: new Set() };
    };
    this.levels = [
      // Level 0 is the near ground's photo: USGS, else EOX Sentinel-2 (imagery.ts). NAIP is US-only.
      mk(0, 16, small ? 6 : 8, 256, 6000, 6, (x, y) => photoTileUrl(16, x, y)!),
      mk(FINE_OFFSET, 17, 4, 512, 1500, 2, (x, y) => (usgsTile(17, x, y) ? naipTileUrl(17, x, y) : '')),
    ];
    const u = scene.shared;
    this.levels.forEach((L, i) => {
      u[`uClose${i}`].value = L.atlas;
    });
  }

  update() {
    const s = this.scene, far = s.farField;
    const now = performance.now() / 1000;
    // Match the engine's time cap. At 15 fps a 1/30 cap doubled the blur interval.
    const dt = this.last ? Math.min(0.1, now - this.last) : 0;
    this.last = now;
    if (!far) return;
    // Centred a little ahead when moving, so the tiles you're heading for come first.
    const [lx, lz] = s.lead(0.8, 400);
    const [lon, lat] = far.lonLat(lx, lz);
    const range = s.viewRange;
    this.levels.forEach((L, i) => {
      const u = s.shared;
      const on = this.enabled && s.closeupAllowed && s.nearOn && !s.quadTerrain && range < L.maxRange;
      // Re-centre on the target (whole tiles), keeping slots that still apply.
      const cx = Math.floor(tileX(lon, L.z)), cy = Math.floor(tileY(lat, L.z));
      const x0 = cx - Math.floor(L.n / 2), y0 = cy - Math.floor(L.n / 2);
      if (on) { L.x0 = x0; L.y0 = y0; }
      const mod = (v: number) => ((v % L.n) + L.n) % L.n;
      const want: Array<[number, number, number]> = [];
      for (let ty = L.y0; ty < L.y0 + L.n; ty++)
        for (let tx = L.x0; tx < L.x0 + L.n; tx++) {
          const k = `${tx}/${ty}`, si = mod(ty) * L.n + mod(tx);
          if (L.slot[si] !== k) { L.slot[si] = k; L.ready[si] = false; L.fade[si] = 0; }
          // Fade in once arrived; fade out when the level is off (too high up).
          if (L.ready[si]) {
            const dTiles = Math.hypot(tx + 0.5 - tileX(lon, L.z), ty + 0.5 - tileY(lat, L.z));
            const fadeIn = FADE_NEAR_S + (FADE_FAR_S - FADE_NEAR_S) * THREE.MathUtils.smoothstep(dTiles, 1, 3);
            L.fade[si] = on ? Math.min(1, L.fade[si] + dt / fadeIn) : Math.max(0, L.fade[si] - dt / FADE_S);
          }
          if (!L.ready[si] && on && !L.pending.has(k) && !L.failed.has(k)) want.push([tx, ty, Math.hypot(tx + 0.5 - tileX(lon, L.z), ty + 0.5 - tileY(lat, L.z))]);
        }
      want.sort((a, b) => a[2] - b[2]);
      for (const [tx, ty] of want) {
        if (L.loads >= L.maxLoads) break;
        this.load(L, tx, ty, mod(ty) * L.n + mod(tx));
      }
      // Local placement of the level (exact corners; linear between them over a few km).
      const [ax, az] = far.toLocal(lonOf(L.x0, L.z), latOf(L.y0, L.z));
      const [bx, bz] = far.toLocal(lonOf(L.x0 + L.n, L.z), latOf(L.y0 + L.n, L.z));
      (u[`uCloseMap${i}`].value as THREE.Vector4).set(ax, az, L.n / (bx - ax), L.n / (bz - az));
      (u[`uCloseSlot${i}`].value as THREE.Vector4).set(mod(L.x0), mod(L.y0), on || L.fade.some((f) => f > 0) ? L.n : 0, L.px);
      // The level eases in as the eye comes down through its range (no block switch-on).
      const lw = 1 - THREE.MathUtils.smoothstep(range, L.maxRange * 0.55, L.maxRange);
      (u.uCloseW.value as THREE.Vector2).setComponent(i, lw);
    });
  }

  private load(L: Level, tx: number, ty: number, si: number) {
    const k = `${tx}/${ty}`;
    const url = L.url(tx, ty);
    if (!url) { L.failed.add(k); return; } // outside USGS coverage, for good
    L.pending.add(k);
    L.loads++;
    // Through the shared queue: nearer tiles first; dropped if the level moved on.
    const prio = () => {
      if (this.disposed || L.slot[si] !== k) return null;
      const s = this.scene, far = s.farField;
      if (!far) return null;
      const [lon, lat] = far.lonLat(s.camera.target[0], s.camera.target[2]);
      return (L.z === 16 ? 250 : 210) - 10 * Math.hypot(tx + 0.5 - tileX(lon, L.z), ty + 0.5 - tileY(lat, L.z));
    };
    loads.add(`close:${L.z}/${k}`, hostOf(url), prio, async () => {
      const roads = (await this.vectorTiles) ?? undefined;
      const r = await this.workers.run({ kind: 'image', url: new URL(url, location.href).href, z: L.z, x: tx, y: ty, roads, minBytes: L.z > 16 ? NAIP_BLANK_BYTES : 0 });
      if (!r.img) throw new Error('no imagery');
      return r.img;
    })
      .then((bmp) => {
        if (this.disposed || L.slot[si] !== k) { bmp.close(); return; } // moved on meanwhile
        const src = new THREE.Texture(bmp);
        src.flipY = false;
        src.colorSpace = THREE.NoColorSpace;
        src.generateMipmaps = false;
        src.minFilter = src.magFilter = THREE.LinearFilter;
        src.needsUpdate = true;
        const sx = si % L.n, sy = Math.floor(si / L.n);
        this.scene.renderer.copyTextureToTexture(src, L.atlas, null, new THREE.Vector2(sx * L.px, sy * L.px));
        src.dispose();
        bmp.close();
        L.ready[si] = true;
      })
      .catch((e) => {
        if (this.disposed || e instanceof Cancelled) return;
        L.failed.add(k);
        setTimeout(() => L.failed.delete(k), 30_000); // a slow or failing export now isn't "no imagery" for the session
      })
      .finally(() => { L.pending.delete(k); L.loads--; });
  }

  dispose() {
    this.disposed = true;
    for (const L of this.levels) L.atlas.dispose();
    this.workers.dispose();
  }
}
