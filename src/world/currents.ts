// Animated surface-current particles on the globe from /api/currents
// (NOAA HF radar). Each particle drifts with the local current and leaves a
// short fading trail; speed sets its colour. Motion is scaled to the view so
// a 0.5 m/s current reads the same from 5 km up as from 500 km up.
import * as THREE from 'three';
import type { CurrentGrid } from '@/data/currents';

type Grid = Omit<CurrentGrid, 'cells'> & { u: Float32Array; v: Float32Array; valid: Int32Array };
type Ellipsoid = { getCartographicToPosition(lat: number, lon: number, h: number, t: THREE.Vector3): THREE.Vector3 };

const N = 9000;
const D = Math.PI / 180;

function build(g: CurrentGrid): Grid {
  const n = g.nlat * g.nlon;
  const u = new Float32Array(n).fill(NaN), v = new Float32Array(n).fill(NaN);
  const valid: number[] = [];
  for (let i = 0; i < g.cells.length; i += 3) {
    u[g.cells[i]] = g.cells[i + 1] / 100;
    v[g.cells[i]] = g.cells[i + 2] / 100;
    valid.push(g.cells[i]);
  }
  return { ...g, u, v, valid: Int32Array.from(valid) };
}

export async function createCurrents(ellipsoid: Ellipsoid) {
  const body = (await (await fetch('/api/currents')).json()) as { grids: CurrentGrid[]; source: string };
  const grids = body.grids.map(build).filter((g) => g.valid.length);
  const total = grids.reduce((s, g) => s + g.valid.length, 0);

  /** Current (m/s east, north) at a point, or null outside coverage. Bilinear where all 4 cells have data. */
  const sample = (lat: number, lon: number): [number, number] | null => {
    for (const g of grids) {
      const fy = (lat - g.lat0) / g.dlat, fx = (lon - g.lon0) / g.dlon;
      if (fy < 0 || fx < 0 || fy > g.nlat - 1 || fx > g.nlon - 1) continue;
      const y0 = Math.floor(fy), x0 = Math.floor(fx), y1 = Math.min(y0 + 1, g.nlat - 1), x1 = Math.min(x0 + 1, g.nlon - 1);
      const ty = fy - y0, tx = fx - x0;
      const k = [y0 * g.nlon + x0, y0 * g.nlon + x1, y1 * g.nlon + x0, y1 * g.nlon + x1];
      if (k.every((i) => !Number.isNaN(g.u[i]))) {
        const w = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
        let uu = 0, vv = 0;
        k.forEach((i, j) => { uu += g.u[i] * w[j]; vv += g.v[i] * w[j]; });
        return [uu, vv];
      }
      const near = Math.round(fy) * g.nlon + Math.round(fx);
      if (!Number.isNaN(g.u[near])) return [g.u[near], g.v[near]];
    }
    return null;
  };

  const lat = new Float32Array(N), lon = new Float32Array(N), age = new Float32Array(N), life = new Float32Array(N);
  // Spawn near what the camera is looking at when that's covered, else anywhere.
  const view = { lat: 0, lon: 0, r: 0 };
  const spawn = (i: number) => {
    age[i] = 0;
    life[i] = 2 + Math.random() * 3;
    if (view.r > 0) {
      for (let tries = 0; tries < 4; tries++) {
        const la = view.lat + (Math.random() * 2 - 1) * view.r;
        const lo = view.lon + ((Math.random() * 2 - 1) * view.r) / Math.max(0.2, Math.cos(view.lat * D));
        if (sample(la, lo)) { lat[i] = la; lon[i] = lo; return; }
      }
    }
    let r = Math.floor(Math.random() * total);
    for (const g of grids) {
      if (r >= g.valid.length) { r -= g.valid.length; continue; }
      const k = g.valid[r];
      lat[i] = g.lat0 + (Math.floor(k / g.nlon) + Math.random() - 0.5) * g.dlat;
      lon[i] = g.lon0 + ((k % g.nlon) + Math.random() - 0.5) * g.dlon;
      break;
    }
  };
  for (let i = 0; i < N; i++) { spawn(i); age[i] = Math.random() * life[i]; }

  const pos = new Float32Array(N * 6);
  const col = new Float32Array(N * 8);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geom.setAttribute('color', new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const lines = new THREE.LineSegments(geom, mat);
  lines.frustumCulled = false;
  lines.renderOrder = 3;

  const p = new THREE.Vector3();
  const c = new THREE.Color();
  const slow = new THREE.Color(0x6fe0ff), fast = new THREE.Color(0xfff6c0);
  return {
    lines,
    sample,
    count: total,
    /** Advance particles. degPerPx: degrees of latitude per screen pixel near the camera. */
    /** Where particles should gather: the ground point under the view and a radius (degrees). */
    focus(latDeg: number, lonDeg: number, radiusDeg: number) {
      view.lat = latDeg;
      view.lon = lonDeg;
      view.r = radiusDeg;
    },
    update(dt: number, degPerPx: number, on: boolean, h: number) {
      lines.visible = on && h < 2500000 && total > 0;
      if (!lines.visible) return;
      const k = 140 * degPerPx; // a 1 m/s current moves 140 px/s on screen
      const trail = 0.9; // seconds of motion shown as the trail
      for (let i = 0; i < N; i++) {
        age[i] += dt;
        const vel = sample(lat[i], lon[i]);
        if (!vel || age[i] > life[i]) { spawn(i); continue; }
        const cosl = Math.max(0.2, Math.cos(lat[i] * D));
        lat[i] += vel[1] * k * dt;
        lon[i] += (vel[0] * k * dt) / cosl;
        const speed = Math.hypot(vel[0], vel[1]);
        const fade = Math.min(1, age[i] / 0.5, (life[i] - age[i]) / 0.5);
        ellipsoid.getCartographicToPosition(lat[i] * D, lon[i] * D, 8, p);
        pos.set([p.x, p.y, p.z], i * 6);
        ellipsoid.getCartographicToPosition((lat[i] - vel[1] * k * trail) * D, (lon[i] - (vel[0] * k * trail) / cosl) * D, 8, p);
        pos.set([p.x, p.y, p.z], i * 6 + 3);
        c.copy(slow).lerp(fast, Math.min(1, speed / 0.6));
        col.set([c.r, c.g, c.b, 0.95 * fade, c.r, c.g, c.b, 0], i * 8);
      }
      geom.attributes.position.needsUpdate = true;
      geom.attributes.color.needsUpdate = true;
    },
  };
}
