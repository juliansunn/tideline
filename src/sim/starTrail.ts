// Star Trail: a game for little pilots. Glowing stars hang in the air ahead;
// fly through ten of them and there's a party, then ten more. There's no way
// to lose: a star that's missed comes back in front, letting go of the controls
// drifts to the next one, and nothing crashes (Aircraft.easy).
//
// Stars are kept in lon/lat, like the craft, so they stay put when the
// detailed window re-centres under them.

import * as THREE from 'three';
import { COMMON } from './shaders';
import { clamp, ease } from './flightModel';
import type { Aircraft } from './aircraft';
import type { Scene } from './scene';

/** Stars in a round. */
export const ROUND = 10;
/** Stars laid out ahead at a time. */
const AHEAD = 3;
/** Seconds of flying between stars, and how far above the ground they hang (m). */
const GAP_S = 6, LIFT = 110;
/** The most a star hangs below the one before (m): past a mountain the trail comes down in steps the craft can fly. */
const STEP_DOWN = 45;
/** Passing this close (m, seen from above) counts: no need to be exact. */
const REACH = 42;
/** Past a star by this much (m), it has been missed. */
const MISSED = 80;
/** The size of a star (m), and the seconds one takes to fly to you. */
const SIZE = 10, FETCH_S = 0.45;
/** Points along the rainbow, seconds between them, and its half width (m). */
const TAIL = 40, TAIL_S = 0.12, TAIL_W = 1.3;
const SPARKS = 48, SPARK_S = 1.1;

const COLOURS = [0xffc21a, 0xff5fa2, 0x59d0ff, 0x8be04e, 0xb98bff];

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
out vec3 vPos;
out vec3 vN;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vPos = w.xyz;
  vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
uniform vec3 uTint;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN), v = normalize(uEye - vPos);
  float face = abs(dot(n, v));
  // Lit from inside, so it shows by day and night; brighter round the edge.
  vec3 col = uTint * (0.75 + 0.5 * face) + vec3(1.0) * pow(1.0 - face, 3.0) * 0.5;
  fragColor = vec4(col, 1.0);
}`;

const TAIL_VS = /* glsl */ `${COMMON}
in vec3 position;
in vec2 aAt;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
out vec2 vAt;
out vec3 vPos;
void main() {
  vAt = aAt;
  vPos = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const TAIL_FS = /* glsl */ `${COMMON}
in vec2 vAt;
in vec3 vPos;
out highp vec4 fragColor;
void main() {
  vec3 col = clamp(abs(mod(vAt.x * 5.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  float a = (1.0 - vAt.y) * smoothstep(0.0, 0.08, vAt.x) * smoothstep(1.0, 0.92, vAt.x);
  a *= smoothstep(4.0, 14.0, length(uEye - vPos)); // not in your face
  fragColor = vec4(col * 1.1 + 0.06, a * 0.8);
}`;

const SPARK_VS = /* glsl */ `${COMMON}
in vec3 position;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 uFrom;
uniform float uT;
void main() {
  vec3 p = uFrom + position * (3.0 + 22.0 * (1.0 - exp(-uT * 2.5))) - vec3(0.0, 9.0 * uT * uT, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  gl_PointSize = clamp(900.0 / gl_Position.w, 3.0, 26.0) * (1.0 - uT / ${SPARK_S.toFixed(1)});
}`;
const SPARK_FS = /* glsl */ `${COMMON}
uniform vec3 uTint;
out highp vec4 fragColor;
void main() {
  vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.2, sqrt(p.x) + sqrt(p.y)); // a four-pointed twinkle
  fragColor = vec4(uTint * 1.6 + 0.3, a);
}`;

function starGeometry() {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.52 : 1, a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    if (i) shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    else shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.16, bevelSize: 0.12, bevelSegments: 3 }).translate(0, 0, -0.08);
}

/** least: as low as it may hang. */
type Star = { lon: number; lat: number; y: number; wantY: number; least: number; age: number; colour: number };

export class StarTrail {
  /** Stars caught this round (0..ROUND), and rounds finished. */
  got = 0;
  rounds = 0;
  /** A star was caught: which one of the round (1..ROUND). */
  onStar: ((n: number) => void) | null = null;
  private stars: Star[] = [];
  private made = 0;
  /** The last one caught, on its way to the craft. */
  private caught: { x: number; y: number; z: number; t: number; mesh: THREE.Mesh } | null = null;
  private group = new THREE.Group();
  private geo = starGeometry();
  private meshes: THREE.Mesh[] = [];
  private tail: THREE.Mesh;
  private path: { lon: number; lat: number; y: number }[] = [];
  private pathT = 0;
  private sparks: THREE.Points;
  private sparkT = Infinity;
  private turnT = 0;
  private frame = 0;

