// The road surface near the eye. The ground's imagery has the roads painted on
// it (roads.ts), but at ~0.3-0.6 m a pixel a lane line is a smear by the time
// you stand on the street. Here the same roads (same lines, widths and
// colours, so one fades into the other) are laid over the ground as ribbons
// that carry coordinates instead of pixels: metres across and along the road,
// and to the next junction. The shader works out asphalt, kerbs, pavements,
// lane lines, stop lines and crossings from those, sharp at any distance.
//
// surfaceOf runs in the detail worker; the vertices follow the drawn ground on
// the GPU as buildings do (groundMap.ts).

import type { VectorTile } from '@mapbox/vector-tile';
import { offsetLine, roadStyle, type RoadStyle } from './roads';
import { COMMON } from './shaders';
import { GROUND_MAP_GLSL } from './groundMap';

/** Drawn right after the ground (60), whose depth it is tested against but never adds to. */
export const ROAD_ORDER = 61;
/** Seen out to here (m); it fades into the painted roads over the last part. */
export const ROAD_FAR = 320;
/** Longest piece of ribbon (m): short enough to lie on the ground's own triangles. */
const PIECE = 7;
const PAVEMENT = 1.9;
/** Cap on a tile's vertices (indices stay cheap and the upload small). */
const MAX_VERTS = 240_000;

type Pt = { x: number; y: number };
/** aRoad: across (m, + left of the line), along (m), to the junction's edge (m, < 0 inside), half width (m);
 *  aKind: surface (SURF), marks (MARK bits), lanes across, seed (0..255) */
export type RoadSurface = { index: Uint32Array; position: Float32Array; aRoad: Float32Array; aKind: Uint8Array; aGround: Float32Array };
export const SURF = { ASPHALT: 0, PAVEMENT: 1, DIRT: 2, JUNCTION: 3 } as const;
export const MARK = { CENTRE: 1, EDGES: 2, ONEWAY: 4, REVERSED: 8, STOP: 16, CROSSING: 32, KERB: 64, DECK: 128 } as const;

type Line = { M: Pt[]; at: number[]; s: RoadStyle; cls: string; seed: number; heights: number[] | null; keys: number[] };

const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const KZ = 2 ** 22;
const key = (p: Pt) => (Math.round(p.x * 10) + KZ / 2) * KZ + Math.round(p.y * 10) + KZ / 2;

/** The tile's roads as ribbons (metres from its north-west corner), those that matter less first.
 *  ground: height at tile units; deck: a bridge's own heights at its points; town: whether streets get pavements and crossings. */
