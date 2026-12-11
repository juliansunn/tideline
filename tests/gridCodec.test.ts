import { describe, expect, it } from 'vitest';
import { GRID_ENC, decodeGrid, encodeGrid, gridBody, readGrid } from '../src/data/gridCodec';

describe('gridCodec', () => {
  const w = 37, h = 23;
  const g = new Float32Array(w * h).map((_, i) => 40 * Math.sin(i / 50) - 12 + (i % 7) * 0.013);
  g[5] = NaN; g[w * 3 + 4] = NaN; g[g.length - 1] = 9000.123;

  it('round-trips to within 5 mm, NaN kept', async () => {
    const out = await decodeGrid((await encodeGrid(g, w)).slice().buffer);
    expect(out.length).toBe(g.length);
    for (let i = 0; i < g.length; i++) {
      if (Number.isNaN(g[i])) expect(out[i]).toBeNaN();
      else expect(Math.abs(out[i] - g[i])).toBeLessThanOrEqual(0.0051);
    }
  });

  it('only encodes when asked; readGrid handles both', async () => {
    const raw = await gridBody(new Request('http://x/api?z=1'), g, w);
    expect(raw.headers).toEqual({});
    const enc = await gridBody(new Request('http://x/api?enc=' + GRID_ENC), g, w);
    expect(enc.headers['X-Encoding']).toBe(GRID_ENC);
    const a = await readGrid(new Response(raw.body));
    const b = await readGrid(new Response(enc.body, { headers: enc.headers }));
    expect(a[0]).toBe(g[0]);
    expect(Math.abs(b[100] - g[100])).toBeLessThan(0.006);
  });
});
