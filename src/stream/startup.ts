import type { Scene } from '../sim/scene';

/** While the independent, interactive first pass owns the screen, stream
 * visible tiles and link the expensive materials. Don't submit full-screen
 * post and reflected water passes against an empty terrain tree. */
export function streamStartup(scene: Scene, start: (now: number) => void) {
  let frame = 0,
    linked = false,
    cancelled = false;
  const deadline = performance.now() + 1500;
  const tick = (now: number) => {
    if (cancelled) return;
    if (now >= deadline || (linked && scene.quadTerrain?.drawnCount)) {
      start(now);
      return;
    }
    scene.prepareStream();
    frame = requestAnimationFrame(tick);
  };
  scene.prepareStream();
  void scene.precompile().then(() => {
    linked = true;
  });
  frame = requestAnimationFrame(tick);
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  };
}
