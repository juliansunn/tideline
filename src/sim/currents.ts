// Surface currents for explore mode: particles drift with the NOAA HF-radar
// field (/api/currents, hourly, ~6 km cells out to ~150 km offshore) and
// leave short fading trails; speed sets the colour. Motion is scaled to the
// view so a 0.5 m/s current reads the same from 3 km up as from 500 km up.

import * as THREE from 'three';
import type { CurrentGrid } from '@/data/currents';
import type { Scene } from './scene';

type Grid = Omit<CurrentGrid, 'cells'> & { u: Float32Array; v: Float32Array; valid: Int32Array };

const N = 7000;
const D = Math.PI / 180;
const M_PER_DEG = 111_132;
/** Shown from this camera distance up (no radar data right at the shore). */
export const CURRENTS_MIN = 1500;

export function buildGrid(g: CurrentGrid): Grid {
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

/** Current (m/s east, north) at a point, or null outside coverage. */
export function sampleCurrent(grids: Grid[], lat: number, lon: number): [number, number] | null {
  for (const g of grids) {
    const fy = (lat - g.lat0) / g.dlat, fx = (lon - g.lon0) / g.dlon;
    if (fy < 0 || fx < 0 || fy > g.nlat - 1 || fx > g.nlon - 1) continue;
    const y0 = Math.floor(fy), x0 = Math.floor(fx), y1 = Math.min(y0 + 1, g.nlat - 1), x1 = Math.min(x0 + 1, g.nlon - 1);
    const ty = fy - y0, tx = fx - x0;
    const a = y0 * g.nlon + x0, b = y0 * g.nlon + x1, c = y1 * g.nlon + x0, d = y1 * g.nlon + x1;
    const U = g.u, V = g.v;
    if (!Number.isNaN(U[a] + U[b] + U[c] + U[d])) {
      const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty;
      return [U[a] * wa + U[b] * wb + U[c] * wc + U[d] * wd, V[a] * wa + V[b] * wb + V[c] * wc + V[d] * wd];
    }
    const near = Math.round(fy) * g.nlon + Math.round(fx);
    if (!Number.isNaN(U[near])) return [U[near], V[near]];
  }
  return null;
}

export class Currents {
  private grids: Grid[] = [];
  private total = 0;
  private lat = new Float32Array(N);
  private lon = new Float32Array(N);
  private age = new Float32Array(N);
  private life = new Float32Array(N);
  private pos = new Float32Array(N * 6);
  private col = new Float32Array(N * 8);
  private geom = new THREE.BufferGeometry();
  private lines: THREE.LineSegments;
  private view = { lat: 0, lon: 0, r: 0 };
  private last = 0;
  enabled = true;

  constructor(private scene: Scene) {
    this.geom.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geom.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.lines = new THREE.LineSegments(this.geom, mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 4;
    this.lines.visible = false;
    scene.layers.add(this.lines);
    fetch('/api/currents')
      .then((r) => (r.ok ? (r.json() as Promise<{ grids: CurrentGrid[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        this.grids = b.grids.map(buildGrid).filter((g) => g.valid.length);
        this.total = this.grids.reduce((s, g) => s + g.valid.length, 0);
        for (let i = 0; i < N; i++) { this.spawn(i); this.age[i] = Math.random() * this.life[i]; }
      })
      .catch((e) => console.warn('currents unavailable', e));
  }

  private sample(lat: number, lon: number) {
    return sampleCurrent(this.grids, lat, lon);
  }

  /** New particle near what the camera looks at when that's covered, else anywhere covered. */
  private spawn(i: number) {
    const { lat, lon, age, life, view } = this;
    age[i] = 0;
    life[i] = 2 + Math.random() * 3;
    for (let tries = 0; tries < 4; tries++) {
      const la = view.lat + (Math.random() * 2 - 1) * view.r;
      const lo = view.lon + ((Math.random() * 2 - 1) * view.r) / Math.max(0.2, Math.cos(view.lat * D));
      if (this.sample(la, lo)) { lat[i] = la; lon[i] = lo; return; }
    }
    let r = Math.floor(Math.random() * this.total);
    for (const g of this.grids) {
      if (r >= g.valid.length) { r -= g.valid.length; continue; }
      const k = g.valid[r];
      lat[i] = g.lat0 + (Math.floor(k / g.nlon) + Math.random() - 0.5) * g.dlat;
      lon[i] = g.lon0 + ((k % g.nlon) + Math.random() - 0.5) * g.dlon;
      return;
    }
  }

  update() {
    const s = this.scene, far = s.farField;
    const now = performance.now() / 1000;
    const dt = this.last ? Math.min(0.1, now - this.last) : 0;
    this.last = now;
    const d = s.camera.distance;
    this.lines.visible = this.enabled && !!far && this.total > 0 && d > CURRENTS_MIN;
    if (!this.lines.visible || !far) return;
    const [tlon, tlat] = far.lonLat(s.camera.target[0], s.camera.target[2]);
    this.view.lat = tlat;
    this.view.lon = tlon;
    this.view.r = Math.min(10, (d * 1.6) / M_PER_DEG);
    const kM = 140 * s.metresPerPixel(); // a 1 m/s current moves 140 px/s on screen
    const k = kM / M_PER_DEG;
    const trail = 0.9; // seconds of motion shown as the trail
    const eye = s.eyePos();
    // Just above the water; lifted with distance so it stays clear of the sea surface.
    const y0 = s.level * s.exag + 2 + d * 0.0015;
    // Fade in above CURRENTS_MIN; dimmer from very high up, where trails pile up.
    const fade0 = Math.min(1, (d - CURRENTS_MIN) / CURRENTS_MIN, Math.sqrt(250_000 / d));
    const { lat, lon, age, life, pos, col } = this;
    const o = far.origin, sc = far.scale;
    for (let i = 0; i < N; i++) {
      age[i] += dt;
      const vel = this.sample(lat[i], lon[i]);
      if (!vel || age[i] > life[i]) { this.spawn(i); continue; }
      const cosl = Math.max(0.2, Math.cos(lat[i] * D));
      lat[i] += vel[1] * k * dt;
      lon[i] += (vel[0] * k * dt) / cosl;
      const speed = Math.hypot(vel[0], vel[1]);
      const fade = Math.min(1, age[i] / 0.5, (life[i] - age[i]) / 0.5) * fade0;
      const x1 = o.z + (lon[i] - o.x) * sc.x, z1 = o.w + (o.y - lat[i]) * sc.y;
      const x2 = o.z + (lon[i] - (vel[0] * k * trail) / cosl - o.x) * sc.x, z2 = o.w + (o.y - (lat[i] - vel[1] * k * trail)) * sc.y;
      const d1 = (x1 - eye.x) ** 2 + (z1 - eye.z) ** 2, d2 = (x2 - eye.x) ** 2 + (z2 - eye.z) ** 2;
      const j = i * 6;
      pos[j] = x1; pos[j + 1] = y0 - d1 / 12_742_000; pos[j + 2] = z1;
      pos[j + 3] = x2; pos[j + 4] = y0 - d2 / 12_742_000; pos[j + 5] = z2;
      // Slow cyan to fast pale yellow.
      const t = Math.min(1, speed / 0.6);
      const r = 0.44 + 0.56 * t, g = 0.88 + 0.08 * t, b = 1 - 0.25 * t;
      const c = i * 8;
      col[c] = r; col[c + 1] = g; col[c + 2] = b; col[c + 3] = 0.95 * fade;
      col[c + 4] = r; col[c + 5] = g; col[c + 6] = b; col[c + 7] = 0;
    }
    this.geom.attributes.position.needsUpdate = true;
    this.geom.attributes.color.needsUpdate = true;
  }

  dispose() {
    this.scene.layers.remove(this.lines);
    this.geom.dispose();
    (this.lines.material as THREE.Material).dispose();
  }
}