  constructor(private scene: Scene, private plane: Aircraft, private random: () => number = Math.random) {
    const mat = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>, transparent: boolean) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, transparent, depthWrite: !transparent, side: THREE.DoubleSide, uniforms: { ...scene.shared, ...uniforms } });
    // One more than are ahead: the one being caught.
    for (let i = 0; i <= AHEAD; i++) this.meshes.push(new THREE.Mesh(this.geo, mat(VS, FS, { uTint: { value: new THREE.Color() } }, false)));

    const at = new Float32Array(TAIL * 4), index: number[] = [];
    for (let i = 0; i < TAIL; i++) {
      at.set([0, i / (TAIL - 1), 1, i / (TAIL - 1)], i * 4);
      if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
    }
    const ribbon = new THREE.BufferGeometry();
    ribbon.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TAIL * 6), 3).setUsage(THREE.DynamicDrawUsage));
    ribbon.setAttribute('aAt', new THREE.BufferAttribute(at, 2));
    ribbon.setIndex(index);
    this.tail = new THREE.Mesh(ribbon, mat(TAIL_VS, TAIL_FS, {}, true));
    this.tail.renderOrder = 3;

    const dirs: number[] = [];
    for (let i = 0; i < SPARKS; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(0.4 + 0.6 * Math.random());
      dirs.push(v.x, v.y, v.z);
    }
    const cloud = new THREE.BufferGeometry();
    cloud.setAttribute('position', new THREE.Float32BufferAttribute(dirs, 3));
    this.sparks = new THREE.Points(cloud, mat(SPARK_VS, SPARK_FS, { uTint: { value: new THREE.Color() }, uFrom: { value: new THREE.Vector3() }, uT: { value: 0 } }, true));
    this.sparks.renderOrder = 4;
    this.sparks.visible = false;

    for (const m of [...this.meshes, this.tail, this.sparks]) {
      m.frustumCulled = false;
      this.group.add(m);
    }
    scene.layers.add(this.group);
    scene.warm?.(this.group); // (test scenes have none)
  }

  /** Lay the stars out afresh from in front of the craft. */
  private relay() {
    this.stars = [];
    while (this.stars.length < AHEAD) this.add();
  }

  /** One more star, a gentle bend on from the last. */
  private add() {
    const far = this.scene.farField!, p = this.plane.where(), last = this.stars.at(-1), before = this.stars.at(-2);
    const gap = Math.max(150, p.speed * GAP_S);
    let x = p.x, z = p.z, heading = p.heading;
    if (last) {
      [x, z] = far.toLocal(last.lon, last.lat);
      const [bx, bz] = before ? far.toLocal(before.lon, before.lat) : [p.x, p.z];
      heading = Math.atan2(bx - x, bz - z);
      heading += (this.random() - 0.5) * 1.1;
    } else heading += (this.random() - 0.5) * 0.3; // the first is always easy to see
    x -= Math.sin(heading) * gap;
    z -= Math.cos(heading) * gap;
    const [lon, lat] = far.lonLat(x, z);
    const least = (last?.y ?? p.y) - STEP_DOWN;
    const y = Math.max(least, this.heightAt(x, z));
    this.stars.push({ lon, lat, least, y, wantY: y, age: 0, colour: COLOURS[this.made++ % COLOURS.length] });
  }

  private heightAt(x: number, z: number) {
    let y = this.plane.surface(x, z).h + LIFT;
    // The craft climbs early for a hill beyond, so a star by one hangs as high.
    for (let i = 0; i < 16; i++) {
      const a = (i / 8) * Math.PI * 2, d = i < 8 ? 130 : 260;
      y = Math.max(y, this.plane.surface(x + Math.cos(a) * d, z + Math.sin(a) * d).h + LIFT / 2);
    }
    for (let i = 0; i < 12 && this.plane.solids?.hitAt(x, y - 20, z); i++) y += 30; // above a tower, not in it
    return y;
  }

  /** Which way the next star is when it's out of sight: -1 left, 1 right, 0 in view. */
  hint(): -1 | 0 | 1 {
    const s = this.stars[0];
    if (!s) return 0;
    const p = this.plane.where(), [x, z] = this.scene.farField!.toLocal(s.lon, s.lat);
    const off = Math.atan2(p.x - x, p.z - z) - p.heading, a = Math.atan2(Math.sin(off), Math.cos(off));
    return Math.abs(a) < 0.45 ? 0 : a > 0 ? -1 : 1;
  }

  /** After the craft has moved. */
  update(dt: number) {
    const far = this.scene.farField, easy = this.plane.easy;
    this.group.visible = !!far && !!easy && this.plane.active;
    if (!this.group.visible || !far || !easy || dt <= 0) return;
    const p = this.plane.where();
    if (!this.stars.length) this.relay();

    let [x, z] = far.toLocal(this.stars[0].lon, this.stars[0].lat);
    const away = Math.hypot(x - p.x, z - p.z);
    if (away < REACH) {
      this.catch(this.stars.shift()!, x, z);
      this.add();
    } else {
      const ahead = -(x - p.x) * Math.sin(p.heading) - (z - p.z) * Math.cos(p.heading);
      if ((ahead < 0 && away > MISSED) || away > p.speed * GAP_S * 2.5) this.relay();
    }

    [x, z] = far.toLocal(this.stars[0].lon, this.stars[0].lat);
    easy.aim = { x, y: this.stars[0].y, z };
    this.draw(dt, p);
  }

  private catch(s: Star, x: number, z: number) {
    if (this.got === ROUND) this.got = 0; // the party's over: a new round
    this.got++;
    if (this.got === ROUND) this.rounds++;
    this.caught = { x, y: s.y, z, t: 0, mesh: this.meshes[AHEAD] };
    // The mesh it was drawn with goes to the back; the others move up with their stars.
    this.caught.mesh = this.meshes.shift()!;
    this.meshes.push(this.caught.mesh);
    this.sparkT = 0;
    (this.sparks.material as THREE.RawShaderMaterial).uniforms.uTint.value.set(s.colour);
    this.onStar?.(this.got);
  }

  private draw(dt: number, p: ReturnType<Aircraft['where']>) {
    const far = this.scene.farField!;
    this.turnT += dt;
    this.frame++;
    this.stars.forEach((s, i) => {
      s.age += dt;
      const [x, z] = far.toLocal(s.lon, s.lat), m = this.meshes[i];
      if (i === this.frame % AHEAD) s.wantY = Math.max(s.least, this.heightAt(x, z)); // sharper ground loads in under it; one star a frame
      s.y += (s.wantY - s.y) * ease(dt, 0.6);
      m.visible = true;
      (m.material as THREE.RawShaderMaterial).uniforms.uTint.value.set(s.colour);
      // The next one is the biggest and bobs; far off they're drawn bigger, to be seen.
      const pop = 1 - Math.exp(-s.age * 5), next = i === 0 ? 1 + 0.08 * Math.sin(this.turnT * 5) : 0.65;
      m.scale.setScalar(SIZE * pop * next * clamp(Math.hypot(x - p.x, z - p.z) / 220, 1, 2.2));
      m.position.set(x, s.y + (i ? 0 : 2 * Math.sin(this.turnT * 2)), z);
      m.rotation.set(0, Math.atan2(p.x - x, p.z - z) + 0.5 * Math.sin(this.turnT * 1.6 + i), 0); // rocks, always facing you
      m.updateMatrixWorld();
    });

    const c = this.caught, spare = this.meshes[AHEAD];
    spare.visible = false;
    if (c) {
      c.t += dt;
      const f = c.t / FETCH_S;
      if (f >= 1) this.caught = null;
      else {
        c.mesh.visible = true;
        c.mesh.position.set(c.x + (p.x - c.x) * f, c.y + (p.y - c.y) * f, c.z + (p.z - c.z) * f);
        c.mesh.scale.setScalar(SIZE * (1 - f));
        c.mesh.rotation.y += dt * 12;
        c.mesh.updateMatrixWorld();
      }
    }
    this.sparkT += dt;
    this.sparks.visible = this.sparkT < SPARK_S;
    const u = (this.sparks.material as THREE.RawShaderMaterial).uniforms;
    u.uT.value = this.sparkT;
    u.uFrom.value.set(p.x, p.y + 3, p.z);
    this.rainbow(dt, p);
  }

  /** The rainbow behind the craft: longer with every star. */
  private rainbow(dt: number, p: ReturnType<Aircraft['where']>) {
    const far = this.scene.farField!;
    this.pathT += dt;
    if (this.pathT > TAIL_S || !this.path.length) {
      this.pathT = 0;
      const [lon, lat] = far.lonLat(p.x, p.z);
      this.path.unshift({ lon, lat, y: p.y });
      this.path.length = Math.min(this.path.length, TAIL - 1);
    }
    const pos = this.tail.geometry.attributes.position as THREE.BufferAttribute;
    const long = Math.min(this.path.length, 10 + Math.round((this.got / ROUND) * (TAIL - 11)));
    let ax = p.x, az = p.z, rx = Math.cos(p.heading), rz = -Math.sin(p.heading);
    for (let i = 0; i < TAIL; i++) {
      const q = i ? this.path[Math.min(i, long) - 1] : null;
      const [x, z] = q ? far.toLocal(q.lon, q.lat) : [p.x, p.z], y = (q ? q.y : p.y) - 0.5;
      const dx = ax - x, dz = az - z, d = Math.hypot(dx, dz);
      if (d > 0.5) { rx = -dz / d; rz = dx / d; } // right of the way it flew
      pos.setXYZ(i * 2, x - rx * TAIL_W, y, z - rz * TAIL_W);
      pos.setXYZ(i * 2 + 1, x + rx * TAIL_W, y, z + rz * TAIL_W);
      ax = x;
      az = z;
    }
    pos.needsUpdate = true;
  }

  dispose() {
    this.scene.layers.remove(this.group);
    this.geo.dispose();
    for (const m of [...this.meshes, this.tail, this.sparks]) (m.material as THREE.Material).dispose();
    this.tail.geometry.dispose();
    this.sparks.geometry.dispose();
  }
}
