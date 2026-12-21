import { afterEach, expect, test, vi } from 'vitest';
import { Engine } from '../src/sim/engine';
import { Governor } from '../src/sim/governor';
import { stats } from '../src/sim/stats';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Drive the real frame gate without a WebGL context. A single missing
// photo keeps stats unsettled even when every terrain tile is on screen.
test('Auto reacts to expensive steady pans while background detail is pending', () => {
  vi.stubGlobal('document', { hidden: false });
  vi.spyOn(stats, 'settled').mockReturnValue(false);
  const governor = new Governor(10, 0);
  const scene = { firstViewReady: true, tilesComplete: false,
    renderer: { info: { memory: { geometries: 1, textures: 1 } } } };
  const engine = Object.assign(Object.create(Engine.prototype), {
    scene, governor, qualityMode: 'auto', qualityLevel: 0, frames: 0, settledAt: 0,
    applyQuality(level: number) { this.qualityLevel = level; }, emit() {},
  });
  let now = 0;
  const advance = (n: number) => {
    for (let i = 0; i < n; i++) engine.govern(now += 34);
  };
  advance(400);
  expect(governor.level).toBe(0);
  scene.tilesComplete = true;
  engine.jobRan = true;
  advance(90);
  expect(governor.level).toBe(0);
  engine.jobRan = false;
  advance(90);
  expect(governor.level).toBeGreaterThan(0);
  expect(engine.settledAt).toBe(0);
});
