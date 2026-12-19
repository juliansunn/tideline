import { minRect } from './geom';

type Point = { x: number; z: number };
type Level = [radius: number, height: number];
const onion: Level[] = [[1,0], [1.12,0.2], [1.06,0.38], [0.84,0.54], [0.38,0.71], [0.12,0.85], [0,1]];
const pointed: Level[] = [[1,0], [0,1]];

/** A mapped roof on a closed, hole-free footprint. Keep raised parts within
 * their vertical interval, even when tile heights have been rounded. */
export function roofProfile(ring: Point[], shape: unknown, rise: number, bottom: number, top: number, lite: boolean) {
  if (shape !== 'dome' && shape !== 'onion' && shape !== 'cone' && shape !== 'round' && shape !== 'pyramidal') return;
  if (ring.length < 4 || ring.length > 129 || !(top > bottom)) return;
  const r = minRect(ring);
  if (r.b < 0.25) return;
  const span = top - bottom;
  const height = rise > 0 ? Math.min(span, rise) : Math.min(span * 0.55, r.b * (shape === 'round' ? 0.6 : 1));
  const eave = top - height;
  const roof: number[] = [], gable: number[] = [];
  const segments = lite ? 4 : 10;

  if (shape === 'round') {
    // Barrel vault, ridge parallel to the long edges. Avoid overhanging
    // irregular footprints with a rectangular envelope.
    const point = (s: number, t: number, y: number) =>
      [r.cx + r.ux*s - r.uz*t, y, r.cz + r.uz*s + r.ux*t];
    for (const p of ring) {
      const x = p.x-r.cx, z = p.z-r.cz;
      if (Math.abs(x*r.ux + z*r.uz) < 0.93*r.a && Math.abs(z*r.ux - x*r.uz) < 0.93*r.b) return;
    }
    const arc = (side: number, i: number) => {
      const angle = Math.PI * i / segments;
      return point(side*r.a, r.b*Math.cos(angle), eave + height*Math.sin(angle));
    };
    for (let i = 0; i < segments; i++) {
      const a = arc(-1,i), b = arc(1,i), c = arc(1,i+1), d = arc(-1,i+1);
      roof.push(...a,...b,...c, ...a,...c,...d);
      gable.push(...point(-r.a,0,eave),...a,...d, ...point(r.a,0,eave),...c,...b);
    }
    return { roof, gable, eave };
  }

  // A radial mesh needs a centre visible from every edge.
  let winding = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i-1], b = ring[i];
    const cross = (a.x-r.cx)*(b.z-r.cz) - (b.x-r.cx)*(a.z-r.cz);
    if (Math.abs(cross) < 1e-6 || cross*winding < 0) return;
    winding = Math.sign(cross);
  }
  const profile: Level[] = shape === 'onion' ? onion : shape !== 'dome' ? pointed :
    Array.from({ length: segments/2 + 1 }, (_, i): Level => {
      const angle = i * Math.PI / segments;
      return [Math.cos(angle), Math.sin(angle)];
    });
  const vertex = (p: Point, [scale, h]: Level) =>
    [r.cx + (p.x-r.cx)*scale, eave + height*h, r.cz + (p.z-r.cz)*scale];
  for (let j = 1; j < profile.length; j++) {
    for (let i = 1; i < ring.length; i++) {
      const a = vertex(ring[i-1], profile[j-1]), b = vertex(ring[i], profile[j-1]);
      const c = vertex(ring[i], profile[j]);
      roof.push(...a,...b,...c);
      if (j < profile.length-1) roof.push(...a,...c,...vertex(ring[i-1], profile[j]));
    }
  }
  return { roof, gable, eave };
}
