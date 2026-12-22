// Vehicle shapes for the traffic layer (cars.ts). Near the eye: bodies lofted
// through cross-sections along their length (rounded shoulders, a raked
// windscreen, real wheel arches with round wheels in them); far off, a few
// tapered boxes with the same outline. Nose toward -z, wheels on y = 0.
//
// Every vertex carries a colour and a material code (the `mat` attribute, MAT),
// which the shader in cars.ts turns into paint, glass, lamps and so on.

import * as THREE from 'three';

/** Codes in the `mat` attribute. PAINT takes the instance's colour and gets door seams; PANEL the colour only. */
export const MAT = { MATTE: 0, PAINT: 1, GLASS: 2, HEAD: 3, TAIL: 4, METAL: 5, PANEL: 6 } as const;
type RGB = readonly [number, number, number];
type P3 = readonly [number, number, number];

const DARK: RGB = [0.025, 0.026, 0.028], TYRE: RGB = [0.03, 0.03, 0.032], RIM: RGB = [0.55, 0.56, 0.58];
const GLASS: RGB = [0.03, 0.035, 0.04], WHITE: RGB = [1, 1, 1], LAMP: RGB = [0.85, 0.87, 0.9], RED: RGB = [0.5, 0.02, 0.02];

/** Collects triangles, then makes one geometry. */
class Mesher {
  pos: number[] = []; nrm: number[] = []; col: number[] = []; mat: number[] = [];

  private vertex(p: P3, n: P3, c: RGB, m: number) {
    this.pos.push(...p); this.nrm.push(...n); this.col.push(...c); this.mat.push(m);
  }

  /** A quad a-b-c-d with one normal per corner, wound to face along them. */
  quad(p: P3[], n: P3[], c: RGB, m: number) {
    const [a, b, d] = [p[0], p[1], p[2]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const s = [0, 1, 2].reduce((t, k) => t + face[k] * (n[0][k] + n[1][k] + n[2][k] + n[3][k]), 0);
    for (const k of s >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) this.vertex(p[k], n[k], c, m);
  }

  /** A flat quad facing away from `from`. */
  flat(p: P3[], from: P3, c: RGB, m: number) {
    const u = [0, 1, 2].map((k) => p[2][k] - p[0][k]), v = [0, 1, 2].map((k) => p[3][k] - p[1][k]);
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    const out = [0, 1, 2].reduce((t, k) => t + n[k] * ((p[0][k] + p[2][k]) / 2 - from[k]), 0) >= 0 ? 1 : -1;
    n = n.map((q) => (q / l) * out);
    this.quad(p, [n, n, n, n] as unknown as P3[], c, m);
  }

  /** A box (w × h × l, bottom centre at x, y, z), its top pulled in by taper (x) and front/back (z0, z1). */
  box(w: number, h: number, l: number, x: number, y: number, z: number, c: RGB, m: number, taper = 0, z0 = 0, z1 = 0) {
    const a = w / 2, b = a - taper, f = z - l / 2, r = z + l / 2, mid: P3 = [x, y + h / 2, z];
    const B: P3[] = [[x - a, y, f], [x + a, y, f], [x + a, y, r], [x - a, y, r]];
    const T: P3[] = [[x - b, y + h, f + z0], [x + b, y + h, f + z0], [x + b, y + h, r - z1], [x - b, y + h, r - z1]];
    this.flat(T, mid, c, m);
    this.flat(B, mid, c, m);
    for (let k = 0; k < 4; k++) { const j = (k + 1) % 4; this.flat([B[k], B[j], T[j], T[k]], mid, c, m); }
  }

  /** A wheel across x: tread, tyre wall and a five-spoke alloy (or a plain steel hub) on the outer face. */
  wheel(x: number, z: number, r: number, width: number, sides: number, spokes: boolean) {
    const out = Math.sign(x), xo = x + (out * width) / 2, xi = x - (out * width) / 2;
    const at = (k: number, q: number, px: number): P3 => { const a = (k / sides) * Math.PI * 2; return [px, r + Math.cos(a) * q, z + Math.sin(a) * q]; };
    const side: P3 = [out, 0, 0], sn = [side, side, side, side];
    const ri = r * 0.68;
    for (let k = 0; k < sides; k++) {
      const n = (j: number): P3 => { const a = (j / sides) * Math.PI * 2; return [0, Math.cos(a), Math.sin(a)]; };
      this.quad([at(k, r, xi), at(k, r, xo), at(k + 1, r, xo), at(k + 1, r, xi)], [n(k), n(k), n(k + 1), n(k + 1)], TYRE, MAT.MATTE);
      this.quad([at(k, ri, xo), at(k, r, xo), at(k + 1, r, xo), at(k + 1, ri, xo)], sn, TYRE, MAT.MATTE);
      const hub: P3 = [xo - out * 0.03, r, z];
      this.quad([hub, at(k, ri, xo - out * 0.03), at(k + 1, ri, xo - out * 0.03), hub], sn, spokes ? DARK : RIM, spokes ? MAT.MATTE : MAT.METAL);
    }
    if (!spokes) return;
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), h = r * 0.13, e = ri * 0.98;
      const q = (u: number, v: number): P3 => [xo - out * 0.008, r + c * u - s * v, z + s * u + c * v];
      this.quad([q(0, -h), q(e, -h * 0.8), q(e, h * 0.8), q(0, h)], sn, RIM, MAT.METAL);
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('mat', new THREE.Float32BufferAttribute(this.mat, 1));
    return g;
  }
}