export function surfaceOf(vt: VectorTile | null, mx: (p: number, e: number) => number, mz: (p: number, e: number) => number,
  ground: (x: number, y: number, e: number) => number | null, deck: (line: Pt[], M: Pt[], ext: number) => number[], town: boolean): RoadSurface | null {
  const tl = vt?.layers.transportation;
  if (!tl) return null;
  const ext = tl.extent, W = mx(ext, ext), H = mz(ext, ext);
  const lines: Line[] = [];
  // Legs and the widest road at each point, to tell junctions from bends.
  const nodes = new Map<number, { legs: number; half: number; rank: number; p: Pt }>();
  for (let i = 0; i < tl.length; i++) {
    const f = tl.feature(i);
    if (f.type !== 2) continue;
    const p = f.properties as Record<string, unknown>, cls = String(p.class);
    if (cls === 'path' || cls === 'rail' || cls === 'track' || cls === 'pier') continue;
    const s = roadStyle(p);
    if (!s) continue;
    const bridge = p.brunnel === 'bridge';
    for (const l of f.loadGeometry() as Pt[][]) {
      const pts = l.filter((q, k) => !k || q.x !== l[k - 1].x || q.y !== l[k - 1].y);
      if (pts.length < 2) continue;
      const M = pts.map((q) => ({ x: mx(q.x, ext), y: mz(q.y, ext) }));
      const at = [0];
      for (let k = 1; k < M.length; k++) at.push(at[k - 1] + Math.hypot(M[k].x - M[k - 1].x, M[k].y - M[k - 1].y));
      const keys = M.map(key);
      lines.push({ M, at, s, cls, seed: Math.floor(hash(i * 3.17 + M.length) * 255), heights: bridge ? deck(pts, M, ext) : null, keys });
      if (cls === 'service') continue; // a drive meeting a street doesn't break its lines
      keys.forEach((k, j) => {
        const legs = j > 0 && j < M.length - 1 ? 2 : 1, n = nodes.get(k);
        if (n) { n.legs += legs; n.half = Math.max(n.half, s.w / 2); n.rank = Math.max(n.rank, s.rank % 100); }
        else nodes.set(k, { legs, half: s.w / 2, rank: s.rank % 100, p: M[j] });
      });
    }
  }
  if (!lines.length) return null;
  lines.sort((a, b) => a.s.rank - b.s.rank);
  const pos: number[] = [], road: number[] = [], kind: number[] = [], gnd: number[] = [];
  /** pavements under every road's asphalt, so they never cross one */
  const under: number[] = [], over: number[] = [];
  const add = (x: number, z: number, across: number, along: number, gap: number, half: number, surf: number, marks: number, lanes: number, seed: number, h: number) => {
    pos.push(x, z); road.push(across, along, gap, half); kind.push(surf, marks, lanes, seed); gnd.push(h);
    return gnd.length - 1;
  };
  const heightAt = (x: number, z: number) => ground((x / W) * ext, (z / H) * ext, ext) ?? 0;

  for (const L of lines) {
    if (gnd.length > MAX_VERTS) break;
    const { M, at, s } = L, half = s.w / 2, len = at[at.length - 1];
    // Where along it the junctions are, and how far each reaches out.
    const jn: Array<{ s: number; r: number }> = [];
    if (L.cls !== 'service') L.keys.forEach((k, j) => {
      const n = nodes.get(k)!;
      if (n.legs >= 3) jn.push({ s: at[j], r: n.half + 0.8 });
    });
    const gapAt = (d: number) => jn.reduce((g, j) => Math.min(g, Math.abs(d - j.s) - j.r), 1e4);
    // Stations: the line's own points, then no piece too long, plus one halfway
    // between junctions, where the distance to the nearest turns round.
    const stops = new Set<number>(at);
    for (let k = 0; k + 1 < jn.length; k++) stops.add((jn[k].s + jn[k + 1].s) / 2 + (jn[k].r - jn[k + 1].r) / 2);
    const rough = [...stops].filter((d) => d >= 0 && d <= len).sort((a, b) => a - b), ds: number[] = [];
    for (let k = 0; k + 1 < rough.length; k++) {
      const n = Math.max(1, Math.ceil((rough[k + 1] - rough[k]) / PIECE));
      for (let q = 0; q < n; q++) ds.push(rough[k] + ((rough[k + 1] - rough[k]) * q) / n);
    }
    ds.push(len);
    const dirt = s.rgb[0] > 120;
    const walk = town && s.kerb && !L.heights && L.cls !== 'service';
    const major = s.rank % 100 >= 5;
    const marks = (s.centre ? MARK.CENTRE : 0) | (s.edges ? MARK.EDGES : 0) | (s.oneway ? MARK.ONEWAY : 0) | (s.oneway === -1 ? MARK.REVERSED : 0)
      | (L.cls !== 'motorway' && L.cls !== 'service' && s.w !== 5.5 && !dirt ? MARK.STOP : 0) | (town && major && L.cls !== 'motorway' ? MARK.CROSSING : 0) | (walk ? MARK.KERB : 0) | (L.heights ? MARK.DECK : 0);
    const lanes = s.oneway ? s.lanes : L.cls === 'trunk' || L.cls === 'primary' || L.cls === 'motorway' ? 4 : 2;
    const out = walk ? half + PAVEMENT : half;
    // The line at half its width either side, mitred at its own points, then cut at the stations.
    const sides = [out, half, 0, -half, -out].map((d) => offsetLine(M, d));
    const cut = (side: Pt[], d: number, j: number): Pt => {
      const t = Math.min(1, Math.max(0, (d - at[j]) / (at[j + 1] - at[j] || 1)));
      return { x: side[j].x + (side[j + 1].x - side[j].x) * t, y: side[j].y + (side[j + 1].y - side[j].y) * t };
    };
    let prev: number[] | null = null, j = 0;
    for (let q = 0; q < ds.length; q++) {
      const d = ds[q];
      while (j < M.length - 2 && at[j + 1] <= d) j++;
      const mid = cut(M, d, j), gap = gapAt(d);
      const h = L.heights ? L.heights[j] + ((L.heights[j + 1] - L.heights[j]) * (d - at[j])) / (at[j + 1] - at[j] || 1) : null;
      const row = [half, 0, -half].map((a, k) => { const p = cut(sides[k + 1], d, j); return add(p.x, p.y, a, d, gap, half, dirt ? SURF.DIRT : SURF.ASPHALT, marks, lanes, L.seed, h ?? heightAt(p.x, p.y)); });
      if (walk) for (const [a, k] of [[out, 0], [half, 1], [-half, 3], [-out, 4]] as const) { const p = cut(sides[k], d, j); row.push(add(p.x, p.y, a, d, gap, half, SURF.PAVEMENT, marks, lanes, L.seed, heightAt(p.x, p.y))); }
      // Pieces whose middles are in this tile (the rest is the neighbour's to draw).
      const pm = q ? cut(M, (ds[q - 1] + d) / 2, Math.max(0, d <= at[j] ? j - 1 : j)) : mid;
      if (prev && pm.x >= 0 && pm.y >= 0 && pm.x < W && pm.y < H) {
        const quad = (to: number[], a: number, b: number) => to.push(prev![a], prev![b], row[b], prev![a], row[b], row[a]);
        quad(over, 0, 1); quad(over, 1, 2);
        if (walk) { quad(under, 3, 4); quad(under, 5, 6); }
      }
      prev = row;
    }
  }
  // Junctions: one plain disc over the ends that meet there.
  for (const n of nodes.values()) {
    if (n.legs < 3 || n.p.x < 0 || n.p.y < 0 || n.p.x >= W || n.p.y >= H || gnd.length > MAX_VERTS) continue;
    const r = n.half * 0.98, seed = Math.floor(hash(n.p.x + n.p.y * 1.7) * 255);
    const put = (x: number, z: number, a: number) => add(x, z, a, 0, -1, n.half, SURF.JUNCTION, 0, 0, seed, heightAt(x, z));
    const c = put(n.p.x, n.p.y, 0), ring = Array.from({ length: 12 }, (_, k) => put(n.p.x + Math.cos((k * Math.PI) / 6) * r, n.p.y + Math.sin((k * Math.PI) / 6) * r, r));
    ring.forEach((v, k) => over.push(c, v, ring[(k + 1) % 12]));
  }
  if (!over.length) return null;
  const index = new Uint32Array(under.length + over.length);
  index.set(under); index.set(over, under.length);
  return { index, position: new Float32Array(pos), aRoad: new Float32Array(road), aKind: new Uint8Array(kind), aGround: new Float32Array(gnd) };
}

