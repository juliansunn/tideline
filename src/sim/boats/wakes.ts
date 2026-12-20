import * as THREE from 'three';
import type { BoatInstance } from './models';

export type Vessel = BoatInstance & { speed: number };
export const MAX_WAKES = 8;

/** A small uniform list, no extra texture unit. Pack bow position and forward
 * direction together; the second vector holds length, speed, reach and beam. */
export class Wakes {
  readonly uniforms = {
    uWakeCount: { value: 0 },
    uWakeBow: { value: Array.from({ length: MAX_WAKES }, () => new THREE.Vector4()) },
    uWakeSize: { value: Array.from({ length: MAX_WAKES }, () => new THREE.Vector4()) },
  };
  private near: Vessel[] = [];
  private tracks = new WeakMap<object, Map<number, { x: number; z: number; t: number; speed: number }>>();

  /** Timetabled traffic can publish speed directly or just stable seeds and
   * positions. Ignore scrubs and window shifts, which aren't vessel motion. */
  track(boats: readonly BoatInstance[], time: number, out: Vessel[], fleet: object = this) {
    const previous = this.tracks.get(fleet);
    const next = new Map<number, { x: number; z: number; t: number; speed: number }>();
    for (const b of boats) {
      const last = previous?.get(b.seed);
      let speed = b.speed ?? 0;
      if (b.speed === undefined && last) {
        const dt = time - last.t;
        if (dt === 0) speed = last.speed;
        else if (dt > 0 && dt < 30) speed = Math.hypot(b.x - last.x, b.z - last.z) / dt;
      }
      if (speed > 35) speed = 0;
      next.set(b.seed, { x: b.x, z: b.z, t: time, speed });
      if (speed > 0.5) out.push({ ...b, speed });
    }
    this.tracks.set(fleet, next);
  }

  update(boats: Vessel[], eye: THREE.Vector3, detail: number) {
    const { uWakeCount, uWakeBow, uWakeSize } = this.uniforms;
    const near = this.near;
    near.length = 0;
    const distance = (b: Vessel) => (b.x - eye.x) ** 2 + (b.z - eye.z) ** 2;
    for (const b of boats) {
      if (b.speed > 0.5 && distance(b) < (2500 * detail + 6 * b.length) ** 2) near.push(b);
    }
    if (near.length > 1) near.sort((a, b) => distance(a) - distance(b));
    uWakeCount.value = Math.min(near.length, Math.round(MAX_WAKES * detail));
    for (let i = 0; i < uWakeCount.value; i++) {
      const b = near[i], L = b.length, dx = Math.sin(b.heading), dz = -Math.cos(b.heading);
      const speed = Math.min(b.speed, 25);
      uWakeBow.value[i].set(b.x + dx * L * 0.5, b.z + dz * L * 0.5, dx, dz);
      uWakeSize.value[i].set(L, speed, L + speed * Math.min(60, 16 + 0.25 * L), L * (L > 90 ? 0.07 : 0.16));
    }
  }
}

export const WAKE_GLSL = /* glsl */ `
uniform int uWakeCount;
uniform vec4 uWakeBow[${MAX_WAKES}];
uniform vec4 uWakeSize[${MAX_WAKES}];
float vesselFoam(vec2 xz, float foot) {
  float foam = 0.0;
  for (int i = 0; i < uWakeCount; i++) {
    vec4 b = uWakeBow[i], size = uWakeSize[i];
    vec2 d = xz - b.xy;
    float aft = -dot(d, b.zw), side = abs(dot(d, vec2(-b.w, b.z)));
    float L = size.x, beam = size.w;
    if (aft < -beam || aft > size.z || side > beam * 2.0 + 0.36 * aft) continue;
    float speed = size.y, stern = aft - L;
    float age = max(0.0, stern) / (size.z - L);
    float fade = (1.0 - age) * (1.0 - 0.5 * age) * smoothstep(0.5, 1.8, speed);
    float width = max(0.35, beam * 0.32) + foot * 0.6;
    // Bow sheet curls out to the shoulders, propeller wash widens behind the transom.
    float bow = abs(side - beam * smoothstep(-0.04, 0.24, aft / L));
    float sheet = (1.0 - smoothstep(0.0, width * 1.6, bow)) *
      smoothstep(-0.08, 0.03, aft / L) * (1.0 - smoothstep(0.22, 0.85, aft / L));
    float wash = smoothstep(-0.15, 0.03, stern / L) *
      (1.0 - smoothstep(0.0, width + beam * 0.65 + max(0.0, stern) * 0.075, side));
    // Kelvin half-angle asin(1/3), with secondary crests inside the envelope.
    float eddy = vnoise((xz + uOceanOffset) * 0.18 - uTime * 0.07) - 0.5;
    float edge = 0.353553 * aft - side + eddy * width;
    float band = width + max(0.0, aft) * 0.045;
    float k = min(2.5, 29.43 / max(1.0, speed * speed));
    float train = 0.5 + 0.5 * cos(edge * k) * (1.0 - smoothstep(1.0, 3.0, foot * k));
    float arms = smoothstep(0.0, 0.35, aft / L) * (1.0 - smoothstep(0.0, band, abs(edge)))
      * mix(0.28, 0.73, train) * smoothstep(1.0, 5.0, speed);
    float froth = mix(vnoise((xz + uOceanOffset) * 0.58 + uTime * 0.18), 0.5, smoothstep(0.7, 3.0, foot));
    foam = max(foam, fade * max(max(sheet, arms), wash * 0.82) * (0.32 + froth + 0.28 * eddy));
  }
  return min(foam, 1.0);
}
`;
