import { expect, test } from 'vitest';
import { MASK_PX, dryMask, maskAt } from '../src/sim/terrain/waterMask';

test('a square is dry only where the mask reads zero all over it', () => {
  const ocean = new Uint8Array(MASK_PX * MASK_PX), lake = new Uint8Array(MASK_PX * MASK_PX);
  const px = Math.floor(MASK_PX / 2);
  lake[px * MASK_PX + px] = 255;
  expect(dryMask({ ocean, lake }, 0, 0, 1)).toBe(false);
  expect(dryMask({ ocean, lake }, 0, 0, 0.25)).toBe(true);
  for (let k = 0; k < 64; k++) {
    const s = 1 / 8, u = (k % 8) * s, v = Math.floor(k / 8) * s;
    let wet = false;
    for (let j = 0; j <= 80; j++) for (let i = 0; i <= 80; i++) wet ||= maskAt(lake, u + (i / 80) * s, v + (j / 80) * s) > 0;
    if (wet) expect(dryMask({ ocean, lake }, u, v, s)).toBe(false);
  }
});
