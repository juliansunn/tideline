// Mouse, wheel and touch controls for the first view (firstView.ts), on its
// own flat plane until the full viewer takes over (sim/nav.ts). Fires a 'tap' CustomEvent
// on the canvas for clicks that did not drag. Returns a cleanup function.
//
// Moving grabs the ground: the point under the pointer stays under it (a
// plane at the view's height, so it holds at any tilt). The wheel and pinch
// zoom toward the pointer, a drag let go of glides to a stop, and a double
// click zooms in on the spot.

import type { OrbitCamera } from '../sim/scene';

type PreviewView = {
  canvas: HTMLCanvasElement; camera: OrbitCamera; explore: boolean; flying: boolean; extent: [number, number]; maxDistance: number;
  /** Where a screen point's ray meets the level plane at height y, or null above the horizon. */
  rayToPlane(x: number, y: number, h: number): [number, number] | null;
};

export function attachOrbit(scene: PreviewView, onChange?: () => void): () => void {
  const canvas = scene.canvas;
  const abort = new AbortController();
  const opts = { signal: abort.signal };
  const pointers = new Map<number, { x: number; y: number }>();
  let last: { x: number; y: number; button: number; moved: number } | null = null;
  let pinch: { d: number; a: number; cx: number; cy: number } | null = null;
  const cam = scene.camera;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clampPitch = () => (cam.pitch = Math.min(1.45, Math.max(0.08, cam.pitch)));
  const minDist = () => (scene.flying ? 12 : 120), maxDist = () => (scene.flying ? 600 : scene.maxDistance);
  const keepIn = () => {
    if (scene.explore) return;
    cam.target[0] = Math.min(scene.extent[0], Math.max(0, cam.target[0]));
    cam.target[2] = Math.min(scene.extent[1], Math.max(0, cam.target[2]));
  };

  /** The ground point under a screen point (on the plane through the target), if it is near enough to grab. */
  const under = (x: number, y: number): [number, number] | null => {
    const p = scene.rayToPlane(x, y, cam.target[1]);
    if (!p) return null;
    return Math.hypot(p[0] - cam.target[0], p[1] - cam.target[2]) < cam.distance * 6 ? p : null;
  };

  /** Old-style screen-space move: near the horizon, where a ray reaches too far to grab. */
  function slide(dx: number, dy: number) {
    const k = cam.distance / canvas.clientHeight;
    const right = [Math.cos(cam.yaw), -Math.sin(cam.yaw)];
    const fwd = [-Math.sin(cam.yaw), -Math.cos(cam.yaw)];
    cam.target[0] -= (right[0] * dx - fwd[0] * dy) * k;
    cam.target[2] -= (right[1] * dx - fwd[1] * dy) * k;
  }

  // Glide after a let-go drag: the target's velocity (m/s), easing to a stop.
  let vel: [number, number] = [0, 0];
  let track: { t: number; x: number; z: number }[] = [];
  let glide = 0;
  const stopGlide = () => { cancelAnimationFrame(glide); glide = 0; };
  const startGlide = () => {
    const a = track[0], b = track[track.length - 1];
    track = [];
    if (still || !a || b.t - a.t < 16) return;
    vel = [((b.x - a.x) / (b.t - a.t)) * 1000, ((b.z - a.z) / (b.t - a.t)) * 1000];
    if (Math.hypot(...vel) < cam.distance * 0.15) return;
    let prev = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;
      cam.target[0] += vel[0] * dt;
      cam.target[2] += vel[1] * dt;
      keepIn();
      const k = Math.exp(-dt / 0.32);
      vel = [vel[0] * k, vel[1] * k];
      onChange?.();
      glide = Math.hypot(...vel) > cam.distance * 0.02 ? requestAnimationFrame(step) : 0;
    };
    glide = requestAnimationFrame(step);
  };
  const note = () => {
    const t = performance.now();
    track.push({ t, x: cam.target[0], z: cam.target[2] });
    while (track.length > 2 && t - track[0].t > 90) track.shift();
  };

  /** Zoom by factor f (under 1: in) toward a screen point. */
  function zoomAt(f: number, x: number, y: number) {
    const p = scene.flying ? null : under(x, y);
    const d0 = cam.distance;
    cam.distance = Math.min(maxDist(), Math.max(minDist(), d0 * f));
    const k = 1 - cam.distance / d0;
    if (p) {
      cam.target[0] += (p[0] - cam.target[0]) * k;
      cam.target[2] += (p[1] - cam.target[2]) * k;
      keepIn();
    }
    onChange?.();
  }

  // Drag moves (a grabbing hand); right-drag, Ctrl/Cmd- or Shift-drag turns and tilts.
  // Touch: one finger moves; two fingers pinch to zoom, twist to turn and
  // slide up or down together to tilt.
  canvas.style.cursor = 'grab';
  const rotating = (e: PointerEvent | MouseEvent, button: number) => button === 2 || e.ctrlKey || e.metaKey || e.shiftKey;
  let grab: [number, number] | null = null;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
  canvas.addEventListener('pointerdown', (e) => {
    stopGlide();
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = { x: e.clientX, y: e.clientY, button: e.button, moved: 0 };
    grab = rotating(e, e.button) ? null : under(e.clientX, e.clientY);
    track = [];
    canvas.style.cursor = rotating(e, e.button) ? 'move' : 'grabbing';
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), a: Math.atan2(b.y - a.y, b.x - a.x), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      grab = null;
    }
  }, opts);
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinch && last) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      zoomAt(pinch.d / Math.max(d, 1), cx, cy);
      let da = ang - pinch.a;
      if (da > Math.PI) da -= 2 * Math.PI;
      if (da < -Math.PI) da += 2 * Math.PI;
      cam.yaw += da;
      cam.pitch += (cy - pinch.cy) * 0.004;
      clampPitch();
      pinch = { d, a: ang, cx, cy };
      last.moved += 10;
      onChange?.();
      return;
    }
    if (!last) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    last.moved += Math.abs(dx) + Math.abs(dy);
    if (pointers.size > 1) return; // second finger lifted mid-gesture: wait for a fresh drag
    if (rotating(e, last.button)) {
      cam.yaw -= dx * 0.005;
      cam.pitch += dy * 0.004;
      clampPitch();
    } else {
      const p = grab && under(e.clientX, e.clientY);
      if (grab && p) {
        cam.target[0] += grab[0] - p[0];
        cam.target[2] += grab[1] - p[1];
      } else slide(dx, dy);
      keepIn();
      note();
    }
    last.x = e.clientX;
    last.y = e.clientY;
    onChange?.();
  }, opts);
  const end = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 1) {
      // One finger left after a pinch: continue as a move from where it is.
      const [p] = [...pointers.values()];
      if (last) { last.x = p.x; last.y = p.y; }
      grab = last ? under(last.x, last.y) : null;
    }
    if (pointers.size === 0) {
      canvas.style.cursor = 'grab';
      const info = last;
      last = null;
      grab = null;
      if (info && info.moved < 6) canvas.dispatchEvent(new CustomEvent('tap', { detail: { x: e.clientX, y: e.clientY } }));
      else if (info && !rotating(e, info.button) && e.type === 'pointerup' && performance.now() - (track[track.length - 1]?.t ?? 0) < 60) startGlide();
      track = [];
    }
  };
  canvas.addEventListener('pointerup', end, opts);
  canvas.addEventListener('pointercancel', end, opts);
  // Double click: half the distance, toward the spot (eased over a quarter second).
  canvas.addEventListener('dblclick', (e) => {
    if (scene.flying) return;
    stopGlide();
    const steps = still ? 1 : 12;
    let i = 0;
    const tick = () => {
      zoomAt(Math.pow(0.5, 1 / steps), e.clientX, e.clientY);
      if (++i < steps) glide = requestAnimationFrame(tick);
    };
    tick();
  }, opts);
  // Wheel: zoom toward the pointer. A trackpad pinch arrives as a ctrl-wheel with small steps.
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    stopGlide();
    const k = e.ctrlKey ? 0.01 : e.deltaMode === 1 ? 0.04 : 0.0012;
    zoomAt(Math.exp(e.deltaY * k), e.clientX, e.clientY);
  }, { passive: false, signal: abort.signal });
  return () => { stopGlide(); abort.abort(); };
}
