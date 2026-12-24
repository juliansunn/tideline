// Window terrain LOD (explore mode): nested square grids centred under the
// camera, each level twice as coarse as the one inside it (a geometry
// clipmap). Each level morphs into the next one out over the outer part of
// its square, by distance from the eye, so the surface changes smoothly as
// the camera moves (no vertex pops) and a level's border matches the coarser
// level exactly (no cracks). A coarser level skips what the finer one draws.
// High up, the fine levels have morphed away entirely and aren't drawn.
//
// All in texel units of the window's elevation grid. The GLSL and the CPU
// mirror (clipHeight) are kept side by side so they stay identical.

import { HEIGHT_EASE_GLSL } from './heightEase';
import { gridMeshHeight } from './meshHeight';

/** Morph from M0 to M1 of a level's half-width; beyond M1 it is the coarser level. */
export const M0 = 0.65;
export const M1 = 0.9;
export const MAX_LEVELS = 9;

export type ClipState = {
  /** cells per level side (even) */
  n: number;
  /** level 0 vertex spacing, texels */
  s0: number;
  levels: number;
  /** eye in texel coords (x, row) and its height above ground in texels */
  eye: [number, number];
  hEye: number;
  /** per level: snapped centre, texels */
  centres: Array<[number, number]>;
};

export const spacing = (st: Pick<ClipState, 's0'>, l: number) => st.s0 * 2 ** l;
export const half = (st: Pick<ClipState, 's0' | 'n'>, l: number) => (st.n / 2) * spacing(st, l);

/** Snap each level's centre under the eye (multiples of twice its spacing). */
export function placeLevels(st: ClipState) {
  st.centres = [];
  for (let l = 0; l < st.levels; l++) {
    const s2 = 2 * spacing(st, l);
    st.centres.push([Math.round(st.eye[0] / s2) * s2, Math.round(st.eye[1] / s2) * s2]);
  }
}

/** Whether level l is drawn at all (high up it has morphed into the next). */
export const levelShown = (st: ClipState, l: number) => l === st.levels - 1 || st.hEye < M1 * half(st, l);

/** Which level draws a texel point: the finest whose kept area reaches it. */
export function levelAt(st: ClipState, tx: number, ty: number) {
  const d = Math.max(Math.abs(tx - st.eye[0]), Math.abs(ty - st.eye[1]), st.hEye);
  for (let l = 0; l < st.levels - 1; l++) if (d < M1 * half(st, l)) return l;
  return st.levels - 1;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Morphed height of level l's vertex at texel point (tx, ty) (multiples of its spacing). */
export function vertexHeight(st: ClipState, l: number, tx: number, ty: number, elev: (x: number, y: number) => number) {
  const s = spacing(st, l);
  const hf = elev(tx, ty);
  const d = Math.max(Math.abs(tx - st.eye[0]), Math.abs(ty - st.eye[1]), st.hEye);
  const a = clamp01((d / half(st, l) - M0) / (M1 - M0));
  if (a <= 0) return hf;
  const ox = Math.abs(Math.round(tx / s)) % 2, oy = Math.abs(Math.round(ty / s)) % 2;
  let hc = hf;
  if (ox && !oy) hc = (elev(tx - s, ty) + elev(tx + s, ty)) / 2;
  else if (!ox && oy) hc = (elev(tx, ty - s) + elev(tx, ty + s)) / 2;
  else if (ox && oy) hc = (elev(tx + s, ty - s) + elev(tx - s, ty + s)) / 2; // the b–c diagonal of the coarser cell
  return hf + (hc - hf) * a;
}

/** Height as drawn at texel point (tx, ty): the level drawing there, its triangles, morphed. */
export function clipHeight(st: ClipState, tx: number, ty: number, elev: (x: number, y: number) => number) {
  const l = levelAt(st, tx, ty);
  const s = spacing(st, l), [cx, cy] = st.centres[l], n = st.n;
  const x0 = cx - (n / 2) * s, y0 = cy - (n / 2) * s;
  return gridMeshHeight((tx - x0) / (n * s), (ty - y0) / (n * s), n + 1, n + 1, (i, j) => vertexHeight(st, l, x0 + i * s, y0 + j * s, elev));
}

/** GLSL: uniforms + the same functions (needs COMMON's elevAt / uSize). */
export const CLIP_GLSL = /* glsl */ `${HEIGHT_EASE_GLSL}
const float M0 = ${M0.toFixed(4)};
const float M1 = ${M1.toFixed(4)};
uniform int uLod;            // this mesh's level
uniform float uLodN;         // cells per side
uniform float uLodS0;        // level 0 spacing, texels
uniform vec3 uLodEye;        // eye x, row (texels) and height above ground (texels)
uniform vec2 uLodC[${MAX_LEVELS}]; // snapped centres
float lodSpacing(int l) { return uLodS0 * exp2(float(l)); }
float lodHalf(int l) { return 0.5 * uLodN * lodSpacing(l); }
float lodDist(vec2 t) { vec2 d = abs(t - uLodEye.xy); return max(max(d.x, d.y), uLodEye.z); }
float lodElev(vec2 t) { ivec2 p = ivec2(round(t)); return elevAt(p) + easeAt(p); }
float lodVertexHeight(int l, vec2 t) {
  float s = lodSpacing(l);
  float hf = lodElev(t);
  float a = clamp((lodDist(t) / lodHalf(l) - M0) / (M1 - M0), 0.0, 1.0);
  if (a <= 0.0) return hf;
  vec2 o = mod(abs(round(t / s)), 2.0);
  float hc = hf;
  if (o.x > 0.5 && o.y < 0.5) hc = 0.5 * (lodElev(t - vec2(s, 0.0)) + lodElev(t + vec2(s, 0.0)));
  else if (o.x < 0.5 && o.y > 0.5) hc = 0.5 * (lodElev(t - vec2(0.0, s)) + lodElev(t + vec2(0.0, s)));
  else if (o.x > 0.5 && o.y > 0.5) hc = 0.5 * (lodElev(t + vec2(s, -s)) + lodElev(t + vec2(-s, s)));
  return mix(hf, hc, a);
}
// This level's vertex for grid uv (0..1): texel point.
vec2 lodPoint(vec2 uv) { return uLodC[uLod] + (uv - 0.5) * uLodN * lodSpacing(uLod); }
// Fragment at texel point t: drawn by a finer level instead?
bool lodSkip(vec2 t) { return uLod > 0 && lodDist(t) < M1 * lodHalf(uLod - 1); }
`;
