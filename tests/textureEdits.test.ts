import { expect, it } from 'vitest';
import { applyHeights, changedRect, packHeights, paddedRect, seabedRect } from '../src/sim/textureEdits';
import { Reflection } from '../src/sim/reflection';
import type { WebGLRenderer, Vector2 } from 'three';

it('covers edits in byte, two-channel and float textures, including unaligned rows', () => {
  for (const width of [11, 12]) for (const bytes of [1, 2, 4]) {
    const a = new Uint8Array(width * 7 * bytes);
    const b = a.slice();
    expect(changedRect(a, b, width, 7)).toBeNull();
    for (const [x, y] of [[6, 1], [2, 2], [4, 5]]) a[(y * width + x + 1) * bytes - 1] = 255;
    const r = changedRect(a, b, width, 7)!;
    expect(r.y0).toBe(1);
    expect(r.y1).toBe(6);
    expect(r.x0).toBeLessThanOrEqual(2);
    expect(r.x1).toBeGreaterThanOrEqual(7);
    for (let y = r.y0; y < r.y1; y++) {
      const i = (y * width + r.x0) * bytes;
      b.set(a.subarray(i, (y * width + r.x1) * bytes), i);
    }
    expect(b).toEqual(a);
    a[0] = a[a.length - 1] = 1;
    expect(changedRect(a, b, width, 7)).toEqual({ x0: 0, y0: 0, x1: width, y1: 7 });
  }
});

it('pads a streamed tile for slope and seabed taps and clips at the texture edges', () => {
  const r = { x0: 960, y0: 0, x1: 1920, y1: 640 };
  expect(paddedRect(r, 2880, 1920)).toEqual({ x0: 959, y0: 0, x1: 1921, y1: 641 });
  expect(paddedRect({ x0: 3, y0: 2, x1: 4, y1: 3 }, 4, 3)).toEqual({ x0: 2, y0: 1, x1: 4, y1: 3 });
  expect(seabedRect(r, 2880, 1920, [17274, 11514])).toEqual({ x0: 957, y0: 0, x1: 1923, y1: 643 });
  expect(seabedRect(r, 2880, 1920, [2879, 1919])).toEqual({ x0: 951, y0: 0, x1: 1929, y1: 649 });
});

it('bounds mirror resolution and compensates its mip level at high density', () => {
  const reflection = new Reflection();
  for (const dpr of [0.8, 1, 2]) {
    const renderer = { getDrawingBufferSize: (s: Vector2) => s.set(1920 * dpr, 1080 * dpr), getPixelRatio: () => dpr } as WebGLRenderer;
    const bias = reflection.resize(renderer, 0.75);
    expect(reflection.rt.width).toBe(1440 * Math.min(dpr, 1));
    expect(reflection.rt.height).toBe(810 * Math.min(dpr, 1));
    expect(bias).toBe(dpr === 2 ? -1 : 0);
  }
  reflection.dispose();
});

it('replays overlapping worker patches without mutating the live elevation grid', () => {
  const live = new Float32Array(35), worker = live.slice();
  for (const rect of [
    { x0: 2, x1: 6, y0: 1, y1: 4 },
    { x0: 0, x1: 7, y0: 2, y1: 3 },
    { x0: 5, x1: 7, y0: 0, y1: 5 },
  ]) {
    for (let y = rect.y0; y < rect.y1; y++)
      for (let x = rect.x0; x < rect.x1; x++) live[y * 7 + x] += 10 * y - x + 0.125;
    const patch = packHeights(live, 7, rect);
    expect(patch.buffer).not.toBe(live.buffer);
    expect(patch.length).toBe((rect.x1 - rect.x0) * (rect.y1 - rect.y0));
    applyHeights(worker, 7, rect, patch);
    expect(worker).toEqual(live);
  }
});
