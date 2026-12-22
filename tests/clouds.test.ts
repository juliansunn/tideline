import { expect, it, vi } from 'vitest';
import { Clouds } from '../src/sim/clouds';

it('keeps every bitmap in the current cloud sheet open until it is drawn', async () => {
  const drawImage = vi.fn((b: { closed?: boolean }) => {
    if (b.closed) throw new Error('drawing a closed bitmap');
  });
  const ctx = { clearRect() {}, drawImage };
  const canvas = { getContext: () => ctx };
  const cloud = Object.assign(Object.create(Clouds.prototype), {
    raw: canvas, canvas, cache: new Map(), tex: {}, mat: { uniforms: { uMerc: { value: { set() {} } } } },
  });
  vi.stubGlobal('fetch', async () => new Response('tile'));
  vi.stubGlobal('createImageBitmap', async () => ({ closed: false, close() { this.closed = true; } }));
  try {
    // Fill the cache, then revisit part of the oldest sheet alongside new tiles.
    for (const x of [10, 20, 30, 40, 50]) await cloud.load(7, x, 20);
    await cloud.load(7, 10, 21);
    expect(drawImage).toHaveBeenCalledTimes(6 * 26);
    expect(cloud.cache.size).toBeLessThanOrEqual(120);
  } finally {
    vi.unstubAllGlobals();
  }
});
