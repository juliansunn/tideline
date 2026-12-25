import { expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';

/** An engine over land whose heights run from 0 to `relief` m around the view. */
function over(relief: number) {
  const land = { relief };
  const scene = {
    exag: 2, flying: false, camera: { target: [0, 0, 0] }, shared: { uRelief: { value: 0 } },
    groundAt: (x: number) => (x > 0 ? land.relief : 0),
  };
  const engine = Object.assign(Object.create(Engine.prototype), {
    scene, nav: { busy: () => false }, autoExag: true, exagAt: 0, exagGoal: 2, exagLit: 2, relief: 0,
    requestLight() {}, emit() {},
  });
  let now = 1000;
  const run = (seconds: number) => { for (let i = 0; i < seconds * 60; i++) engine.autoRelief(now += 1000 / 60, 1 / 60); };
  return { scene, land, engine, run };
}

it('exploring: the scale follows the land', () => {
  const { scene, run } = over(1200);
  run(20);
  expect(scene.exag).toBe(1);
});

it('flying from a gentle coast into mountains keeps the scale, and landing lets it follow again', () => {
  const { scene, land, run } = over(100);
  run(5);
  scene.flying = true;
  land.relief = 1200;
  run(30);
  expect(scene.exag).toBe(2);
  scene.flying = false;
  run(20);
  expect(scene.exag).toBe(1);
});

it('taking off while the scale is still easing finishes that ease, so mountains never stay stretched', () => {
  const { scene, run } = over(1200);
  run(1);
  expect(scene.exag).toBeGreaterThan(1.2);
  scene.flying = true;
  run(20);
  expect(scene.exag).toBe(1);
});

it('a scale set by hand is left alone in the air', () => {
  const { scene, engine, run } = over(1200);
  engine.setExag(3);
  scene.flying = true;
  run(10);
  expect(scene.exag).toBe(3);
});
