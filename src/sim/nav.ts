// Moving around the map: mouse, wheel, touch and keys for Scene.camera.
//
// One idea: input moves the eye, at the height it is. The ground is looked at
// once, when you grab or scroll, to learn how far away the spot under the
// pointer is; after that a gesture is only a sum of relative moves. So hills
// passing below, tiles loading, and the local frame moving when the detailed
// window re-centres (Engine.shiftWorld) can't pull the view along.
//
//  - drag:   the spot you grabbed stays under the pointer, height unchanged;
//  - scroll: straight toward (or away from) the spot under the pointer;
//  - turn and tilt: around the ground in the middle of the view.
//
// The ground has one say: the eye is pushed up out of it (clear()).
// scene.camera is stored as target + distance, which streaming and detail
// read; refocus() keeps the target on the ground in the middle of the view
// by sliding it along the line of sight, so the picture never moves.
//
// Fires 'tap' on the canvas for clicks that did not drag, 'pan' as a drag starts.

import type { OrbitCamera, Scene } from './scene';

type V3 = [number, number, number];

export const MIN_PITCH = 0.08, MAX_PITCH = 1.45;
/** Closest the eye gets to the spot it zooms to, and to the ground below it (m). */
const MIN_DIST = 60, CLEARANCE = 40;
/** Below this slope (tan of the angle under the horizon) a pixel is worth no
 *  more ground than it is here: toward the horizon it would run to kilometres. */
const FLAT = 0.2;
const EARTH_2R = 12_742_000;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);

