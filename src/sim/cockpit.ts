// What the rider sees from the Skylark's seat: windscreen posts, nose, wing,
// and a dash kept simple enough to read at a glance. The yoke turns and slides
// with the stick and has its keys printed on it, lit while they're held.
//
// Everything is built here from plain shapes, about the eye at the origin
// (-z ahead, metres, a bit larger than life so nothing meets the near plane).
// The faces of the gauges are one canvas, drawn while the cockpit shows.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { COMMON } from './shaders';
import { clamp, ease, type Stick } from './flightModel';

export type CockpitReading = {
  knots: number; altFt: number; aglFt: number; climbFpm: number;
  bank: number; pitch: number; turn: number;
  /** the speed asked for, 0..1 */
  throttle: number;
  stick: Stick;
  /** 0..1: how much it shakes (boost, rolling over the ground) */
  shake: number;
};

// modelViewMatrix, not world positions: kilometres from the origin those are only good to millimetres, and this is at arm's length.
const VS = /* glsl */ `
precision highp float;
in vec3 position;
in vec3 normal;
in vec3 color;
in vec2 uv;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 modelMatrix;
out vec3 vN;
out vec3 vCol;
out vec2 vUv;
void main() {
  vN = mat3(modelMatrix) * normal;
  vCol = color;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const LIT = /* glsl */ `
