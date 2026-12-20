import { describe, expect, it } from 'vitest';
import { BOAT_STRIDE, PONTOON_STRIDE, clip, placeBoats, type PlaceInput } from '../src/sim/boats/placement';

/** A main dock along x at z = 100, with fingers every 6 m down to z = 112. */
function marina(over: Partial<PlaceInput> = {}): PlaceInput {
  const docks: PlaceInput['docks'] = [{ line: [{ x: 50, z: 100 }, { x: 250, z: 100 }], floating: true }];
  for (let x = 56; x < 250; x += 6) docks.push({ line: [{ x, z: 100 }, { x, z: 112 }], floating: true });
  return { docks, fixed: [], areas: [], moorings: [], ground: () => -3, w: 1000, h: 1000, ox: 0, oz: 0, ...over };
}
const unpack = (a: Float32Array) => Array.from({ length: a.length / BOAT_STRIDE }, (_, i) => Array.from(a.subarray(i * BOAT_STRIDE, (i + 1) * BOAT_STRIDE)));

describe('moored boat placement', () => {
  it('fills the slips between fingers, most taken, sized to the slip', () => {
    const { boats, pontoons } = placeBoats(marina());
    const b = unpack(boats);
    // ~32 slips on the finger side, the open side too: mostly occupied.
    const south = b.filter(([, z]) => z > 100), north = b.filter(([, z]) => z < 100);
    expect(south.length).toBeGreaterThan(20);
    expect(north.length).toBeGreaterThan(20);
    // Between fingers 6 m apart, a boat's beam fits: one boat per slip at most.
    expect(south.length).toBeLessThanOrEqual(33);
    for (const [x, z, heading, L] of south) {
      if (x < 56) continue; // before the first finger
      // Perpendicular to the main dock (bow north or south).
      expect(Math.abs(Math.sin(heading))).toBeLessThan(1e-3);
      // Clear of the fingers: its middle is between two of them.
      const off = (((x - 56) % 6) + 6) % 6;
      expect(off).toBeGreaterThan(1.2);
      expect(off).toBeLessThan(4.8);
      expect(L).toBeGreaterThanOrEqual(5);
      expect(z - L / 2).toBeGreaterThan(100);
    }
    expect(pontoons.length / PONTOON_STRIDE).toBe(1 + 33);
  });

  it('is deterministic', () => {
    expect(Array.from(placeBoats(marina()).boats)).toEqual(Array.from(placeBoats(marina()).boats));
  });

  it('keeps hulls off land', () => {
    // Land north of the dock.
    const { boats } = placeBoats(marina({ ground: (_x, z) => (z < 99 ? 5 : -3) }));
    for (const [, z] of unpack(boats)) expect(z).toBeGreaterThan(100);
  });

  it('scatters a mooring field, swinging, out of shallow water and channels', () => {
    const ring = [{ x: 0, z: 0 }, { x: 400, z: 0 }, { x: 400, z: 400 }, { x: 0, z: 400 }];
    const fair = [{ x: 180, z: -10 }, { x: 220, z: -10 }, { x: 220, z: 410 }, { x: 180, z: 410 }];
    const { boats } = placeBoats({ docks: [], fixed: [], moorings: [], areas: [{ k: 'mooring', ring }, { k: 'fairway', ring: fair }],
      ground: (x) => (x < 60 ? -0.5 : -6), w: 1000, h: 1000, ox: 0, oz: 0 });
    const b = unpack(boats);
    expect(b.length).toBeGreaterThan(80);
    for (const [x, z, , L, , , swing] of b) {
      expect(swing).toBe(1);
      expect(x).toBeGreaterThanOrEqual(60); // shallow at low tide
      expect(x < 180 || x > 220).toBe(true); // the channel
      expect(L).toBeLessThanOrEqual(16);
      expect(z).toBeGreaterThan(-1);
    }
    // Room to swing: no two closer than their lengths' worth.
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++)
      expect(Math.hypot(b[i][0] - b[j][0], b[i][1] - b[j][1])).toBeGreaterThan((b[i][3] + b[j][3]) * 0.5);
  });

  it('a big marina places fast', () => {
    const docks: PlaceInput['docks'] = [];
    for (let k = 0; k < 20; k++) {
      const z = 100 + k * 40;
      docks.push({ line: [{ x: 50, z }, { x: 650, z }], floating: true });
      for (let x = 56; x < 650; x += 5) docks.push({ line: [{ x, z }, { x, z: z + 11 }], floating: true });
    }
    const t0 = performance.now();
    const { boats } = placeBoats({ docks, fixed: [], areas: [], moorings: [], ground: () => -3, w: 2000, h: 2000, ox: 0, oz: 0 });
    const ms = performance.now() - t0;
    expect(boats.length / BOAT_STRIDE).toBeGreaterThan(2000);
    expect(ms).toBeLessThan(5000); // in the tile worker, once per tile (~0.6 s here; loose for loaded CI machines)
  });

  it('clips baked data to a tile', () => {
    // Santa Cruz Harbor's tile (z14 2639/6378): a dock inside it, one far away.
    const d = clip({ docks: [{ f: 1, a: 0, p: [-122.0015, 36.968, -122.0012, 36.9685] }, { f: 1, a: 0, p: [-121.9, 36.6, -121.9001, 36.6] }], areas: [], points: [] }, 2639, 6378, 14);
    expect(d?.docks.length).toBe(1);
    expect(clip({ docks: [], areas: [], points: [['buoy', -121.9, 36.6]] }, 2639, 6378, 14)).toBeNull();
  });
});