/** The direction (unit) of a point on screen, nx and ny from -1 to 1 (up is +). */
export function rayDir(yaw: number, pitch: number, nx: number, ny: number, tanHalfFov: number, aspect: number): V3 {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  const r = nx * tanHalfFov * aspect, u = ny * tanHalfFov;
  const x = -cp * sy + cy * r - sp * sy * u, y = -sp + cp * u, z = -cp * cy - sy * r - sp * cy * u;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/** How far out (x, z) a direction meets level ground h below the eye. Toward
 *  the horizon and above it carries on at a steady rate per angle instead of
 *  running to infinity: no pixel ever moves the view by a leap. */
export function reach(d: V3, h: number): [number, number] {
  const flat = Math.hypot(d[0], d[2]);
  if (-d[1] >= FLAT * flat) return [(d[0] / -d[1]) * h, (d[2] / -d[1]) * h];
  const s = -d[1] / flat, r = (h / FLAT) * (2 - s / FLAT);
  return [(d[0] / flat) * r, (d[2] / flat) * r];
}

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract', 'ShiftLeft', 'ShiftRight']);

type Pinch = { d: number; a: number; cx: number; cy: number };

export class MapNav {
  private off = new AbortController();
  private pointers = new Map<number, { x: number; y: number }>();
  /** The drag under way: what it does, where it is, and (moving) the height of the eye over the grabbed spot. */
  private drag: { turn: boolean; x: number; y: number; moved: number; h: number } | null = null;
  private pinch: (Pinch & { from: Pinch; mode: 'tilt' | 'move' | null; to: V3 }) | null = null;
  /** Recent drag moves, for the glide on letting go. */
  private trail: { t: number; x: number; z: number }[] = [];
  private glide: [number, number] = [0, 0];
  /** Scrolling: log zoom still to do, and the way from the eye to the spot it's toward. */
  private zoom: { left: number; to: V3; x: number; y: number; at: number } | null = null;
  private keys = new Set<string>();
  private kv = { f: 0, r: 0, turn: 0, tilt: 0, zoom: 0 };
  /** The view was put here by a place (first view, fly-to, landing), not by
   *  hand: its target rests on the ground as tiles come in, until you move. */
  placing = true;
  private placed = false;
  private exag = 0;
  private focusAt = 0;
  private focusD = 0;
  private readonly still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private scene: Scene) {
    const c = scene.canvas;
    if (!c?.addEventListener) return; // (tests drive it directly)
    const o = { signal: this.off.signal };
    c.style.cursor = 'grab';
    c.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    c.addEventListener('pointerdown', this.onDown, o);
    c.addEventListener('pointermove', this.onMove, o);
    c.addEventListener('pointerup', this.onUp, o);
    c.addEventListener('pointercancel', this.onUp, o);
    c.addEventListener('dblclick', (e) => { if (!scene.flying) this.scroll(Math.log(0.5), ...this.at(e)); }, o);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      // A trackpad pinch arrives as a ctrl-wheel with small steps.
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      this.scroll(clamp(px * (e.ctrlKey ? 0.01 : 0.002), -0.25, 0.25), ...this.at(e));
    }, { passive: false, signal: this.off.signal });
    window.addEventListener('keydown', this.onKey, o);
    window.addEventListener('keyup', (e) => this.keys.delete(e.code), o);
    window.addEventListener('blur', () => this.keys.clear(), o);
  }

  dispose() {
    this.off.abort();
  }

  private movedAt = -Infinity;
  /** The view is being moved, or was a moment ago: nothing else should change under it. */
  busy(nowMs: number) {
    if (this.drag || this.zoom?.left || this.glide[0] || this.glide[1] || Object.values(this.kv).some(Boolean)) this.movedAt = nowMs;
    return nowMs - this.movedAt < 1500;
  }

  // --- the view -----------------------------------------------------------

  private eye(): V3 {
    const c = this.scene.camera, cp = Math.cos(c.pitch);
    return [c.target[0] + c.distance * cp * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] + c.distance * cp * Math.cos(c.yaw)];
  }

  private shift(dx: number, dy: number, dz: number) {
    const t = this.scene.camera.target;
    t[0] += dx; t[1] += dy; t[2] += dz;
    const s = this.scene;
    if (!s.explore) { t[0] = clamp(t[0], 0, s.extent[0]); t[2] = clamp(t[2], 0, s.extent[1]); }
  }

  /** Ground or sea as drawn. The streaming viewer starts on continent-wide
   *  tiles that can be hundreds of metres too high on a coast, and the eye,
   *  once pushed up, stays up: inside its window, the simulation's heights. */
  private ground(x: number, z: number) {
    const s = this.scene;
    const dem = s.streaming && s.quadTerrain ? s.elevationAtWorld(x, z) : null;
    return Math.max(dem ?? s.groundAt(x, z) ?? 0, s.level) * s.exag;
  }

  /** A pointer event's place on the canvas, -1..1. */
  private at(e: { clientX: number; clientY: number }): [number, number] {
    return this.ndc(e.clientX, e.clientY);
  }
  private ndc(x: number, y: number): [number, number] {
    const r = this.scene.canvas.getBoundingClientRect();
    return [((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2];
  }

  private dir(nx: number, ny: number): V3 {
    const s = this.scene, c = s.camera;
    return rayDir(c.yaw, c.pitch, nx, ny, Math.tan((s.viewCamera.fov * Math.PI) / 360), s.cssW / Math.max(1, s.cssH));
  }

  /** Distance along a direction to the ground, or null within max. */
  private cast(d: V3, max: number, step = 1.025): number | null {
    const [ex, ey, ez] = this.eye();
    const over = (t: number) => ey + d[1] * t - this.ground(ex + d[0] * t, ez + d[2] * t) + (t * t * (d[0] * d[0] + d[2] * d[2])) / EARTH_2R;
    let a = 0;
    for (let t = clamp(this.scene.camera.distance * 0.01, 5, 500); ; t *= step) {
      t = Math.min(t, max);
      if (over(t) <= 0) {
        let b = t;
        for (let i = 0; i < 20; i++) { const m = (a + b) / 2; if (over(m) > 0) a = m; else b = m; }
        return b;
      }
      if (t >= max) return null;
      a = t;
    }
  }

  /** The way from the eye to the spot under a point on screen: the ground
   *  there, or toward the horizon and sky, level ground a sane way out. */
  private spot(nx: number, ny: number): V3 {
    const c = this.scene.camera, d = this.dir(nx, ny);
    const t = this.cast(d, c.distance * 3);
    if (t !== null) return [d[0] * t, d[1] * t, d[2] * t];
    const h = Math.max(MIN_DIST, c.distance * Math.sin(c.pitch));
    const [x, z] = reach(d, h);
    return [x, -h, z];
  }

  /** Eye height to drag with, so the spot under the pointer keeps up with it. */
  private grab(nx: number, ny: number) {
    const to = this.spot(nx, ny), one = reach(this.dir(nx, ny), 1);
    return Math.max(10, Math.hypot(to[0], to[2]) / Math.max(1e-3, Math.hypot(...one)) || -to[1]);
  }

  /** Slide the target along the line of sight to the ground in the middle of
   *  the view. The eye, and so the picture, stays exactly as it is. */
  private refocus(d: number) {
    const c = this.scene.camera, e = this.eye(), cp = Math.cos(c.pitch);
    c.distance = clamp(d, MIN_DIST, this.scene.maxDistance);
    c.target[0] = e[0] - c.distance * cp * Math.sin(c.yaw);
    c.target[1] = e[1] - c.distance * Math.sin(c.pitch);
    c.target[2] = e[2] - c.distance * cp * Math.cos(c.yaw);
  }
  private centre(step?: number) {
    const c = this.scene.camera;
    return this.cast(this.dir(0, 0), Math.min(this.scene.maxDistance, Math.max(c.distance * 20, 20000)), step);
  }

  /** The lowest the eye may be here. */
  private floor(x: number, z: number) {
    const m = 80;
    return Math.max(this.ground(x, z), this.ground(x + m, z), this.ground(x - m, z), this.ground(x, z + m), this.ground(x, z - m)) + CLEARANCE;
  }

  // --- moves --------------------------------------------------------------

  /** Your hand is on it: stop anything scripted where it's drawn. */
  private take() {
    this.scene.rig.takeOver();
    this.placing = false;
    this.glide = [0, 0];
  }

  /** Drag by one step on screen; returns how far the eye went. */
  pan(from: [number, number], to: [number, number], h: number): [number, number] {
    const a = reach(this.dir(...from), h), b = reach(this.dir(...to), h);
    const dx = a[0] - b[0], dz = a[1] - b[1];
    this.shift(dx, 0, dz);
    return [dx, dz];
  }

  /** Go toward (f < 1) or away from a spot, given the way to it; false if the ground or a limit is in the way. */
  private approach(to: V3, f: number): boolean {
    const s = this.scene, e = this.eye(), c = s.camera, k = 1 - f;
    if (f < 1) {
      if (Math.hypot(...to) * f < MIN_DIST) return false;
      const y = e[1] + to[1] * k;
      if (y < e[1] && y < this.floor(e[0] + to[0] * k, e[2] + to[2] * k)) return false;
    } else if (Math.max(c.distance, Math.hypot(...to)) * f > s.maxDistance) return false;
    // The middle of the view comes nearer by the same share; refocus() trues it up.
    this.shift(to[0] * k, to[1] * k, to[2] * k);
    this.refocus(c.distance * f);
    to[0] *= f; to[1] *= f; to[2] *= f;
    return true;
  }

  /** Scroll by a log zoom (negative: in) toward a point on screen. */
  scroll(amount: number, nx: number, ny: number) {
    const s = this.scene;
    if (s.flying) { s.camera.distance = clamp(s.camera.distance * Math.exp(amount), s.grounded ? 5 : 12, s.grounded ? 80 : 600); return; }
    if (s.followY !== null) { s.camera.distance = clamp(s.camera.distance * Math.exp(amount), MIN_DIST, s.maxDistance); return; }
    this.take();
    const now = performance.now(), z = this.zoom;
    if (!z || now - z.at > 250 || Math.hypot(nx - z.x, ny - z.y) > 0.015) this.zoom = { left: z?.left ?? 0, to: this.spot(nx, ny), x: nx, y: ny, at: now };
    const q = this.zoom!;
    q.at = now;
    if (q.left * amount < 0) q.left = 0; // turned round: no leftovers the other way
    // A flick sends far more than anyone means: never more than this in hand.
    q.left = clamp(q.left + amount, -0.8, 0.8);
  }

  /** Turn and tilt around the middle of the view. */
  turn(dYaw: number, dPitch: number) {
    const c = this.scene.camera, was = c.pitch;
    c.yaw += dYaw;
    c.pitch = clamp(c.pitch + dPitch, MIN_PITCH, MAX_PITCH);
    if (c.pitch < was && this.scene.followY === null) {
      const e = this.eye();
      if (e[1] < this.floor(e[0], e[2])) c.pitch = was;
    }
  }

  // --- input --------------------------------------------------------------

  private isTurn(e: PointerEvent) {
    return e.button === 2 || e.ctrlKey || e.metaKey || e.shiftKey;
  }

  private begin(x: number, y: number, turn: boolean, moved: number) {
    this.zoom = null;
    this.trail = [];
    if (turn && this.scene.followY === null) { const d = this.centre(); if (d !== null) this.refocus(d); }
    this.drag = { turn, x, y, moved, h: turn ? 0 : this.grab(...this.ndc(x, y)) };
    this.scene.canvas.style.cursor = turn ? 'move' : 'grabbing';
  }

  private fingers(): Pinch {
    const [a, b] = [...this.pointers.values()];
    return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), a: Math.atan2(b.y - a.y, b.x - a.x), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  private onDown = (e: PointerEvent) => {
    this.scene.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.scene.flying) { this.drag = { turn: true, x: e.clientX, y: e.clientY, moved: 0, h: 0 }; return; }
    if (this.scene.followY === null) this.take(); else this.scene.rig.cancelMove();
    if (this.pointers.size === 2) {
      const f = this.fingers();
      this.pinch = { ...f, from: f, mode: null, to: this.spot(...this.ndc(f.cx, f.cy)) };
      this.zoom = null;
    } else if (this.pointers.size === 1) this.begin(e.clientX, e.clientY, this.isTurn(e), 0);
  };

  private onMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId), g = this.drag;
    if (!p || !g) return;
    if (e.pointerType === 'mouse' && !e.buttons) { this.onUp(e); return; } // let go outside the window
    p.x = e.clientX; p.y = e.clientY;
    if (this.scene.flying) { // look around the craft (aircraft.ts)
      const l = this.scene.flyLook, dx = e.clientX - g.x, dy = e.clientY - g.y;
      g.moved += Math.hypot(dx, dy);
      if (g.moved >= 6) { l.held = true; l.yaw -= dx * 0.006; l.pitch = clamp(l.pitch + dy * 0.004, -0.6, 1.1); }
      g.x = e.clientX; g.y = e.clientY;
      return;
    }
    if (this.pointers.size === 2 && this.pinch) { g.moved += 10; this.twoFingers(); return; }
    if (this.pointers.size > 1) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y, was = g.moved;
    g.moved += Math.hypot(dx, dy);
    if (g.turn) this.turn(-dx * 0.005, dy * 0.004);
    else {
      if (was < 6 && g.moved >= 6) this.scene.canvas.dispatchEvent(new CustomEvent('pan'));
      const [mx, mz] = this.pan(this.ndc(g.x, g.y), this.ndc(e.clientX, e.clientY), g.h);
      const t = performance.now();
      this.trail.push({ t, x: mx, z: mz });
      while (t - this.trail[0].t > 100) this.trail.shift();
    }
    g.x = e.clientX; g.y = e.clientY;
  };

  /** Two fingers: both sliding up or down tilts; anything else moves, zooms and twists about the spot between them. */
  private twoFingers() {
    const q = this.pinch!, n = this.fingers(), c = this.scene.camera;
    let da = n.a - q.a;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    if (!q.mode) {
      const spread = Math.abs(n.d - q.from.d), slide = Math.abs(n.cy - q.from.cy), side = Math.abs(n.cx - q.from.cx);
      const twist = Math.abs(Math.atan2(Math.sin(n.a - q.from.a), Math.cos(n.a - q.from.a))) * n.d * 0.5;
      if (Math.max(spread, slide, side, twist) < 10) return;
      q.mode = slide > 2 * Math.max(spread, side, twist) ? 'tilt' : 'move';
      if (q.mode === 'move') this.scene.canvas.dispatchEvent(new CustomEvent('pan'));
      else { const d = this.centre(); if (d !== null) this.refocus(d); }
      Object.assign(q, n);
      return;
    }
    if (q.mode === 'tilt') this.turn(0, (n.cy - q.cy) * 0.004);
    else {
      this.approach(q.to, q.d / n.d);
      // Twist about the spot: the eye swings round it as the view turns.
      const [x, y, z] = q.to, s = Math.sin(da), k = Math.cos(da);
      const tx = x * k + z * s, tz = -x * s + z * k;
      const e = this.eye();
      c.yaw += da;
      const e2 = this.eye();
      this.shift(e[0] + x - tx - e2[0], 0, e[2] + z - tz - e2[2]);
      const [mx, mz] = this.pan(this.ndc(q.cx, q.cy), this.ndc(n.cx, n.cy), Math.max(10, -y));
      q.to = [tx - mx, y, tz - mz];
    }
    Object.assign(q, n);
  }

  private onUp = (e: PointerEvent) => {
    if (!this.pointers.delete(e.pointerId)) return;
    const g = this.drag;
    this.pinch = null;
    if (!this.pointers.size) this.scene.flyLook.held = false;
    if (this.pointers.size === 1 && g && !this.scene.flying) {
      // One finger left after a pinch: carry on as a move from where it is.
      const [p] = [...this.pointers.values()];
      this.begin(p.x, p.y, false, g.moved);
      return;
    }
    if (this.pointers.size || !g) return;
    this.drag = null;
    this.scene.canvas.style.cursor = 'grab';
    if (g.moved < 6) {
      if (e.type === 'pointerup') this.scene.canvas.dispatchEvent(new CustomEvent('tap', { detail: { x: e.clientX, y: e.clientY } }));
    } else if (!g.turn && e.type === 'pointerup' && !this.still) this.release();
  };

  /** Let go of a drag: glide on briefly at the hand's last speed. */
  private release() {
    const now = performance.now(), tr = this.trail.filter((m) => now - m.t < 100);
    this.trail = [];
    if (tr.length < 3 || now - tr[tr.length - 1].t > 50) return; // it had stopped
    const s = Math.max(0.03, (now - tr[0].t) / 1000);
    let vx = 0, vz = 0;
    for (const m of tr) { vx += m.x / s; vz += m.z / s; }
    const k = Math.min(1, (this.scene.camera.distance * 2) / Math.max(1, Math.hypot(vx, vz)));
    this.glide = [vx * k, vz * k];
  }

  private onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest?.('input, select, textarea, [role="slider"]')) return;
    if (this.scene.flying || e.metaKey || e.ctrlKey || e.altKey || !KEYS.has(e.code)) return;
    if (e.code.startsWith('Arrow')) e.preventDefault();
    if (!e.code.startsWith('Shift')) this.take();
    this.keys.add(e.code);
  };

  /** W A S D or arrows move, Q E turn, R F tilt, + - zoom, Shift faster; eased in and out. */
  private stepKeys(dt: number) {
    const on = (...k: string[]) => (k.some((c) => this.keys.has(c)) ? 1 : 0), kv = this.kv;
    const want = {
      f: on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown'), r: on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft'),
      turn: on('KeyE') - on('KeyQ'), tilt: on('KeyR') - on('KeyF'), zoom: on('Minus', 'NumpadSubtract') - on('Equal', 'NumpadAdd'),
    };
    for (const k of Object.keys(kv) as (keyof typeof kv)[]) {
      kv[k] += (want[k] - kv[k]) * ease(dt, 0.12);
      if (Math.abs(kv[k]) < 0.002) kv[k] = 0;
    }
    const c = this.scene.camera, v = c.distance * 0.6 * dt * (on('ShiftLeft', 'ShiftRight') ? 3 : 1);
    if (kv.f || kv.r) this.shift((Math.cos(c.yaw) * kv.r - Math.sin(c.yaw) * kv.f) * v, 0, (-Math.sin(c.yaw) * kv.r - Math.cos(c.yaw) * kv.f) * v);
    if (kv.turn || kv.tilt) this.turn(-kv.turn * 1.4 * dt, kv.tilt * 0.6 * dt);
    if (kv.zoom) this.approach(this.spot(0, 0), Math.exp(kv.zoom * 1.6 * dt));
  }

  // --- every frame ----------------------------------------------------------

  /** Glide, scroll and keys. Call before the rig's scripted moves. */
  update(dt: number) {
    const s = this.scene;
    dt = Math.min(dt, 0.05);
    if (s.flying) { this.keys.clear(); this.zoom = null; this.glide = [0, 0]; return; }
    this.stepKeys(dt);
    const z = this.zoom;
    if (z && z.left) {
      const step = clamp(z.left * ease(dt, 0.07), -3.5 * dt, 3.5 * dt);
      if (this.approach(z.to, Math.exp(step))) {
        z.left = Math.abs(z.left - step) < 1e-3 ? 0 : z.left - step;
        if (this.drag) this.drag.h = Math.max(10, this.drag.h * Math.exp(step));
      } else z.left = 0;
    }
    const g = this.glide;
    if (g[0] || g[1]) {
      this.shift(g[0] * dt, 0, g[1] * dt);
      const k = Math.exp(-dt / 0.25);
      this.glide = Math.hypot(...g) * k > s.camera.distance * 0.02 ? [g[0] * k, g[1] * k] : [0, 0];
    }
  }

  /** Where the ground comes in. Call after the rig's scripted moves. */
  settle(dt: number, nowMs: number) {
    const s = this.scene, c: OrbitCamera = s.camera;
    // Relief drawn taller or flatter: the view keeps its height over it.
    // (Flying, the aircraft has already seen to it: twice would shake the craft against the world.)
    if (this.exag && s.exag !== this.exag && !s.flying) c.target[1] *= s.exag / this.exag;
    this.exag = s.exag;
    if (s.flying) { this.placing = true; return; } // landing puts the view somewhere new
    if (s.followY !== null) { c.target[1] = s.followY; this.placing = false; this.clear(dt); return; }
    if (s.rig.moving) this.placing = true;
    if (this.placing) {
      const [x, , z] = c.target, r = Math.min(c.distance * 0.15, 4000);
      const g = (this.ground(x, z) * 2 + this.ground(x + r, z) + this.ground(x - r, z) + this.ground(x, z + r) + this.ground(x, z - r)) / 6;
      c.target[1] = this.placed ? c.target[1] + (g - c.target[1]) * ease(dt, 0.3) : g;
      this.placed = true;
      this.focusD = 0;
    } else if (!this.drag?.turn) {
      if (nowMs - this.focusAt > 120) { this.focusAt = nowMs; this.focusD = this.centre(1.05) ?? 0; }
      if (this.focusD && Math.abs(Math.log(this.focusD / c.distance)) > 0.01) this.refocus(c.distance * Math.exp(Math.log(this.focusD / c.distance) * ease(dt, 0.25)));
    }
    this.clear(dt);
  }

  /** Push the eye up out of the ground: quickly, but never back down. */
  private clear(dt: number) {
    const e = this.eye(), up = this.floor(e[0], e[2]) - e[1];
    if (up <= 0) return;
    const dy = Math.max(up * ease(dt, 0.12), up - CLEARANCE * 0.8);
    this.scene.camera.target[1] += dy;
    if (this.zoom) this.zoom.to[1] -= dy;
  }
}
