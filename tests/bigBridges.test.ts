import { describe, expect, it } from 'vitest';
import { addBigBridges, BRIDGES, deckAt, laidIn, onBigBridge, type TileFrame } from '../src/sim/bigBridges';

const Z = 14, D = Math.PI / 180;
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;
function frame(x: number, y: number): TileFrame {
  const lon0 = lonOf(x), lat0 = latOf(y), lon1 = lonOf(x + 1), lat1 = latOf(y + 1);
  const sy = 110540, sx = 111320 * Math.cos(((lat0 + lat1) / 2) * D);
  return { lon0, lat0, sx, sy, w: (lon1 - lon0) * sx, h: (lat0 - lat1) * sy };
}
const gg = BRIDGES.find((b) => b.name === 'Golden Gate Bridge')!;

describe('big bridges', () => {
  it('has the Golden Gate, with its towers a span apart', () => {
    expect(gg.type).toBe('suspension');
    const [a, b] = gg.towers;
    const d = Math.hypot((a[0] - b[0]) * 110540, (a[1] - b[1]) * 111320 * Math.cos(a[0] * D));
    expect(d).toBeGreaterThan(1200);
    expect(d).toBeLessThan(1360);
    expect(gg.top).toBeGreaterThan(200);
  });

  it('puts the deck at the clearance mid-span and lower towards the ends', () => {
    const [l] = laidIn(frame(2617, 6330), [gg]);
    const mid = (l.main[0] + l.main[1]) / 2;
    expect(deckAt(l, mid)).toBeCloseTo(gg.deck, 0);
    expect(deckAt(l, l.main[0])).toBeLessThan(gg.deck);
    expect(deckAt(l, 0)).toBeLessThan(deckAt(l, l.main[0]));
    const p = { x: l.ox + l.ux * mid, z: l.oz + l.uz * mid };
    expect(onBigBridge([l], p.x, p.z)).toMatchObject({ spans: true, w: 1 });
    expect(onBigBridge([l], p.x + 500 * l.uz, p.z - 500 * l.ux)).toBeNull();
  });

  it('draws each piece once across neighbouring tiles, towers up to the top', () => {
    let n = 0, top = 0;
    for (const [x, y] of [[2617, 6329], [2617, 6330], [2617, 6331], [2616, 6330], [2618, 6330]]) {
      const f = frame(x, y);
      addBigBridges(laidIn(f, [gg]), f, (_x, _z, h) => { n++; top = Math.max(top, h); });
    }
    expect(n % 3).toBe(0);
    expect(n).toBeGreaterThan(1000);
    expect(top).toBe(gg.top);
  });
});