vec3 cabinLight(vec3 n) {
  // Daylight comes in all round: sun off the seats and the land below, not just sky.
  float day = dot(uAmbient + uSunColor * 0.35, vec3(0.333));
  return vec3(day) * (0.75 + 0.35 * n.y) + uSunColor * max(dot(n, uSun), 0.0) * 0.45;
}`;
const FS = /* glsl */ `${COMMON}
in vec3 vN;
in vec3 vCol;
in vec2 vUv;
out highp vec4 fragColor;
${LIT}
void main() {
  vec3 n = normalize(vN);
  fragColor = vec4(vCol * (cabinLight(gl_FrontFacing ? n : -n) + 0.04 * uNight), 1.0);
}`;
// Gauge faces glow a little of their own accord, so they read in shade and at night.
const FACE_FS = /* glsl */ `${COMMON}
in vec3 vN;
in vec3 vCol;
in vec2 vUv;
uniform sampler2D uFace;
out highp vec4 fragColor;
${LIT}
void main() {
  vec4 t = texture(uFace, vUv);
  vec3 up = vec3(0.0, 1.0, 0.0);
  fragColor = vec4(pow(t.rgb, vec3(2.2)) * max(cabinLight(up) * 0.9, vec3(0.35)), t.a);
}`;

const TRIM = 0x4a5057, PANEL = 0x7b858e, METAL = 0xaab0b6, WHITE = 0xe9ecee, RED = 0xd6262f, CLOTH = 0x9aa0a5;

/** Give a shape a colour and a place, ready to merge. */
function part(g: THREE.BufferGeometry, hex: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  if (g.index) g = g.toNonIndexed();
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
  const c = new THREE.Color(hex), n = g.attributes.position.count, col = new Float32Array(n * 3); // (THREE.Color holds linear values)
  for (let i = 0; i < n; i++) c.toArray(col, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
/** A round bar between two points. */
function bar(a: [number, number, number], b: [number, number, number], r: number, hex: number) {
  const A = new THREE.Vector3(...a), d = new THREE.Vector3(...b).sub(A), g = new THREE.CylinderGeometry(r, r, d.length(), 10);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  return part(g, hex, A.x + d.x / 2, A.y + d.y / 2, A.z + d.z / 2);
}
/** The dash's outline: flat below, a low arch on top. */
function arch(half: number, side: number, top: number, depth: number) {
  const s = new THREE.Shape();
  s.moveTo(-half, -1);
  s.lineTo(half, -1);
  s.lineTo(half, side);
  s.quadraticCurveTo(0, 2 * top - side, -half, side);
  return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 24 });
}

/** Canvas tile (px). Top row: speed, level, height, throttle. Below: the yoke's keys. */
const T = 320, COLS = 4, ROWS = 2;
/** Point a shape's 0..1 uv at a part of the canvas (in tiles). */
function tile(g: THREE.BufferGeometry, col: number, row: number, w = 1, h = 1) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (col + uv.getX(i) * w) / COLS, 1 - (row + (1 - uv.getY(i)) * h) / ROWS);
  return g;
}

/** Where the gauges sit on the dash. */
const Y = -0.415, Z = -1.3, R = 0.104, DIALS = [-0.72, -0.47, 0.47], LEVER = 0.74;
const YOKE = [0, -0.36, -1.12] as const;

export class Cockpit {
  readonly group = new THREE.Group();
  private yoke = new THREE.Group();
  private lever: THREE.Mesh;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private mats: THREE.Material[] = [];
  private meshes: THREE.Mesh[] = [];
  private shown = 0;
  private t = 0;
  private skip = false;
  private sway = new THREE.Vector3();
  private off = new THREE.Vector3();
  private still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(shared: Record<string, THREE.IUniform>) {
    const canvas = document.createElement('canvas');
    canvas.width = T * COLS;
    canvas.height = T * ROWS;
    this.ctx = canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(canvas);
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    const make = (fragmentShader: string, more: Partial<THREE.ShaderMaterialParameters> = {}, uniforms = {}) => {
      const m = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader, side: THREE.DoubleSide, uniforms: { ...shared, ...uniforms }, ...more });
      this.mats.push(m);
      return m;
    };
    const solid = make(FS);
    const face = make(FACE_FS, { transparent: true, depthWrite: false }, { uFace: { value: this.tex } });
    const mesh = (parts: THREE.BufferGeometry[], m: THREE.Material, to: THREE.Group, order = 0) => {
      const o = new THREE.Mesh(mergeGeometries(parts), m);
      for (const p of parts) p.dispose();
      o.frustumCulled = false;
      o.renderOrder = order;
      to.add(o);
      this.meshes.push(o);
      return o;
    };

    const shell = [
      part(arch(1.25, -0.35, -0.285, 0.04), PANEL, 0, 0, Z - 0.05),
      part(arch(1.3, -0.335, -0.27, 0.2), TRIM, 0, 0, Z - 0.28), // the hood over it
      part(arch(1.3, -0.335, -0.27, 0.03), TRIM, 0, 0.002, Z - 0.065),
      part(new THREE.SphereGeometry(1, 32, 16).scale(0.72, 0.36, 1.2), WHITE, 0, -0.78, -2.9), // nose
      part(new THREE.SphereGeometry(1, 20, 12).scale(0.1, 0.1, 0.2), RED, 0, -0.68, -4.15),
      bar([0, YOKE[1], Z], [0, YOKE[1], Z - 0.2], 0.02, METAL),
      // wing overhead, and what's in the doors
      part(box(11, 0.14, 1.5), WHITE, 0, 0.86, -0.35),
      part(box(1.9, 0.06, 1.9), CLOTH, 0, 0.7, -0.05),
      part(box(1.9, 1.7, 0.06), CLOTH, 0, -0.15, 1),
      part(box(1.8, 0.05, 2.4), TRIM, 0, -1.1, -0.2),
    ];
    for (const s of [-1, 1]) {
      shell.push(
        bar([s * 0.86, -0.42, -1.32], [s * 0.68, 0.7, -1.12], 0.026, TRIM), // windscreen post
        part(box(0.06, 0.7, 2.4), CLOTH, s * 0.95, -0.77, -0.2),
        bar([s * 0.93, -0.45, 0.05], [s * 0.9, 0.7, 0.05], 0.035, TRIM),
        bar([s * 1, -0.95, -0.45], [s * 3.4, 0.8, -0.35], 0.035, WHITE), // wing strut
        part(box(0.5, 0.16, 1.52), RED, s * 5.4, 0.86, -0.35),
      );
    }
    shell.push(bar([-0.7, 0.6, -1.14], [0.7, 0.6, -1.14], 0.03, TRIM));
    for (const x of DIALS) shell.push(part(new THREE.TorusGeometry(R + 0.006, 0.009, 8, 40), TRIM, x, Y, Z + 0.004));
    mesh(shell, solid, this.group);

    const plain = (g: THREE.BufferGeometry, x: number, y: number, z: number) => part(g, 0xffffff, x, y, z);
    mesh([
      ...DIALS.map((x, i) => plain(tile(new THREE.CircleGeometry(R, 40), i, 0), x, Y, Z + 0.006)),
      plain(tile(new THREE.PlaneGeometry(2 * R, 2 * R), 3, 0), LEVER, Y, Z + 0.006),
    ], face, this.group, 5);

    // Yoke: a horn with a grip each side, its keys on the grips and hub.
    const horn = new THREE.CatmullRomCurve3([[-0.2, 0.085], [-0.215, 0.01], [-0.17, -0.045], [-0.09, -0.05], [0, -0.04], [0.09, -0.05], [0.17, -0.045], [0.215, 0.01], [0.2, 0.085]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
    mesh([
      part(new THREE.TubeGeometry(horn, 48, 0.02, 10), TRIM),
      part(box(0.1, 0.13, 0.05), TRIM, 0, -0.012, 0),
      bar([0, 0, -0.02], [0, 0, -0.3], 0.018, METAL),
    ], solid, this.yoke);
    const key = (i: number, x: number, y: number) => plain(tile(new THREE.PlaneGeometry(0.07, 0.07), i / 2, 1, 0.5, 0.5), x, y, 0.03);
    mesh([key(0, -0.21, 0.035), key(1, 0.21, 0.035), key(2, 0, 0.028), key(3, 0, -0.048)], face, this.yoke, 6);
    this.group.add(this.yoke);

    this.lever = mesh([part(box(0.085, 0.026, 0.04), RED), part(box(0.012, 0.012, 0.04), METAL, 0, 0, -0.03)], solid, this.group);

    this.group.name = 'cockpit';
    this.group.visible = false;
  }

  hide() {
    this.group.visible = false;
    this.shown = 0;
  }

  /** Place it about the eye and show what it reads. It rises into view when it first shows. */
  update(dt: number, eye: THREE.Vector3, q: THREE.Quaternion, r: CockpitReading, aspect: number) {
    this.group.visible = true;
    this.shown = this.still ? 1 : Math.min(1, this.shown + dt / 0.45);
    this.t += dt;
    // The rider's head gives a little in a turn and over bumps; the horizon doesn't.
    if (!this.still) {
      this.sway.x += (clamp(r.turn, -1, 1) * 0.018 - this.sway.x) * ease(dt, 0.25);
      this.sway.y += (clamp(r.stick.pitch, -1, 1) * 0.012 - this.sway.y) * ease(dt, 0.25);
    }
    const buzz = this.still ? 0 : r.shake * 0.0025;
    this.off.copy(this.sway);
    // Fit the outer gauges inside the 45° vertical field of view on narrow
    // landscape screens. Shift the cabin along the sightline to the gauges
    // so the horizon, camera and apparent dash height stay put.
    const extra = clamp((LEVER + R + 0.035) / (Math.tan(Math.PI / 8) * aspect) + Z, 0, 0.5);
    this.off.z -= extra;
    this.off.y -= extra * Y / Z;
    this.off.x += Math.sin(this.t * 61) * buzz;
    this.off.y += Math.sin(this.t * 47) * buzz - 0.5 * (1 - this.shown) ** 3;
    this.group.position.copy(eye).add(this.off.applyQuaternion(q));
    this.group.quaternion.copy(q);
    const s = r.stick;
    this.yoke.position.set(YOKE[0], YOKE[1] + Math.max(0, s.pitch) * 0.04, YOKE[2] + s.pitch * 0.09);
    this.yoke.rotation.z = -clamp(s.roll, -1, 1) * 0.9;
    this.lever.position.set(LEVER + 0.055, Y - R * 0.62 + clamp(r.throttle, 0, 1) * R * 1.24, Z + 0.03);
    if ((this.skip = !this.skip)) this.draw(r); // every other frame is plenty
  }

  private draw(r: CockpitReading) {
    const c = this.ctx, H = T / 2;
    c.clearRect(0, 0, T * COLS, T * ROWS);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const text = (s: string, x: number, y: number, px: number, col = '#f4f6f7', weight = 700) => { c.fillStyle = col; c.font = `${weight} ${px}px system-ui, sans-serif`; c.fillText(s, x, y); };
    const at = (col: number, round: boolean, f: () => void) => {
      c.save();
      c.translate(col * T + H, H);
      c.fillStyle = '#0c1013';
      c.beginPath();
      if (round) c.arc(0, 0, H, 0, 7); else c.rect(-H, -H, T, T);
      c.fill();
      c.clip();
      f();
      c.restore();
    };
    // Speed: needle on an arc, the number under it.
    at(0, true, () => {
      const A = (f: number) => Math.PI * (0.8 + 1.4 * clamp(f, 0, 1)), f = r.knots / 180;
      c.lineCap = 'round';
      c.lineWidth = 16;
      c.strokeStyle = '#2d363d';
      c.beginPath(); c.arc(0, 0, H - 26, A(0), A(1)); c.stroke();
      c.strokeStyle = '#45c8c0';
      c.beginPath(); c.arc(0, 0, H - 26, A(0), A(Math.max(0.001, f))); c.stroke();
      text('SPEED', 0, -52, 30, '#9fb0ba');
      text(String(Math.round(r.knots)), 0, 12, 92);
      text('knots', 0, 78, 30, '#9fb0ba');
    });
    // Level: the horizon, and you.
    at(1, true, () => {
      c.save();
      c.rotate(-r.bank);
      const y = clamp(r.pitch, -0.7, 0.7) * 170;
      c.fillStyle = '#3f9be0'; c.fillRect(-T, y - 2 * T, 2 * T, 2 * T);
      c.fillStyle = '#8a5a2e'; c.fillRect(-T, y, 2 * T, 2 * T);
      c.fillStyle = '#fff'; c.fillRect(-T, y - 3, 2 * T, 6);
      c.restore();
      c.strokeStyle = '#ffd23a';
      c.lineWidth = 12;
      c.lineCap = 'round';
      c.beginPath(); c.moveTo(-96, 0); c.lineTo(-40, 0); c.lineTo(-22, 20); c.moveTo(96, 0); c.lineTo(40, 0); c.lineTo(22, 20); c.stroke();
      text('LEVEL', 0, 112, 28);
    });
    // Height, and which way it's going.
    at(2, true, () => {
      text('HEIGHT', 0, -98, 30, '#9fb0ba');
      const alt = Math.round(r.altFt / 10) * 10;
      text(alt.toLocaleString('en-US'), 0, -34, alt >= 10000 ? 70 : 82);
      text('feet', 0, 22, 30, '#9fb0ba');
      const v = r.climbFpm, agl = Math.round(r.aglFt / 10) * 10;
      if (Math.abs(v) > 100) text(v > 0 ? '▲ climbing' : '▼ sinking', 0, 64, 30, v > 0 ? '#6fe08c' : '#ffb03a');
      else text('steady', 0, 64, 30, '#9fb0ba');
      text(`${agl.toLocaleString('en-US')} to ground`, 0, 106, 24, agl < 300 ? '#ff6b5e' : '#9fb0ba');
    });
    // The speed lever's slot, and its keys.
    const keys = (x: number, y: number, s: number, k: string, word: string, on: boolean) => {
      c.fillStyle = on ? '#45c8c0' : '#e9ecee';
      c.beginPath(); c.roundRect(x - s / 2, y - s / 2, s, s, s * 0.18); c.fill();
      text(k, x, y - (word ? s * 0.13 : 0), s * (word ? 0.56 : 0.68), '#101518', 800);
      if (word) text(word, x, y + s * 0.31, s * 0.25, '#101518', 800);
    };
    at(3, false, () => {
      c.fillStyle = '#2d363d'; c.fillRect(H * 0.48 - 7, -H * 0.72, 14, H * 1.44);
      keys(-H * 0.45, -70, 84, 'R', '', false);
      text('faster', -H * 0.45, -12, 28, '#9fb0ba');
      keys(-H * 0.45, 52, 84, 'F', '', false);
      text('slower', -H * 0.45, 110, 28, '#9fb0ba');
    });
    const s = r.stick, w = T / 2;
    keys(w * 0.5, T + w / 2, w - 12, 'A', 'LEFT', s.roll < -0.3);
    keys(w * 1.5, T + w / 2, w - 12, 'D', 'RIGHT', s.roll > 0.3);
    keys(w * 2.5, T + w / 2, w - 12, 'W', 'DOWN', s.pitch < -0.3);
    keys(w * 3.5, T + w / 2, w - 12, 'S', 'UP', s.pitch > 0.3);
    this.tex.needsUpdate = true;
  }

  dispose() {
    for (const m of this.meshes) m.geometry.dispose();
    for (const m of this.mats) m.dispose();
    this.tex.dispose();
  }
}
