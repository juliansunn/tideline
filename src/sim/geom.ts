// Small plane-geometry helpers shared by the building builder and the ground painter.

/** Smallest rectangle around points (x, z): centre, unit axis u (the long side), half-lengths a ≥ b. */
export type Rect = { cx: number; cz: number; ux: number; uz: number; a: number; b: number };
export function minRect(pts: Array<{ x: number; z: number }>): Rect {
  let best: Rect | null = null, bestA = Infinity;
  for (let k = 0; k < pts.length - 1; k++) {
    let ux = pts[k + 1].x - pts[k].x, uz = pts[k + 1].z - pts[k].z;
    const l = Math.hypot(ux, uz);
    if (l < 1e-6) continue;
    ux /= l; uz /= l;
    let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
    for (const p of pts) {
      const s = p.x * ux + p.z * uz, t = -p.x * uz + p.z * ux;
      s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t);
    }
    const area = (s1 - s0) * (t1 - t0);
    if (area < bestA) {
      bestA = area;
      const sm = (s0 + s1) / 2, tm = (t0 + t1) / 2;
      const r = { cx: sm * ux - tm * uz, cz: sm * uz + tm * ux, ux, uz, a: (s1 - s0) / 2, b: (t1 - t0) / 2 };
      // Long side first.
      best = r.a >= r.b ? r : { cx: r.cx, cz: r.cz, ux: -uz, uz: ux, a: r.b, b: r.a };
    }
  }
  return best ?? { cx: pts[0]?.x ?? 0, cz: pts[0]?.z ?? 0, ux: 1, uz: 0, a: 0, b: 0 };
}

/** Average normals only across shallow turns in a closed run of wall quads.
 * Each face keeps its own vertices so windows can wrap independently. */
export function smoothWallNormals(n: Float32Array, start: number, end: number) {
  for (let v = start; v < end; v += 4) {
    const previous = v === start ? end - 4 : v - 4;
    const a = (previous + 1) * 3, b = v * 3;
    // The end of the previous wall and start of this one are still unmodified.
    const dot = n[a]*n[b] + n[a+2]*n[b+2];
    if (dot < 0.86 || dot > 0.99999) continue;
    const x = n[a] + n[b], z = n[a+2] + n[b+2];
    const length = Math.hypot(x,z);
    for (const i of [a, a+3, b, b+9]) {
      n[i] = x / length;
      n[i+2] = z / length;
    }
  }
}