/** Piecewise-linear through [z, value] knots. */
const along = (knots: ReadonlyArray<readonly [number, number]>, z: number) => {
  if (z <= knots[0][0]) return knots[0][1];
  for (let k = 1; k < knots.length; k++) {
    const [a, u] = knots[k - 1], [b, v] = knots[k];
    if (z <= b) return u + ((v - u) * (z - a)) / (b - a || 1);
  }
  return knots[knots.length - 1][1];
};

type Knots = ReadonlyArray<readonly [number, number]>;
type Body = {
  /** half length, half width (m) */
  L: number; W: number;
  /** wheels: front and rear axle (z), radius */
  front: number; rear: number; r: number;
  /** ground clearance; top of the body (bonnet, waist, boot) along z */
  sill: number; top: Knots;
  /** the cabin: foot of the windscreen, roof front, roof back, foot of the rear glass; roof height; pillars [from, to] */
  cabin: [number, number, number, number]; roof: number; pillars: Array<[number, number]>;
  /** open load bed from here back (pickups) */
  bed?: number;
};

export const BODIES: Record<'sedan' | 'suv' | 'pickup' | 'hatch', Body> = {
  sedan: {
    L: 2.35, W: 0.92, front: -1.42, rear: 1.38, r: 0.33, sill: 0.2,
    top: [[-2.35, 0.6], [-2.1, 0.74], [-1.0, 0.92], [1.3, 0.98], [2.1, 1.0], [2.35, 0.9]],
    cabin: [-1.02, -0.2, 0.85, 1.72], roof: 1.45, pillars: [[0.22, 0.32], [1.08, 1.2]],
  },
  suv: {
    L: 2.35, W: 0.96, front: -1.45, rear: 1.42, r: 0.38, sill: 0.27,
    top: [[-2.35, 0.78], [-2.15, 0.96], [-1.05, 1.08], [2.2, 1.12], [2.35, 1.0]],
    cabin: [-1.1, -0.42, 1.78, 2.2], roof: 1.74, pillars: [[0.18, 0.3], [1.15, 1.28]],
  },
  pickup: {
    L: 2.75, W: 0.99, front: -1.75, rear: 1.65, r: 0.4, sill: 0.33,
    top: [[-2.75, 0.86], [-2.55, 1.06], [-1.35, 1.16], [2.75, 1.2]],
    cabin: [-1.38, -0.75, 0.72, 0.86], roof: 1.86, pillars: [[-0.02, 0.1]], bed: 0.95,
  },
  hatch: {
    L: 2.05, W: 0.88, front: -1.3, rear: 1.22, r: 0.31, sill: 0.19,
    top: [[-2.05, 0.62], [-1.85, 0.78], [-0.98, 0.95], [1.9, 1.0], [2.05, 0.86]],
    cabin: [-1.05, -0.3, 1.2, 1.88], roof: 1.5, pillars: [[0.2, 0.3], [1.1, 1.26]],
  },
};
export type CarKind = keyof typeof BODIES;
export const CAR_KINDS = Object.keys(BODIES) as CarKind[];
/** Which body a car (0..1) has: about as they're bought in the US. */
export const carKind = (h: number): CarKind => (h < 0.44 ? 'suv' : h < 0.7 ? 'sedan' : h < 0.88 ? 'pickup' : 'hatch');

