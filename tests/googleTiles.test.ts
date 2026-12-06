import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WGS84_ELLIPSOID } from '3d-tiles-renderer';
import { ecefToLocal, metresPerDegree, smoothNormals } from '../src/sim/googleTiles';

describe('google tiles placement', () => {
  const lon = -122.02, lat = 36.97, D = Math.PI / 180;
  const [mx, my] = metresPerDegree(lat);
  const scale = { x: mx, y: my };
  const enuAt = (la: number, lo: number, m: THREE.Matrix4) => WGS84_ELLIPSOID.getEastNorthUpFrame(la, lo, 0, m);
  const ecef = (la: number, lo: number, h: number) => WGS84_ELLIPSOID.getCartographicToPosition(la * D, lo * D, h, new THREE.Vector3());

  it('metres per degree near 37° N', () => {
    expect(mx).toBeGreaterThan(88900); expect(mx).toBeLessThan(89100);
    expect(my).toBeGreaterThan(110900); expect(my).toBeLessThan(111100);
  });

  it('puts the frame point at the eye, east at +x, north at −z, up exaggerated above the datum', () => {
    const m = ecefToLocal(enuAt, lon, lat, 500, 700, scale, 2, -32);
    const at = (la: number, lo: number, h: number) => ecef(la, lo, h).applyMatrix4(m);
    const o = at(lat, lon, -32);
    expect(o.x).toBeCloseTo(500, 3); expect(o.y).toBeCloseTo(0, 3); expect(o.z).toBeCloseTo(700, 3);
    const e = at(lat, lon + 0.001, -32);
    expect(e.x - 500).toBeCloseTo(mx * 0.001, 0);
    const n = at(lat + 0.001, lon, -32);
    expect(700 - n.z).toBeCloseTo(my * 0.001, 0);
    expect(at(lat, lon, -22).y).toBeCloseTo(20, 3); // 10 m up, ×2
  });

  it('gives split vertices at one position one normal, slivers counting for little', () => {
    // A flat square (two triangles, non-indexed, so its corners are split) and a thin vertical sliver on one edge.
    const p = [0, 0, 0, 1, 0, 0, 0, 0, -1, 1, 0, 0, 1, 0, -1, 0, 0, -1, 1, 0, 0, 1, 0, -1, 1, 0.01, -0.5];
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    const n = smoothNormals(g);
    for (const i of [1, 3]) { // the corner at (1, 0, 0), split in two
      expect(n.getY(i)).toBeGreaterThan(0.99);
    }
    expect(n.getY(1)).toBeCloseTo(n.getY(3), 6);
  });
});
