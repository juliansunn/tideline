// A small aircraft for explore mode: an original low-poly prop plane with an
// arcade flight model (thrust, drag, lift that fades below stall speed,
// coordinated banked turns, gentle auto-level) and a chase or cockpit camera.
// Its position is kept in lon/lat so it stays put when the detailed window
// re-centres under it. Heights are in drawn units (terrain × exaggeration).

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';

const G = 9.81;
const THRUST = 12; // m/s² at full throttle
const DRAG = 0.001; // per metre: full throttle tops out near 110 m/s level at power 1
/** Engine power levels: top speed grows with the square root (≈215, 300, 425, 600, 850 kt). */
export const POWERS = [1, 2, 4, 8, 16];
const STALL = 35; // m/s
const GEAR = 1.6; // m from the centre to the wheels

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in vec3 color;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uProp;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
void main() {
  vec3 p = position;
  vec3 n = normal;
  // The propeller (tagged by its colour's blue channel) spins about the nose axis.
  if (color.b > 0.95 && color.r < 0.2) {
    float c = cos(uProp), s = sin(uProp);
    p.xy = mat2(c, s, -s, c) * p.xy;
    n.xy = mat2(c, s, -s, c) * n.xy;
  }
  vec4 w = modelMatrix * vec4(p, 1.0);
  vPos = w.xyz;
  vN = mat3(modelMatrix) * n;
  vCol = color.b > 0.95 && color.r < 0.2 ? vec3(0.12) : color;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  float lambert = max(dot(n, uSun), 0.0);
  vec3 V = normalize(uEye - vPos);
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 40.0) * 0.5;
  vec3 light = uAmbient * (0.7 + 0.4 * (0.5 + 0.5 * n.y)) * 0.85 + uSunColor * lambert;
  vec3 col = vCol * light + uSunColor * spec;
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos)), 1.0);
}`;

/** The plane: nose toward -z, up +y, right +x, about 8 m long. */
function planeGeometry() {
  const white = new THREE.Color(0.92, 0.93, 0.95), red = new THREE.Color(0.78, 0.12, 0.1), dark = new THREE.Color(0.1, 0.13, 0.17);
  const prop = new THREE.Color(0.1, 0.1, 1.0); // tag: spins
  const parts: Array<[THREE.BufferGeometry, THREE.Color]> = [
    [new THREE.CylinderGeometry(0.55, 0.32, 6.2, 12).rotateX(Math.PI / 2).translate(0, 0, 0.4), white], // fuselage
    [new THREE.ConeGeometry(0.55, 1.4, 12).rotateX(-Math.PI / 2).translate(0, 0, -3.4), red], // nose
    [new THREE.SphereGeometry(0.5, 12, 8).scale(0.9, 0.7, 1.6).translate(0, 0.45, -1.0), dark], // canopy
    [new THREE.BoxGeometry(10.5, 0.14, 1.5).translate(0, 0.1, -0.6), white], // wing
    [new THREE.BoxGeometry(0.9, 0.16, 1.5).translate(4.8, 0.1, -0.6), red], // wing tips
    [new THREE.BoxGeometry(0.9, 0.16, 1.5).translate(-4.8, 0.1, -0.6), red],
    [new THREE.BoxGeometry(3.6, 0.1, 0.9).translate(0, 0.15, 3.3), white], // tailplane
    [new THREE.BoxGeometry(0.1, 1.5, 1.1).translate(0, 0.85, 3.35), red], // fin
    [new THREE.BoxGeometry(0.08, 0.9, 0.08).translate(0.9, -0.9, -1.2), dark], // gear legs
    [new THREE.BoxGeometry(0.08, 0.9, 0.08).translate(-0.9, -0.9, -1.2), dark],
    [new THREE.CylinderGeometry(0.28, 0.28, 0.18, 10).rotateZ(Math.PI / 2).translate(0.9, -1.35, -1.2), dark],
    [new THREE.CylinderGeometry(0.28, 0.28, 0.18, 10).rotateZ(Math.PI / 2).translate(-0.9, -1.35, -1.2), dark],
    [new THREE.BoxGeometry(2.6, 0.18, 0.06).translate(0, 0, -4.15), prop], // propeller
  ];
  const pos: number[] = [], nrm: number[] = [], col: number[] = [];
  for (const [g0, c] of parts) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.computeVertexNormals();
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
    for (let k = 0; k < g.attributes.position.count; k++) col.push(c.r, c.g, c.b);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}

export type FlightState = {
  knots: number; power: number; altFt: number; aglFt: number; throttle: number; climbFpm: number;
  stalled: boolean; onGround: boolean; crashed: boolean; view: 'chase' | 'cockpit'; lat: number; lon: number;
};

const KEYS = new Set(['BracketLeft', 'BracketRight', 'Equal', 'Minus', ...Array.from({ length: 10 }, (_, i) => `Digit${i}`), 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'Space', 'KeyC']);

export class Aircraft {
  private mesh: THREE.Mesh;
  private mat: THREE.RawShaderMaterial;
  private lon = 0;
  private lat = 0;
  private y = 0;
  private q = new THREE.Quaternion();
  private speed = 70;
  private vy = 0; // extra vertical speed (sink when slow)
  throttle = 0.6;
  /** Index into POWERS. */
  power = 0;
  private keys = new Set<string>();
  /** Touch or on-screen input, -1..1 (pitch: + nose up; roll: + right). */
  stick = { pitch: 0, roll: 0, yaw: 0 };
  private onGround = false;
  private crashed = 0; // seconds left showing the crash
  private camYaw = 0;
  private camPitch = 0.2;
  private prop = 0;
  private climb = 0;
  view: 'chase' | 'cockpit' = 'chase';
  private abort = new AbortController();
  private prevDistance = 0;

  constructor(private scene: Scene) {
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide,
      uniforms: { ...scene.shared, uProp: { value: 0 } },
    });
    this.mesh = new THREE.Mesh(planeGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    scene.layers.add(this.mesh);
    scene.warm(this.mesh);
  }

  get active() {
    return this.scene.flying;
  }

  /** Take off from where the camera looks: airborne, heading the way it faces. */
  start() {
    const s = this.scene, far = s.farField;
    if (!far || s.flying) return;
    const cam = s.camera;
    [this.lon, this.lat] = far.lonLat(cam.target[0], cam.target[2]);
    const g = Math.max(s.groundAt(cam.target[0], cam.target[2]) ?? 0, s.level) * s.exag;
    this.y = g + 450;
    this.q.setFromEuler(new THREE.Euler(0, cam.yaw, 0, 'YXZ'));
    this.speed = 70;
    this.vy = 0;
    this.throttle = 0.6;
    this.onGround = false;
    this.crashed = 0;
    this.camYaw = cam.yaw;
    this.camPitch = 0.2;
    this.prevDistance = cam.distance;
    cam.distance = 38;
    // Swoop from the explore view into the chase view instead of cutting to it.
    s.rig.cancelMove();
    s.rig.easeFromHere(1600);
    s.flying = true;
    this.mesh.visible = true;
    const opts = { signal: this.abort.signal };
    window.addEventListener('keydown', this.down, opts);
    window.addEventListener('keyup', this.up, opts);
    window.addEventListener('blur', () => this.keys.clear(), opts);
  }

  /** Back to the orbit camera, looking down at where the plane was. */
  stop() {
    const s = this.scene;
    if (!s.flying) return;
    s.flying = false;
    this.mesh.visible = false;
    this.keys.clear();
    this.abort.abort();
    this.abort = new AbortController();
    const cam = s.camera;
    cam.distance = Math.max(2500, Math.min(this.prevDistance || 4000, 8000));
    cam.pitch = 0.6;
    // Pull back out to the explore view from where the chase camera was.
    s.rig.easeFromHere(1400);
  }

  private down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest?.('input, select, textarea')) return;
    if (!KEYS.has(e.code)) return;
    e.preventDefault();
    if (e.code === 'KeyC' && !e.repeat) this.view = this.view === 'chase' ? 'cockpit' : 'chase';
    if (!e.repeat && (e.code === 'BracketRight' || e.code === 'Equal')) this.setPower(this.power + 1);
    if (!e.repeat && (e.code === 'BracketLeft' || e.code === 'Minus')) this.setPower(this.power - 1);
    // 1-9, 0: throttle 10-90 %, 100 %.
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) this.throttle = digit[1] === '0' ? 1 : Number(digit[1]) / 10;
    this.keys.add(e.code);
  };
  private up = (e: KeyboardEvent) => this.keys.delete(e.code);

  setPower(i: number) {
    this.power = Math.max(0, Math.min(POWERS.length - 1, i));
  }

  private axis(neg: string[], pos: string[]) {
    return (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0);
  }

  /** One step of flight; then the camera follows. */
  update(dt: number) {
    const s = this.scene, far = s.farField;
    if (!s.flying || !far || dt <= 0) return;
    const k = this.keys;
    // Throttle: Shift / R up, Ctrl / F down.
    this.throttle = Math.min(1, Math.max(0, this.throttle + this.axis(['ControlLeft', 'KeyF'], ['ShiftLeft', 'ShiftRight', 'KeyR']) * dt * 0.8));
    // More power: a higher top speed (∝ √power) reached over a few seconds,
    // not a catapult: thrust grows gently, drag falls with power.
    const p = POWERS[this.power] * (k.has('Space') ? 1.8 : 1);
    const thrust = THRUST * p ** 0.4, drag = (THRUST * p ** 0.4) / (p * (THRUST / DRAG));
    // Stick: W/↑ nose down, S/↓ nose up (like a yoke); A/D or ←/→ roll; Q/E rudder.
    const pitchIn = Math.max(-1, Math.min(1, this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) + this.stick.pitch));
    const rollIn = Math.max(-1, Math.min(1, this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) + this.stick.roll));
    const yawIn = Math.max(-1, Math.min(1, this.axis(['KeyQ'], ['KeyE']) + this.stick.yaw));

    if (this.crashed > 0) {
      this.crashed -= dt;
      if (this.crashed <= 0) this.respawn();
      this.follow(dt);
      return;
    }

    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.q);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.q);
    const authority = Math.min(1, Math.max(0.15, this.speed / 55));
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.q);
    const bank = Math.atan2(-right.y, up.y); // + right wing down; ±π inverted
    // Auto-level when the stick is centred; bank is held under ~70° so the
    // nose controls keep meaning up and down.
    const level = rollIn === 0 ? -bank * 1.2 : 0;
    const rollCmd = Math.abs(bank) > 1.22 && Math.sign(rollIn) === Math.sign(bank) ? 0 : rollIn;
    const stalled = this.speed < STALL && !this.onGround;
    const rot = new THREE.Quaternion();
    const body = (ax: THREE.Vector3, a: number) => this.q.multiply(rot.setFromAxisAngle(ax, a));
    body(new THREE.Vector3(1, 0, 0), (pitchIn * 0.6 * authority - (stalled ? 0.5 : 0)) * dt);
    body(new THREE.Vector3(0, 0, 1), -(rollCmd * 1.3 * authority + level) * dt);
    body(new THREE.Vector3(0, 1, 0), -yawIn * 0.45 * authority * dt);
    // Banked turn: lift tilted with the wings swings the heading round.
    if (!this.onGround) {
      const turn = (G * Math.tan(Math.max(-1.3, Math.min(1.3, bank)))) / Math.max(this.speed, 20);
      this.q.premultiply(rot.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -turn * dt));
    }
    this.q.normalize();
    fwd.set(0, 0, -1).applyQuaternion(this.q);

    // Speed along the nose: thrust, drag, gravity on climbs and dives.
    const roll = this.onGround ? 0.02 * G : 0;
    this.speed += (this.throttle * thrust - drag * this.speed * this.speed - G * fwd.y - roll) * dt;
    this.speed = Math.max(0, this.speed);
    // Below stall the wings stop holding the plane up.
    const lift = Math.min(1, (this.speed / STALL) ** 2);
    const sinkWant = this.onGround ? 0 : -G * (1 - lift) * 2.5;
    this.vy += (sinkWant - this.vy) * Math.min(1, dt * 1.5);

    const [x, z] = far.toLocal(this.lon, this.lat);
    const nx = x + fwd.x * this.speed * dt, nz = z + fwd.z * this.speed * dt;
    const prevY = this.y;
    this.y += (fwd.y * this.speed + this.vy) * dt;
    const raw = s.groundAt(nx, nz);
    const water = (raw ?? 0) <= s.level;
    const ground = Math.max(raw ?? 0, s.level) * s.exag;
    if (this.y < ground + GEAR) {
      const vSink = (prevY - this.y) / dt;
      const nose = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      // A touchdown: slow, gentle, wings level, on land. Anything else is a crash.
      if (!water && vSink < 6 && this.speed < 70 && Math.abs(bank) < 0.25 && nose > -0.12) {
        this.y = ground + GEAR;
        this.vy = 0;
        this.onGround = true;
        // Wheels on the ground: let the nose settle level-ish.
        if (nose < 0) body(new THREE.Vector3(1, 0, 0), -nose);
      } else {
        this.crash();
        return;
      }
    } else if (this.onGround && this.y > ground + GEAR + 0.5) this.onGround = false;
    if (this.onGround && this.speed > STALL * 1.1 && pitchIn > 0) this.onGround = false;
    this.climb = (this.y - prevY) / dt;
    [this.lon, this.lat] = far.lonLat(nx, nz);
    this.prop = (this.prop + dt * (8 + this.throttle * 50)) % (Math.PI * 2);
    this.follow(dt);
  }

  private crash() {
    this.crashed = 2.5;
    this.speed = 0;
    this.vy = 0;
  }

  private respawn() {
    const s = this.scene, far = s.farField!;
    const [x, z] = far.toLocal(this.lon, this.lat);
    this.y = Math.max(s.groundAt(x, z) ?? 0, s.level) * s.exag + 450;
    const e = new THREE.Euler().setFromQuaternion(this.q, 'YXZ');
    this.q.setFromEuler(new THREE.Euler(0, e.y, 0, 'YXZ'));
    this.speed = 70;
    this.throttle = 0.6;
    this.onGround = false;
  }

  /** Place the model and the camera. */
  private follow(dt: number) {
    const s = this.scene, far = s.farField!;
    const [x, z] = far.toLocal(this.lon, this.lat);
    const pos = new THREE.Vector3(x, this.y, z);
    const m = this.mesh.matrix.compose(pos, this.q, new THREE.Vector3(1, 1, 1));
    this.mesh.matrixWorld.copy(m);
    this.mesh.visible = this.view === 'chase' && this.crashed <= 0;
    this.mat.uniforms.uProp.value = this.prop;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.q);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.q);
    const cam = s.camera;
    const h = Math.hypot(fwd.x, fwd.z);
    const wantYaw = h > 0.05 ? Math.atan2(-fwd.x, -fwd.z) : this.camYaw;
    let dy = wantYaw - this.camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const nose = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
    if (this.view === 'cockpit') {
      // Eye at the pilot's seat looking along the nose: target ahead, eye behind it.
      this.camYaw = wantYaw;
      this.camPitch = -nose;
      const ahead = 60;
      const eye = pos.clone().addScaledVector(up, 0.9).addScaledVector(fwd, -0.6);
      cam.target[0] = eye.x + fwd.x * ahead;
      cam.target[1] = eye.y + fwd.y * ahead;
      cam.target[2] = eye.z + fwd.z * ahead;
      cam.distance = ahead;
    } else {
      const k = 1 - Math.exp(-dt / 0.25);
      this.camYaw += dy * k;
      this.camPitch += (Math.max(0.03, Math.min(1.2, 0.2 - nose * 0.7)) - this.camPitch) * k;
      cam.target[0] = pos.x + up.x * 2;
      cam.target[1] = pos.y + up.y * 2;
      cam.target[2] = pos.z + up.z * 2;
      if (cam.distance > 600 || cam.distance < 12) cam.distance = 38;
    }
    cam.yaw = this.camYaw;
    cam.pitch = this.camPitch;
  }

  state(): FlightState {
    const s = this.scene, far = s.farField;
    let agl = 0;
    if (far) {
      const [x, z] = far.toLocal(this.lon, this.lat);
      agl = this.y - Math.max(s.groundAt(x, z) ?? 0, s.level) * s.exag;
    }
    return {
      knots: this.speed * 1.944, power: this.power, altFt: (this.y / s.exag) * 3.281, aglFt: Math.max(0, agl - GEAR) / s.exag * 3.281,
      throttle: this.throttle, climbFpm: (this.climb / s.exag) * 196.85,
      stalled: this.speed < STALL && !this.onGround, onGround: this.onGround, crashed: this.crashed > 0, view: this.view,
      lat: this.lat, lon: this.lon,
    };
  }

  dispose() {
    this.stop();
    this.scene.layers.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

