import { afterEach, expect, test, vi } from 'vitest';
import { Lightning } from '../src/sim/lightning';

const cells = [{ x: -2500, z: 400, strength: 1 }];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('flash stays local, capped and on cooldown across weather changes', () => {
  const fx = new Lightning();
  vi.spyOn(Math, 'random').mockReturnValue(0.12);
  fx.update(0, cells, 1400, 1);
  fx.update(65, cells, 1400, 1);
  expect(fx.pulse.toArray()).toEqual([-2500, 400, 0.32]);
  expect(fx.mesh.visible).toBe(true);
  expect(fx.mesh.geometry.getAttribute('position').getY(215)).toBe(0);
  fx.update(90, [], 1400, 1);
  expect(fx.mesh.visible).toBe(false);
  expect(fx.pulse.z).toBe(0);
  fx.update(110, cells, 1400, 1);
  fx.update(175, cells, 1400, 1);
  expect(fx.pulse.z).toBe(0);
  fx.dispose();
});

test('motion preference cancels an active pulse', () => {
  const media = { matches: false };
  vi.stubGlobal('window', { matchMedia: () => media });
  const fx = new Lightning();
  fx.update(0, cells, 1400, 1);
  media.matches = true;
  fx.update(65, cells, 1400, 1);
  expect(fx.pulse.z).toBe(0);
  expect(fx.mesh.visible).toBe(false);
  fx.dispose();
});