/** A car near the eye. */
export function carNear(kind: CarKind) {
  const b = BODIES[kind], m = new Mesher();
  const arch = b.r + 0.07;
  // Stations along the body: closer together round the nose, tail and arches.
  const zs = new Set<number>([-b.L, -b.L + 0.06, -b.L + 0.18, b.L - 0.18, b.L - 0.06, b.L, ...b.top.map((k) => k[0])]);
  for (const c of [b.front, b.rear]) for (let k = 0; k <= 8; k++) zs.add(c - Math.cos((k / 8) * Math.PI) * arch);
  const st = [...zs].filter((z) => z >= -b.L && z <= b.L).sort((p, q) => p - q);
  const floor = (z: number) => b.sill + 0.1 * Math.max(0, (Math.abs(z) - (b.L - 0.35)) / 0.35); // the bumpers' undersides sweep up
  const bottom = (z: number) => {
    let y = floor(z);
    for (const c of [b.front, b.rear]) { const d = Math.abs(z - c); if (d < arch) y = Math.max(y, b.r + Math.sqrt(arch * arch - d * d) - 0.02); }
    return y;
  };
  const half = (z: number) => {
    const e = Math.max(0, Math.abs(z) - (b.L - 0.55)) / 0.55; // rounded in plan at both ends
    return b.W * (1 - 0.16 * e * e);
  };
  // A cross-section, from the sill round the shoulder to the middle (right side).
  const ring = (z: number): P3[] => {
    const w = half(z), t = along(b.top, z), y0 = Math.min(bottom(z), t - 0.12), h = t - y0;
    return [[w * 0.95, y0, z], [w, y0 + h * 0.22, z], [w, y0 + h * 0.6, z], [w * 0.975, y0 + h * 0.84, z],
      [w * 0.9, t - 0.015, z], [w * 0.55, t + 0.02, z], [0, t + 0.03, z]];
  };
  const rings = st.map(ring), n = rings[0].length;
  // Smooth normals over the whole skin.
  const N = rings.map((r) => r.map(() => [0, 0, 0]));
  for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j + 1 < n; j++) {
    const a = rings[i][j], c = rings[i + 1][j + 1], d = rings[i + 1][j], e = rings[i][j + 1];
    const u = [0, 1, 2].map((k) => c[k] - a[k]), v = [0, 1, 2].map((k) => e[k] - d[k]);
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const s = f[0] + f[1] >= 0 ? 1 : -1, l = Math.hypot(f[0], f[1], f[2]) || 1;
    for (const [p, q] of [[i, j], [i + 1, j + 1], [i + 1, j], [i, j + 1]]) for (let k = 0; k < 3; k++) N[p][q][k] += (f[k] * s) / l;
  }
  const unit = N.map((r) => r.map((v, j) => {
    if (j === n - 1) v[0] = 0; // the two halves meet without a crease
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l] as P3;
  }));
  const flip = (p: P3, s: number): P3 => [p[0] * s, p[1], p[2]];
  for (const s of [1, -1]) {
    for (let i = 0; i + 1 < rings.length; i++) {
      for (let j = 0; j + 1 < n; j++) {
        const q: Array<[number, number]> = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        m.quad(q.map(([a, c]) => flip(rings[a][c], s)), q.map(([a, c]) => flip(unit[a][c], s)), WHITE, MAT.PAINT);
      }
      // Underside and wheel wells.
      const a = flip(rings[i][0], s), c = flip(rings[i + 1][0], s);
      const down: P3 = [0, -1, 0], xi = b.W * 0.6 * s, out: P3 = [s, 0, 0];
      m.quad([a, c, [xi, c[1], c[2]], [xi, a[1], a[2]]], [down, down, down, down], DARK, MAT.MATTE);
      m.quad([[xi, a[1], a[2]], [xi, c[1], c[2]], [xi, floor(c[2]), c[2]], [xi, floor(a[2]), a[2]]], [out, out, out, out], DARK, MAT.MATTE);
      m.quad([[xi, floor(a[2]), a[2]], [xi, floor(c[2]), c[2]], [0, floor(c[2]), c[2]], [0, floor(a[2]), a[2]]], [down, down, down, down], DARK, MAT.MATTE);
      // Unpainted cladding along the sill.
      if (kind !== 'sedan' && Math.abs(a[1] - b.sill) < 0.02 && Math.abs(c[1] - b.sill) < 0.02)
        m.quad([[a[0] + 0.012 * s, a[1], a[2]], [c[0] + 0.012 * s, c[1], c[2]], [half(c[2]) * s * 1.006, c[1] + 0.15, c[2]], [half(a[2]) * s * 1.006, a[1] + 0.15, a[2]]],
          [[s, 0, 0], [s, 0, 0], [s, 0, 0], [s, 0, 0]], DARK, MAT.MATTE);
    }
    // Nose and tail.
    for (const [i, z] of [[0, -1], [rings.length - 1, 1]] as const)
      for (let j = 0; j + 1 < n; j++) {
        const a = flip(rings[i][j], s), c = flip(rings[i][j + 1], s);
        m.quad([a, c, [0, c[1], c[2]], [0, a[1], a[2]]], [[0, 0, z], [0, 0, z], [0, 0, z], [0, 0, z]], WHITE, MAT.PAINT);
      }
    for (const c of [b.front, b.rear]) m.wheel(s * (b.W - 0.13), c, b.r, 0.23, 14, true);
  }
  // Cabin: glass all round, a painted roof, pillars between the side windows.
  const [z0, z1, z2, z3] = b.cabin;
  const wb = b.W * 0.9, wr = b.W * 0.7, sideTop = b.roof - 0.06;
  const foot = (z: number) => along(b.top, z) - 0.02;
  // Height of the glasshouse's upper edge along z, and its half width there.
  const lid = (z: number) => (z < z1 ? foot(z0) + ((sideTop - foot(z0)) * (z - z0)) / (z1 - z0) : z > z2 ? foot(z3) + ((sideTop - foot(z3)) * (z3 - z)) / (z3 - z2) : sideTop);
  const wide = (z: number) => wb + (wr - wb) * Math.max(0, Math.min(1, (lid(z) - foot(z)) / (sideTop - foot(z))));
  const cuts = [...new Set([z0, z1, z2, z3, ...b.pillars.flat()])].filter((z) => z >= z0 && z <= z3).sort((p, q) => p - q);
  for (const s of [1, -1]) for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], c = cuts[i + 1], mid = (a + c) / 2;
    const pillar = b.pillars.some(([p, q]) => mid > p && mid < q);
    m.flat([[wb * s, foot(a), a], [wb * s, foot(c), c], [wide(c) * s, lid(c), c], [wide(a) * s, lid(a), a]], [0, 1, 0], pillar ? DARK : GLASS, pillar ? MAT.MATTE : MAT.GLASS);
  }
  m.flat([[-wb, foot(z0), z0], [wb, foot(z0), z0], [wr, sideTop, z1], [-wr, sideTop, z1]], [0, 0.6, 0.5], GLASS, MAT.GLASS);
  m.flat([[-wb, foot(z3), z3], [wb, foot(z3), z3], [wr, sideTop, z2], [-wr, sideTop, z2]], [0, 0.6, 0], GLASS, MAT.GLASS);
  // A-pillars and the rear ones, in the body's colour over the glass's edges.
  for (const s of [1, -1]) for (const [p, q] of [[z0, z1], [z3, z2]]) {
    const o = 0.012, w = 0.075, e = Math.sign(p - q); // towards the car's end
    m.flat([[wb * s + o * s, foot(p), p], [wr * s + o * s, sideTop, q], [(wr - w) * s, sideTop + o, q + e * o], [(wb - w) * s, foot(p) + o, p + e * o]], [0, 0.4, (z1 + z2) / 2], WHITE, MAT.PANEL);
  }
  // Roof: softly crowned, a little over the glass.
  const rz = [z1 - 0.06, z1 + 0.15, (z1 + z2) / 2, z2 - 0.15, z2 + 0.06];
  const ry = [sideTop, b.roof - 0.012, b.roof + 0.01, b.roof - 0.012, sideTop];
  for (let i = 0; i + 1 < rz.length; i++) for (const s of [1, -1]) {
    const na = (k: number, edge: boolean): P3 => { const t = (k - 2) * 0.22, e = edge ? 0.55 * s : 0, l = Math.hypot(e, 1, t); return [e / l, 1 / l, t / l]; };
    m.quad([[wr * s, sideTop, rz[i]], [wr * s, sideTop, rz[i + 1]], [wr * 0.72 * s, ry[i + 1], rz[i + 1]], [wr * 0.72 * s, ry[i], rz[i]]], [na(i, true), na(i + 1, true), na(i + 1, false), na(i, false)], WHITE, MAT.PANEL);
    m.quad([[wr * 0.72 * s, ry[i], rz[i]], [wr * 0.72 * s, ry[i + 1], rz[i + 1]], [0, ry[i + 1] + 0.01, rz[i + 1]], [0, ry[i] + 0.01, rz[i]]], [na(i, false), na(i + 1, false), na(i + 1, false), na(i, false)], WHITE, MAT.PANEL);
  }
  // Lamps wrap the corners; grille, plates, mirrors.
  const yh = along(b.top, -b.L) - 0.17, yt = along(b.top, b.L) - 0.27;
  for (const s of [1, -1]) {
    m.box(0.42, 0.13, 0.2, s * (half(b.L) - 0.2), yh, -b.L + 0.085, LAMP, MAT.HEAD);
    m.box(0.36, 0.17, 0.2, s * (half(b.L) - 0.17), yt, b.L - 0.085, RED, MAT.TAIL);
    m.box(0.2, 0.13, 0.1, s * (b.W + 0.08), foot(z0) + 0.05, z0 + 0.38, WHITE, MAT.PANEL, 0.02);
    if (kind === 'suv') m.box(0.03, 0.035, (z2 - z1) * 0.8, s * wr * 0.86, b.roof - 0.02, (z1 + z2) / 2, DARK, MAT.MATTE);
  }
  m.box(half(b.L) * 1.05, 0.17, 0.05, 0, Math.max(yh - 0.16, floor(b.L) + 0.03), -b.L - 0.002, DARK, MAT.MATTE, 0.04);
  m.box(half(b.L) * 1.3, 0.1, 0.05, 0, b.sill + 0.15, -b.L - 0.002, DARK, MAT.MATTE, -0.04);
  m.box(half(b.L) * 1.5, 0.12, 0.05, 0, b.sill + 0.12, b.L + 0.002, DARK, MAT.MATTE);
  m.box(0.31, 0.15, 0.02, 0, yt - 0.02, b.L + 0.012, [0.8, 0.82, 0.85], MAT.MATTE);
  if (b.bed !== undefined) {
    // The open bed: a dark liner set into the top.
    const y = along(b.top, 1.8) + 0.036;
    m.flat([[-b.W * 0.78, y, b.bed], [b.W * 0.78, y, b.bed], [b.W * 0.78, y, b.L - 0.12], [-b.W * 0.78, y, b.L - 0.12]], [0, 0, 1.8], DARK, MAT.MATTE);
  }
  return m.geometry();
}

