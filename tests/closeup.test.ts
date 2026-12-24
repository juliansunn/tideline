import { expect, it, vi } from 'vitest';
import { Vector2, Vector4 } from 'three';
import { CloseUp } from '../src/sim/closeup';
import { Workers } from '../src/sim/terrain/workers';

it('fades a downloaded close tile over 1.8 seconds at 15 and 60 fps and bounds long pauses', () => {
  const clock = vi.spyOn(performance, 'now');
  try {
    for (const fps of [15, 60]) {
      const level = { z: 16, n: 1, px: 256, maxRange: 6000, slot: ['32768/32768'], ready: [true], fade: [0] };
      const scene = {
        shared: { uCloseMap0: { value: new Vector4() }, uCloseSlot0: { value: new Vector4() }, uCloseW: { value: new Vector2() } },
        farField: { lonLat: () => [0, 0], toLocal: (lon: number, lat: number) => [lon, -lat] },
        lead: () => [0, 0], closeupAllowed: true, nearOn: true, viewRange: 100,
      };
      const close = Object.assign(Object.create(CloseUp.prototype), { levels: [level], scene, enabled: true });
      for (let i = 0; i <= fps * 1.8; i++) {
        clock.mockReturnValue(1000 + i * 1000 / fps);
        close.update();
      }
      expect(level.fade[0]).toBeCloseTo(1);
      level.fade[0] = 0;
      clock.mockReturnValue(9000);
      close.update();
      expect(level.fade[0]).toBeCloseTo(0.1 / 1.8);
    }
  } finally { clock.mockRestore(); }
});

it('does not restart workers for queued loads after scene teardown', async () => {
  const workers = new Workers();
  workers.dispose();
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
  try {
    expect(await workers.run({ kind: 'image', url: '/unused' })).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});
