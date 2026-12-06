import { describe, expect, it } from 'vitest';
import { offsetLine, paintRoads, roadStyle, type Ctx, type Road } from '../src/sim/roads';

describe('road styles', () => {
  it('skips tunnels, ferries and subways', () => {
    expect(roadStyle({ class: 'primary', brunnel: 'tunnel' })).toBeNull();
    expect(roadStyle({ class: 'ferry' })).toBeNull();
    expect(roadStyle({ class: 'rail', subclass: 'subway' })).toBeNull();
  });
  it('bigger roads are wider and drawn over smaller ones', () => {
    const order = ['path', 'service', 'minor', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'].map((c) => roadStyle({ class: c })!);
    for (let i = 1; i < order.length; i++) {
      expect(order[i].w).toBeGreaterThan(order[i - 1].w);
      expect(order[i].rank).toBeGreaterThan(order[i - 1].rank);
    }
  });
  it('a one-way carriageway is narrower, has lanes and no centre line', () => {
    const two = roadStyle({ class: 'motorway' })!, one = roadStyle({ class: 'motorway', oneway: 1 })!;
    expect(one.w).toBeLessThan(two.w);
    expect(one.lanes).toBe(3);
    expect(one.centre).toBe(false);
    expect(two.centre).toBe(true);
  });
  it('leaves parking aisles and driveways to the photo', () => {
    expect(roadStyle({ class: 'service', service: 'parking_aisle' })).toBeNull();
    expect(roadStyle({ class: 'service', service: 'driveway' })).toBeNull();
    expect(roadStyle({ class: 'service', service: 'alley' })).not.toBeNull();
  });
  it('bridges draw on top; unpaved roads are dirt', () => {
    expect(roadStyle({ class: 'minor', brunnel: 'bridge' })!.rank).toBeGreaterThan(roadStyle({ class: 'motorway' })!.rank);
    expect(roadStyle({ class: 'minor', surface: 'unpaved' })!.rgb).not.toEqual(roadStyle({ class: 'minor' })!.rgb);
  });
});

describe('offsetLine', () => {
  it('offsets to the left of travel (y down)', () => {
    const l = offsetLine([{ x: 0, y: 0 }, { x: 10, y: 0 }], 2); // heading east: left is north (-y)
    expect(l[0]).toEqual({ x: 0, y: -2 });
    expect(l[1]).toEqual({ x: 10, y: -2 });
  });
  it('keeps the distance around a right-angle corner (mitred)', () => {
    const l = offsetLine([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], -1);
    expect(l[1].x).toBeCloseTo(9, 9);
    expect(l[1].y).toBeCloseTo(1, 9);
  });
});

function fakeCtx() {
  const strokes: Array<{ w: number; a: number; c: string; pts: Array<[number, number]> }> = [];
  let pts: Array<[number, number]> = [];
  const ctx = {
    lineWidth: 1, strokeStyle: '', globalAlpha: 1, lineCap: 'butt', lineJoin: 'miter',
    beginPath() { pts = []; }, moveTo(x: number, y: number) { pts.push([x, y]); }, lineTo(x: number, y: number) { pts.push([x, y]); },
    stroke() { strokes.push({ w: ctx.lineWidth, a: ctx.globalAlpha, c: String(ctx.strokeStyle), pts }); },
    setLineDash() {}, save() {}, restore() {},
  };
  return { ctx: ctx as unknown as Ctx, strokes };
}
const road = (cls: string, line: Array<[number, number]>, extra = {}): Road => {
  const lines = [line.map(([x, y]) => ({ x, y }))];
  const xs = line.map((p) => p[0]), ys = line.map((p) => p[1]);
  return { s: roadStyle({ class: cls, ...extra })!, lines, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), shade: 1 };
};

describe('paintRoads', () => {
  // z14 tiles just north of the equator (row 8191): 4096 units ≈ 2446 m.
  const Y = 8191;
  const data = { extent: 4096, roads: [road('primary', [[0, 2048], [4096, 2048]]), road('minor', [[3500, 0], [3500, 4096]])] };
  it('places the z14 geometry in a deeper tile and scales widths to metres', () => {
    const { ctx, strokes } = fakeCtx();
    // z16 tile (1, 1) of z14 (0, 0): its top half holds the primary at y = 2048 units → canvas y 0.
    const n = paintRoads(ctx, data, { z: 16, x: 0, y: Y * 4 + 1, px: 256, vz: 14, vx: 0, vy: Y });
    expect(n).toBe(1); // the minor road is in another quarter
    const body = strokes[0];
    expect(body.pts[0][1]).toBeCloseTo(256 * 4 * 0.5 - 256, 6); // = 256: bottom edge of tile row 1
    const ppm = (256 * 2 ** 16) / 40075016.686;
    expect(body.w).toBeCloseTo(14 * ppm, 2);
  });
  it('draws markings only when zoomed in enough', () => {
    const far = fakeCtx(), near = fakeCtx();
    paintRoads(far.ctx, data, { z: 15, x: 0, y: Y * 2, px: 256, vz: 14, vx: 0, vy: Y });
    paintRoads(near.ctx, data, { z: 17, x: 0, y: Y * 8 + 3, px: 512, vz: 14, vx: 0, vy: Y });
    expect(far.strokes.some((s) => s.c.includes('214,178'))).toBe(false);
    expect(near.strokes.some((s) => s.c.includes('214,178'))).toBe(true); // double yellow
  });
  it('fades roads thinner than a pixel instead of thinning them', () => {
    const { ctx, strokes } = fakeCtx();
    paintRoads(ctx, { extent: 4096, roads: [road('path', [[0, 100], [4096, 100]])] }, { z: 14, x: 0, y: Y, px: 256, vz: 14, vx: 0, vy: Y });
    expect(strokes[0].w).toBe(1);
    expect(strokes[0].a).toBeLessThan(0.2);
  });
});