/** A car farther off: the same outline in tapered boxes. */
export function carFar() {
  const m = new Mesher();
  m.box(1.84, 0.68, 4.5, 0, 0.28, 0, WHITE, MAT.PANEL, 0.08, 0.12, 0.08);
  m.box(1.62, 0.5, 2.9, 0, 0.95, 0.3, GLASS, MAT.GLASS, 0.17, 0.75, 0.55);
  m.box(1.3, 0.05, 1.6, 0, 1.44, 0.2, WHITE, MAT.PANEL, 0.03);
  for (const z of [-1.4, 1.38]) m.box(1.86, 0.6, 0.62, 0, 0, z, TYRE, MAT.MATTE);
  return m.geometry();
}

/** An articulated lorry. near: round wheels, a shaped cab, chassis and lamps. */
export function truck(near: boolean) {
  const m = new Mesher();
  const body: RGB = [0.8, 0.81, 0.82], alu: RGB = [0.5, 0.51, 0.53];
  m.box(2.55, 2.75, 12.6, 0, 1.2, 1.6, body, MAT.MATTE); // trailer
  if (!near) {
    m.box(2.4, 2.1, 2.5, 0, 0.9, -6.5, WHITE, MAT.PANEL, 0.12, 0.35, 0);
    m.box(2.2, 0.7, 0.4, 0, 2.05, -7.42, GLASS, MAT.GLASS, 0.05, 0.12);
    m.box(2.4, 0.95, 2.2, 0, 0, -6.4, TYRE, MAT.MATTE);
    m.box(2.4, 0.95, 4.4, 0, 0, 5.4, TYRE, MAT.MATTE);
    m.box(1.2, 0.35, 13, 0, 0.85, 0, DARK, MAT.MATTE);
    return m.geometry();
  }
  // Trailer: posts down its sides, a frame round the doors, rails, lamps, the under-run bar.
  for (const s of [1, -1]) {
    for (let k = 0; k <= 12; k++) m.box(0.03, 2.6, 0.06, s * 1.285, 1.27, -4.6 + k * 1.035, [0.68, 0.69, 0.7], MAT.MATTE);
    m.box(0.05, 0.14, 12.6, s * 1.28, 1.16, 1.6, alu, MAT.METAL);
    m.box(0.05, 0.1, 12.6, s * 1.28, 3.88, 1.6, alu, MAT.METAL);
    m.box(0.02, 0.6, 5.2, s * 1.2, 0.5, 0.2, [0.7, 0.71, 0.72], MAT.MATTE); // side skirt
    m.box(0.3, 0.14, 0.05, s * 1.0, 1.0, 7.92, RED, MAT.TAIL);
    m.box(0.05, 2.5, 0.03, s * 0.06, 1.32, 7.91, alu, MAT.METAL);
    m.box(0.12, 0.6, 0.1, s * 0.7, 0.45, 7.8, DARK, MAT.MATTE);
    // Tractor: tanks, steps, stacks, mirrors, lamps.
    m.box(0.55, 0.55, 1.5, s * 0.98, 0.45, -4.95, alu, MAT.METAL, 0.06);
    m.box(0.14, 1.9, 0.14, s * 1.06, 1.9, -5.12, alu, MAT.METAL);
    m.box(0.14, 0.45, 0.12, s * 1.42, 2.0, -6.75, DARK, MAT.MATTE);
    m.box(0.34, 0.2, 0.1, s * 0.92, 0.85, -7.98, LAMP, MAT.HEAD, 0.02);
    m.flat([[s * 1.205, 1.95, -6.7], [s * 1.205, 1.95, -5.95], [s * 1.19, 2.6, -5.95], [s * 1.19, 2.6, -6.55]], [0, 2, -6.3], GLASS, MAT.GLASS);
    m.wheel(s * 1.05, -6.95, 0.5, 0.3, 16, false);
    for (const z of [-4.75, -3.65, 5.7, 6.85]) m.wheel(s * 0.98, z, 0.5, 0.52, 16, false);
  }
  m.box(2.0, 0.12, 0.1, 0, 0.42, 7.85, alu, MAT.METAL);
  m.box(1.0, 0.3, 13.4, 0, 0.85, 0.4, DARK, MAT.MATTE);
  // Bonnet, cab and the fairing over it.
  m.box(1.95, 0.95, 1.35, 0, 0.75, -7.3, WHITE, MAT.PANEL, 0.12, 0.12, 0);
  m.box(2.35, 0.35, 2.7, 0, 0.6, -6.35, WHITE, MAT.PANEL);
  m.box(2.38, 1.75, 1.75, 0, 0.95, -5.85, WHITE, MAT.PANEL, 0.03, 0.12, 0);
  m.box(2.32, 1.05, 1.62, 0, 2.7, -5.8, WHITE, MAT.PANEL, 0.12, 0.75, 0);
  m.flat([[-1.05, 1.82, -6.72], [1.05, 1.82, -6.72], [1.0, 2.62, -6.63], [-1.0, 2.62, -6.63]], [0, 2, -5.8], GLASS, MAT.GLASS);
  m.box(1.15, 0.75, 0.05, 0, 0.8, -7.97, alu, MAT.METAL, 0.06);
  for (let k = 0; k < 4; k++) m.box(1.0, 0.05, 0.03, 0, 0.9 + k * 0.15, -8.0, DARK, MAT.MATTE);
  m.box(2.3, 0.28, 0.25, 0, 0.42, -7.92, alu, MAT.METAL, 0.03);
  return m.geometry();
}
