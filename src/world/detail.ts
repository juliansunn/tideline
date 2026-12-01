// Close-up detail for the globe: buildings extruded from OpenStreetMap
// footprints (OpenFreeMap vector tiles, z14, with OSM heights where mapped)
// and instanced trees scattered through mapped woods. Both sit on the same
// AWS Terrarium heights as the terrain. Built per z14 tile around where the
// camera looks, only when close to the ground.
import * as THREE from 'three';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const Z = 14;
const MAX_TREES = 14000;

/** Night factor (0 day, 1 night) shared by every building material. */
export const detailUniforms = { uNight: { value: 0 } };

/** Lambert walls with a window grid from the facade attribute; windows
 *  catch the sky by day and some glow warm at night. */
function buildingMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = detailUniforms.uNight;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 facade;\nvarying vec2 vFacade;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFacade = facade;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFacade;\nuniform float uNight;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (vFacade.x >= 0.0 && vFacade.y > 3.0) {
          vec2 cell = vec2(vFacade.x / 3.2, (vFacade.y - 1.0) / 3.6);
          vec2 f = fract(cell);
          float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.25, f.y) * step(f.y, 0.85);
          // Far away the grid is finer than a pixel: fade to an average tint.
          float aa = clamp(1.5 - 2.0 * max(fwidth(cell.x), fwidth(cell.y)), 0.0, 1.0);
          win = mix(0.35, win, aa);
          float h = fract(sin(dot(floor(cell), vec2(12.9898, 78.233))) * 43758.5453);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.22, 0.27, 0.32), win * 0.75);
          totalEmissiveRadiance += vec3(1.0, 0.78, 0.45) * win * step(0.55, h) * uNight * 0.9;
        }`);
  };
  return m;
}
const D = Math.PI / 180;
const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
type Ellipsoid = { getCartographicToPosition(lat: number, lon: number, h: number, t: THREE.Vector3): THREE.Vector3 };

const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const tileY = (lat: number) => Math.floor(((1 - Math.log(Math.tan(lat * D) + 1 / Math.cos(lat * D)) / Math.PI) / 2) * 2 ** Z);
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;

async function heights(x: number, y: number): Promise<Float32Array> {
  const img = await createImageBitmap(await (await fetch(TERRAIN.replace('{z}', String(Z)).replace('{x}', String(x)).replace('{y}', String(y)))).blob());
  const cv = new OffscreenCanvas(256, 256);
  const g = cv.getContext('2d')!;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256 * 256);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return out;
}

const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const WALLS = ['#d9d2c5', '#cfc6b6', '#e3ddd2', '#c2b8a8', '#d6cbbb', '#bfb6ab', '#e8e2d8'].map((c) => new THREE.Color(c));

function insideRing(px: number, py: number, ring: Array<{ x: number; y: number }>) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}
const ringArea = (r: Array<{ x: number; y: number }>) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[j].y + r[i].y); return s / 2; };

/** Group rings into polygons: outer rings followed by their holes (opposite winding). */
function polygons(rings: Array<Array<{ x: number; y: number }>>) {
  const out: Array<{ outer: Array<{ x: number; y: number }>; holes: Array<Array<{ x: number; y: number }>> }> = [];
  let sign = 0;
  for (const r of rings) {
    const a = ringArea(r);
    if (a === 0) continue;
    if (!sign) sign = Math.sign(a);
    if (Math.sign(a) === sign) out.push({ outer: r, holes: [] });
    else out[out.length - 1]?.holes.push(r);
  }
  return out;
}

async function buildTile(x: number, y: number, url: string, ellipsoid: Ellipsoid) {
  const [buf, hgt] = await Promise.all([
    fetch(url.replace('{z}', String(Z)).replace('{x}', String(x)).replace('{y}', String(y))).then((r) => (r.ok ? r.arrayBuffer() : null)),
    heights(x, y).catch(() => null),
  ]);
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  if (!buf) return group;
  const vt = new VectorTile(new PbfReader(new Uint8Array(buf)));

  // Local east-north-up frame at the tile centre keeps float32 precise.
  const cLat = latOf(y + 0.5), cLon = lonOf(x + 0.5);
  const C = new THREE.Vector3();
  ellipsoid.getCartographicToPosition(cLat * D, cLon * D, 0, C);
  const up = new THREE.Vector3(Math.cos(cLat * D) * Math.cos(cLon * D), Math.cos(cLat * D) * Math.sin(cLon * D), Math.sin(cLat * D));
  const east = new THREE.Vector3(-Math.sin(cLon * D), Math.cos(cLon * D), 0);
  const north = new THREE.Vector3().crossVectors(up, east);
  group.matrix.makeBasis(east, north, up).setPosition(C);
  const P = new THREE.Vector3();
  const local = (lat: number, lon: number, h: number, out: number[]) => {
    ellipsoid.getCartographicToPosition(lat * D, lon * D, h, P).sub(C);
    out.push(P.dot(east), P.dot(north), P.dot(up));
  };
  const toLatLon = (px: number, py: number, extent: number) => [latOf(y + py / extent), lonOf(x + px / extent)];
  const ground = (px: number, py: number, extent: number) => {
    if (!hgt) return 0;
    const fx = Math.min(255, Math.max(0, (px / extent) * 256 - 0.5)), fy = Math.min(255, Math.max(0, (py / extent) * 256 - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    return (hgt[y0 * 256 + x0] * (1 - tx) + hgt[y0 * 256 + x1] * tx) * (1 - ty) + (hgt[y1 * 256 + x0] * (1 - tx) + hgt[y1 * 256 + x1] * tx) * ty;
  };

  // --- buildings
  const bl = vt.layers.building;
  if (bl) {
    const pos: number[] = [], col: number[] = [], fac: number[] = [];
    const ext = bl.extent;
    const c = new THREE.Color();
    for (let i = 0; i < bl.length; i++) {
      const f = bl.feature(i);
      if (f.type !== 3 || f.properties.hide_3d) continue;
      const rings = f.loadGeometry();
      const first = rings[0]?.[0];
      if (!first || first.x < 0 || first.y < 0 || first.x >= ext || first.y >= ext) continue; // owned by the neighbouring tile
      const top = Number(f.properties.render_height ?? 6);
      const minH = Number(f.properties.render_min_height ?? 0);
      for (const poly of polygons(rings)) {
        const ring = poly.outer;
        let base = Infinity;
        for (const p of ring) base = Math.min(base, ground(p.x, p.y, ext));
        if (!Number.isFinite(base) || base < -1) continue;
        const wall = typeof f.properties.colour === 'string' && f.properties.colour.startsWith('#') ? c.set(f.properties.colour as string) : c.copy(WALLS[Math.floor(hash(i) * WALLS.length)]);
        const roofC = wall.clone().multiplyScalar(0.78);
        const z0 = base + minH - (minH ? 0 : 4), z1 = base + Math.max(top, minH + 2);
        // Walls: one quad per edge. facade = (metres along the wall, metres above the street).
        let along = 0;
        const hb = z0 - base, ht = z1 - base;
        for (let k = 0; k < ring.length - 1; k++) {
          const a = toLatLon(ring[k].x, ring[k].y, ext), b = toLatLon(ring[k + 1].x, ring[k + 1].y, ext);
          const q: number[] = [];
          local(a[0], a[1], z0, q); local(b[0], b[1], z0, q); local(b[0], b[1], z1, q); local(a[0], a[1], z1, q);
          pos.push(...q.slice(0, 3), ...q.slice(3, 6), ...q.slice(6, 9), ...q.slice(0, 3), ...q.slice(6, 9), ...q.slice(9, 12));
          const len = Math.hypot(q[3] - q[0], q[4] - q[1]);
          const u0 = along, u1 = along + len;
          along = u1;
          fac.push(u0, hb, u1, hb, u1, ht, u0, hb, u1, ht, u0, ht);
          const shade = 0.85 + 0.15 * hash(i * 7 + k);
          for (let v = 0; v < 6; v++) col.push(wall.r * shade, wall.g * shade, wall.b * shade);
        }
        // Roof.
        const contour = ring.map((p) => new THREE.Vector2(p.x, p.y));
        const holes = poly.holes.map((h) => h.map((p) => new THREE.Vector2(p.x, p.y)));
        const tris = THREE.ShapeUtils.triangulateShape(contour, holes);
        const all = [...contour, ...holes.flat()];
        for (const t of tris) for (const idx of t) {
          const ll = toLatLon(all[idx].x, all[idx].y, ext);
          local(ll[0], ll[1], z1, pos);
          col.push(roofC.r, roofC.g, roofC.b);
          fac.push(-1, -1);
        }
      }
    }
    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('facade', new THREE.Float32BufferAttribute(fac, 2));
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, buildingMaterial());
      m.frustumCulled = false;
      group.add(m);
    }
  }

  // --- trees in mapped woods
  const lc = vt.layers.landcover;
  if (lc) {
    const spots: number[] = [];
    const ext = lc.extent;
    const metresPerUnit = (40075016 * Math.cos(cLat * D)) / 2 ** Z / ext;
    for (let i = 0; i < lc.length && spots.length < MAX_TREES * 3; i++) {
      const f = lc.feature(i);
      if (f.type !== 3 || f.properties.class !== 'wood') continue;
      for (const poly of polygons(f.loadGeometry())) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of poly.outer) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
        minX = Math.max(0, minX); minY = Math.max(0, minY); maxX = Math.min(ext, maxX); maxY = Math.min(ext, maxY);
        const areaM2 = Math.abs(ringArea(poly.outer)) * metresPerUnit * metresPerUnit;
        const n = Math.min(MAX_TREES, Math.round(areaM2 / 160));
        for (let k = 0; k < n * 2 && spots.length < MAX_TREES * 3; k++) {
          const px = minX + hash(i * 131 + k * 7.1) * (maxX - minX), py = minY + hash(i * 71 + k * 3.3 + 0.5) * (maxY - minY);
          if (!insideRing(px, py, poly.outer) || poly.holes.some((h) => insideRing(px, py, h))) continue;
          const gz = ground(px, py, ext);
          if (gz < 0.5) continue;
          spots.push(px, py, gz);
        }
      }
    }
    const count = spots.length / 3;
    if (count) {
      // Two shapes: conifers and round broadleaf crowns.
      const trunk = new THREE.CylinderGeometry(0.05, 0.07, 0.3, 5).translate(0, 0.15, 0);
      const shapes = [
        mergeTree(trunk, new THREE.ConeGeometry(0.34, 0.85, 7).translate(0, 0.62, 0)),
        mergeTree(trunk, new THREE.IcosahedronGeometry(0.36, 0).scale(1, 0.85, 1).translate(0, 0.62, 0)),
      ].map((g) => g.rotateX(Math.PI / 2)); // y-up model -> z-up local frame
      const kinds = Array.from({ length: count }, (_, k) => (hash(k * 2.3 + x) < 0.55 ? 0 : 1));
      const meshes = shapes.map((g, s) => new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }), kinds.filter((v) => v === s).length));
      const next = [0, 0];
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      const tint = new THREE.Color();
      for (let k = 0; k < count; k++) {
        const ll = toLatLon(spots[k * 3], spots[k * 3 + 1], ext);
        const v: number[] = [];
        local(ll[0], ll[1], spots[k * 3 + 2] - 0.5, v);
        const hgtM = 9 + hash(k * 1.7) * 16;
        p.set(v[0], v[1], v[2]);
        q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), hash(k) * Math.PI * 2);
        s.set(hgtM * (0.8 + 0.4 * hash(k * 3.1)), hgtM * (0.8 + 0.4 * hash(k * 5.3)), hgtM);
        const kind = kinds[k], j = next[kind]++;
        if (kind === 1) s.multiplyScalar(0.75);
        meshes[kind].setMatrixAt(j, mtx.compose(p, q, s));
        meshes[kind].setColorAt(j, tint.setHSL(0.25 + 0.08 * hash(k * 9.7), 0.28 + 0.18 * hash(k * 2.9), 0.08 + 0.08 * hash(k * 4.1)));
      }
      for (const mesh of meshes) {
        mesh.frustumCulled = false;
        group.add(mesh);
      }
    }
  }
  return group;
}

/** Trunk (brown) + crown (white, tinted per instance) as one geometry with vertex colours. */
function mergeTree(trunk: THREE.BufferGeometry, crown: THREE.BufferGeometry) {
  const parts = [trunk.toNonIndexed(), crown.toNonIndexed()];
  const colours = [new THREE.Color(0x5a4636).multiplyScalar(0.5), new THREE.Color(1, 1, 1)];
  const pos: number[] = [], nrm: number[] = [], col: number[] = [];
  parts.forEach((g, i) => {
    g.computeVertexNormals();
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
    for (let k = 0; k < g.attributes.position.count; k++) col.push(colours[i].r, colours[i].g, colours[i].b);
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}

export function createDetail(parent: THREE.Object3D, ellipsoid: Ellipsoid, url: string) {
  const cache = new Map<string, { group: THREE.Group; used: number }>();
  const pending = new Set<string>();
  let frame = 0;
  return {
    /** Keep tiles around the look point built and shown while close to the ground. */
    update(lookLat: number, lookLon: number, h: number, on: boolean) {
      frame++;
      const near = on && h < 6000;
      const want = new Set<string>();
      if (near) {
        const cx = tileX(lookLon), cy = tileY(lookLat);
        const r = h < 2500 ? 1 : 0;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) want.add(`${cx + dx}/${cy + dy}`);
      }
      for (const [k, e] of cache) {
        e.group.visible = want.has(k);
        if (want.has(k)) e.used = frame;
      }
      for (const k of want) {
        if (cache.has(k) || pending.has(k) || pending.size >= 3) continue;
        pending.add(k);
        const [x, y] = k.split('/').map(Number);
        buildTile(x, y, url, ellipsoid).then((group) => {
          cache.set(k, { group, used: frame });
          parent.add(group);
        }).catch((e) => console.warn('detail tile failed', k, e)).finally(() => pending.delete(k));
      }
      // Keep the most recent ~16 tiles.
      if (cache.size > 16) {
        const old = [...cache.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, cache.size - 16);
        for (const [k, e] of old) {
          parent.remove(e.group);
          e.group.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose?.(); });
          cache.delete(k);
        }
      }
    },
    get count() { return cache.size; },
  };
}
