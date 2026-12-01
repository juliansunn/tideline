// Mouse, wheel and touch controls for Scene.camera. Fires a 'tap' CustomEvent
// on the canvas for clicks that did not drag. Returns a cleanup function.

import type { Scene } from './scene';

export function attachOrbit(scene: Scene, onChange?: () => void): () => void {
  const canvas = scene.canvas;
  const abort = new AbortController();
  const opts = { signal: abort.signal };
  const pointers = new Map<number, { x: number; y: number }>();
  let last: { x: number; y: number; button: number; moved: number } | null = null;
  let pinch: { d: number; a: number; cx: number; cy: number } | null = null;
  const cam = scene.camera;
  const clampPitch = () => (cam.pitch = Math.min(1.45, Math.max(0.08, cam.pitch)));
  const clampDist = () => (cam.distance = Math.min(scene.maxDistance, Math.max(120, cam.distance)));

  function pan(dx: number, dy: number) {
    const k = cam.distance / canvas.clientHeight;
    const right = [Math.cos(cam.yaw), -Math.sin(cam.yaw)];
    const fwd = [-Math.sin(cam.yaw), -Math.cos(cam.yaw)];
    cam.target[0] -= (right[0] * dx - fwd[0] * dy) * k;
    cam.target[2] -= (right[1] * dx - fwd[1] * dy) * k;
    if (!scene.explore) {
      cam.target[0] = Math.min(scene.extent[0], Math.max(0, cam.target[0]));
      cam.target[2] = Math.min(scene.extent[1], Math.max(0, cam.target[2]));
    }
    const g = scene.elevationAtWorld(cam.target[0], cam.target[2]);
    cam.target[1] = Math.max(g ?? 0, scene.level) * scene.exag;
  }

  // Drag moves (a grabbing hand); right-drag or Ctrl/Cmd-drag rotates.
  // Touch: one finger moves; two fingers pinch to zoom, twist to rotate and
  // slide up or down together to tilt.
  canvas.style.cursor = 'grab';
  const rotating = (e: PointerEvent, button: number) => button === 2 || e.ctrlKey || e.metaKey;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = { x: e.clientX, y: e.clientY, button: e.button, moved: 0 };
    canvas.style.cursor = rotating(e, e.button) ? 'move' : 'grabbing';
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), a: Math.atan2(b.y - a.y, b.x - a.x), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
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
      cam.distance *= pinch.d / Math.max(d, 1);
      clampDist();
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
    } else pan(dx, dy);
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
    }
    if (pointers.size === 0) {
      canvas.style.cursor = 'grab';
      const info = last;
      last = null;
      if (info && info.moved < 6) canvas.dispatchEvent(new CustomEvent('tap', { detail: { x: e.clientX, y: e.clientY } }));
    }
  };
  canvas.addEventListener('pointerup', end, opts);
  canvas.addEventListener('pointercancel', end, opts);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    cam.distance *= Math.exp(e.deltaY * 0.0012);
    clampDist();
    onChange?.();
  }, { passive: false, signal: abort.signal });
  return () => abort.abort();
}