export const ROAD_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec2 position;
in vec4 aRoad;
in vec4 aKind;
in float aGround;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uFade;
out vec3 vPos;
out vec4 vRoad;
out vec2 vLocal;
out float vKeep;
flat out vec4 vKind;
void main() {
  vec4 w = modelMatrix * vec4(position.x, 0.0, position.y, 1.0);
  float r = length(w.xz - uEye.xz);
  // (A margin past the fade: a piece's far corner mustn't go before its near one.)
  if (r > ${(ROAD_FAR + 40).toFixed(1)} || uReflPass > 0.5 || uFade <= 0.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  bool deck = mod(floor(aKind.y / ${MARK.DECK.toFixed(1)}), 2.0) > 0.5;
  float g = deck ? max(aGround, mapGround(w.xz, -1.0e4) + 0.25) + 0.04 / uExag : mapGround(w.xz, aGround);
  w.y = g * uExag + 0.04;
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vRoad = aRoad;
  vKind = aKind;
  vLocal = position;
  vKeep = uFade;
  // Drawn a little nearer than it is: the ground's triangles aren't exactly
  // the ribbon's, and would show through it in patches.
  vec3 to = uEye - w.xyz;
  float dist = max(length(to), 0.1);
  w.xyz += to * min(0.12, (0.12 + 0.014 * dist) / dist);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const ROAD_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec4 vRoad;
in vec2 vLocal;
in float vKeep;
flat in vec4 vKind;
out highp vec4 fragColor;
bool marked(float bit) { return mod(floor(vKind.y / bit), 2.0) > 0.5; }
// How much of a pixel (px metres wide) a stripe |x| < half covers.
float stripe(float x, float halfW, float px) {
  return clamp((halfW - abs(x)) / px + 0.5, 0.0, 1.0) * min(1.0, 2.0 * halfW / px + 0.15);
}
void main() {
  float across = vRoad.x, along = vRoad.y, gap = vRoad.z, hw = vRoad.w;
  float pa = max(fwidth(across), 0.002), pl = max(fwidth(along), 0.002), pg = max(fwidth(gap), 0.002);
  float px = max(max(length(dFdx(vLocal)), length(dFdy(vLocal))), 0.002);
  float dist = length(uEye - vPos), a = abs(across), seed = vKind.w / 255.0;
  float show = vKeep * (1.0 - smoothstep(${(ROAD_FAR * 0.6).toFixed(1)}, ${ROAD_FAR.toFixed(1)}, dist));
  if (show <= 0.003) discard;
  // Grain at three sizes, each gone before it is finer than a pixel.
  float coarse = vnoise(vLocal * 0.35 + seed * 40.0) - 0.5;
  float mid = (vnoise(vLocal * 2.3) - 0.5) * (1.0 - smoothstep(0.12, 0.4, px));
  float grit = 0.0;
  if (px < 0.03) {
    // Two lattices at odd angles: one alone shows its weave.
    vec2 g1 = mat2(0.83, 0.56, -0.56, 0.83) * vLocal, g2 = mat2(0.29, -0.96, 0.96, 0.29) * vLocal;
    grit = (vnoise(g1 * 21.0) + vnoise(g2 * 34.0) - 1.0) * 0.75 * (1.0 - smoothstep(0.005, 0.02, px));
  }
  vec3 col;
  float alpha = 1.0, gloss = 0.0;
  if (vKind.x == ${SURF.PAVEMENT.toFixed(1)}) {
    float e = a - hw; // from the road's edge
    col = vec3(0.56, 0.55, 0.53) * (1.0 + 0.14 * coarse + 0.08 * mid + 0.14 * grit);
    // Slabs of 1.5 m, each a slightly different grey.
    vec2 slab = vec2(along, e - 0.18) / 1.5;
    col *= 0.96 + 0.08 * hash(floor(slab) + seed);
    vec2 jt = abs(fract(slab + 0.5) - 0.5) * 1.5;
    col *= 1.0 - 0.35 * max(stripe(jt.x, 0.008, pl), step(0.3, e) * stripe(jt.y, 0.008, pa));
    // The kerbstone: a pale top, and its face, in shade, over the gutter.
    float top = clamp((0.18 - e) / pa + 0.5, 0.0, 1.0);
    col = mix(col, vec3(0.66, 0.65, 0.62) * (1.0 + 0.1 * mid), top);
    col *= 1.0 - 0.6 * stripe(e - 0.02, 0.035, pa) - 0.3 * stripe(e - 0.19, 0.012, pa);
    alpha = 0.92 * (1.0 - smoothstep(${(PAVEMENT - 0.12).toFixed(2)}, ${PAVEMENT.toFixed(2)}, e));
  } else if (vKind.x == ${SURF.DIRT.toFixed(1)}) {
    col = vec3(0.54, 0.47, 0.37) * (1.0 + 0.35 * coarse + 0.3 * mid + 0.4 * grit);
    col *= 1.0 - 0.16 * (1.0 - smoothstep(0.15, 0.45, abs(a - 0.85))); // two wheel ruts
    alpha = 0.75 * (1.0 - smoothstep(hw - 0.8 + coarse, hw, a));
  } else {
    bool junction = vKind.x == ${SURF.JUNCTION.toFixed(1)};
    float tone = 0.29 + 0.05 * seed * 0.5;
    col = vec3(tone, tone * 1.012, tone * 1.045) * (1.0 + 0.2 * coarse + 0.13 * mid + 0.4 * grit);
    float lane = 2.0 * hw / max(vKind.z, 1.0);
    if (!junction) {
      // Worn paler where the wheels run, darker with oil down the middle.
      float inLane = (fract((across + hw) / lane) - 0.5) * lane;
      float wear = smoothstep(0.0, 6.0, gap + 3.0);
      col *= 1.0 + wear * (0.07 * (1.0 - smoothstep(0.15, 0.5, abs(abs(inLane) - 0.8))) - 0.08 * (1.0 - smoothstep(0.1, 0.45, abs(inLane))));
      col *= 1.0 - 0.22 * smoothstep(hw - 0.7, hw, a); // grit and leaves in the gutter
    }
    if (px < 0.2) {
      // Tar-filled cracks, and here and there a patch from old roadworks.
      float fade = 1.0 - smoothstep(0.05, 0.2, px);
      float ridge = abs(vnoise(vLocal * 0.42 + 9.0) + 0.16 * vnoise(vLocal * 1.7) + 0.05 * vnoise(vLocal * 7.0) - 0.6);
      float crack = 1.0 - smoothstep(0.004, 0.008 + px * 0.35, ridge);
      col *= 1.0 - 0.3 * crack * fade * smoothstep(0.5, 0.62, vnoise(vLocal * 0.07 + seed * 9.0));
      if (!junction) {
        vec2 id = vec2(floor(along / 14.0), step(0.0, across));
        float h = hash(id + seed * 31.0);
        vec2 q = vec2(mod(along, 14.0) - 3.0 - 8.0 * fract(h * 7.0), a - hw * 0.5);
        vec2 b = abs(q) - vec2(0.8 + 1.6 * fract(h * 13.0), hw * 0.28);
        float patch_ = clamp(-max(b.x, b.y) / px + 0.5, 0.0, 1.0);
        if (h < 0.22) col *= 1.0 - 0.2 * patch_ * fade;
        // Manhole covers.
        if (h > 0.86) {
          float r = length(vec2(q.x, a - hw * 0.45));
          float lid = clamp((0.33 - r) / px + 0.5, 0.0, 1.0);
          float grid = px < 0.03 ? 0.35 * step(0.5, fract(q.x * 14.0)) * step(0.5, fract(across * 14.0)) : 0.09;
          col = mix(col, vec3(0.2, 0.19, 0.18) * (0.8 + grid), lid * fade);
          col *= 1.0 - 0.5 * stripe(r - 0.35, 0.02, px) * fade;
        }
      }
    }
    if (!junction) {
      // Paint: chipped and thin where it's been driven over.
      float worn = 0.9 - 0.45 * smoothstep(0.15, 0.4, mid + 0.5 * coarse + 0.8 * grit);
      float open_ = clamp(gap / pg + 0.5, 0.0, 1.0); // none inside junctions
      float back = marked(${MARK.CROSSING.toFixed(1)}) ? 4.4 : 1.2; // the lines stop short of the stop line
      float run = clamp((gap - back) / pg + 0.5, 0.0, 1.0);
      float white = 0.0, yellow = 0.0;
      if (marked(${MARK.EDGES.toFixed(1)})) {
        float l = stripe(across - (hw - 0.5), 0.065, pa), r = stripe(across + (hw - 0.5), 0.065, pa);
        if (marked(${MARK.ONEWAY.toFixed(1)})) { bool rev = marked(${MARK.REVERSED.toFixed(1)}); yellow = rev ? r : l; white = rev ? l : r; }
        else white = max(l, r);
        white *= open_; yellow *= open_;
      }
      if (marked(${MARK.CENTRE.toFixed(1)})) yellow = max(yellow, run * max(stripe(across - 0.13, 0.055, pa), stripe(across + 0.13, 0.055, pa)));
      if (vKind.z > 1.5 && (marked(${MARK.ONEWAY.toFixed(1)}) || vKind.z > 2.5)) {
        // Dashes: 3 m on, 9 m off; solid on the way up to a junction.
        float t = abs(fract((across + hw) / lane + 0.5) - 0.5) * lane;
        float inner = step(lane * 0.5, hw - a) * (marked(${MARK.ONEWAY.toFixed(1)}) ? 1.0 : step(lane * 0.5, a));
        float s = mod(along, 12.0), dash = clamp((1.5 - abs(s - 6.0)) / pl + 0.5, 0.0, 1.0);
        dash = mix(dash, 0.25, smoothstep(3.0, 9.0, pl));
        if (gap < 22.0 && marked(${MARK.CROSSING.toFixed(1)})) dash = 1.0;
        white = max(white, inner * run * dash * stripe(t, 0.055, pa));
      }
      if (gap < 9.0 && marked(${MARK.STOP.toFixed(1)}) && a < hw - 0.35) {
        if (marked(${MARK.CROSSING.toFixed(1)})) {
          // A ladder crossing across the whole road, between the kerbs.
          float bars = clamp((0.3 - abs(mod(across, 1.2) - 0.6)) / pa + 0.5, 0.0, 1.0);
          white = max(white, bars * clamp((1.3 - abs(gap - 1.7)) / pg + 0.5, 0.0, 1.0));
        }
      }
      // The stop line, on the side that arrives: gap falls along the way of travel.
      float toward = -sign(dFdx(gap) * dFdx(along) + dFdy(gap) * dFdy(along));
      if (gap < 9.0 && marked(${MARK.STOP.toFixed(1)}) && !(marked(${MARK.ONEWAY.toFixed(1)}) && toward < 0.0 != marked(${MARK.REVERSED.toFixed(1)}))) {
        float at = marked(${MARK.CROSSING.toFixed(1)}) ? 3.9 : 0.7;
        float mine = marked(${MARK.ONEWAY.toFixed(1)}) ? 1.0 : clamp((-across * toward - 0.2) / pa + 0.5, 0.0, 1.0);
        white = max(white, mine * step(a, hw - 0.4) * clamp((0.2 - abs(gap - at)) / pg + 0.5, 0.0, 1.0));
      }
      col = mix(col, vec3(0.86, 0.86, 0.83) * (1.0 + 0.1 * grit), white * worn);
      col = mix(col, vec3(0.86, 0.66, 0.16) * (1.0 + 0.1 * grit), yellow * worn);
    }
    gloss = 1.0;
    if (!junction && !marked(${MARK.KERB.toFixed(1)}) && !marked(${MARK.DECK.toFixed(1)})) alpha = 1.0 - smoothstep(hw - 0.25 - px, hw + 0.08 * coarse, a); // crumbling edge
  }
  float sh = sunShadow(vPos, vec3(0.0, 1.0, 0.0));
  vec3 light = uAmbient * 0.88 + uSunColor * max(uSun.y, 0.0) * 0.95 * sh;
  col *= rainDarkening(1.0) * (1.0 - 0.25 * uRain * gloss);
  vec3 lit = col * light * 1.1;
  // Wet asphalt mirrors the sky, most where water stands.
  if (uRain * gloss > 0.0) {
    vec3 V = normalize(uEye - vPos), R = vec3(-V.x, V.y, -V.z);
    float g = 1.0 - max(V.y, 0.0);
    lit += uRain * mix(uHorizon, uZenith, sqrt(R.y)) * (0.03 + 0.4 * g * g * g * g) * smoothstep(-0.25, 0.3, coarse);
  }
  fragColor = vec4(aerialPerspective(lit, vPos, 0.0), alpha * show);
}`;
