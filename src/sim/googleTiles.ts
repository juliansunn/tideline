// Google Photorealistic 3D Tiles as an opt-in close-up layer (what
// god's-eye-view shows through Cesium), drawn into our own scene with
// 3d-tiles-renderer. Opt in with ?tiles=google (or localStorage tl-tiles=google)
// and a Maps Tiles API key: NEXT_PUBLIC_GOOGLE_MAPS_KEY, localStorage
// tl-google-key or ?gkey=. Google's terms apply (billing, attribution shown,
// no caching beyond the session).
//
// Placement: the tileset is in ECEF; each frame it's re-expressed in the
// local frame around the eye (an east-north-up frame there, x east, y up ×
// exaggeration, z south), so its curvature matches the scene's (which drops
// with distance from the eye). Heights are ellipsoidal: the offset to our
// ground (the geoid there, plus any datum difference) is measured by casting
// rays at the mesh near the target and comparing with the terrain under it.
// Below the water line the mesh is cut away, so our sea and waves show.

import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin, GoogleCloudAuthPlugin, TileCompressionPlugin } from '3d-tiles-renderer/plugins';
import type { Scene } from './scene';
import { RING_MAP_GLSL } from './groundMap';

const D = Math.PI / 180;
const R_DROP = 2 * 6371000;

/** The key, when Google tiles are wanted and one is set; else null. */
export function googleTilesKey(): string | null {
  if (typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  let mode: string | null = q.get('tiles'), key: string | null = q.get('gkey');
  try {
    mode ??= localStorage.getItem('tl-tiles');
    if (key) localStorage.setItem('tl-google-key', key);
    key ??= localStorage.getItem('tl-google-key');
  } catch { /* storage blocked */ }
  key ??= process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY ?? null;
  return mode === 'google' && key ? key : null;
}

/** WGS84 metres per degree of longitude and latitude at a latitude (degrees). */
export function metresPerDegree(lat: number): [number, number] {
  const a = 6378137, e2 = 6.69437999014e-3, s = Math.sin(lat * D);
  const w = Math.sqrt(1 - e2 * s * s);
  return [((Math.PI / 180) * a * Math.cos(lat * D)) / w, ((Math.PI / 180) * a * (1 - e2)) / (w * w * w)];
}

/** ECEF (the tileset's frame) → local: an east-north-up frame at (lon, lat)
 *  put at local (x0, z0), x east, z south, up × exag after taking off the
 *  ellipsoid height of our zero (off); horizontal scale matched to the local
 *  frame's metres per degree. */
export function ecefToLocal(enuAt: (lat: number, lon: number, target: THREE.Matrix4) => THREE.Matrix4, lon: number, lat: number,
  x0: number, z0: number, scale: { x: number; y: number }, exag: number, off: number, target = new THREE.Matrix4()) {
  const enu = enuAt(lat * D, lon * D, new THREE.Matrix4());
  const [mx, my] = metresPerDegree(lat);
  const kx = scale.x / mx, ky = scale.y / my;
  return target.set(
    kx, 0, 0, x0,
    0, 0, exag, -off * exag,
    0, -ky, 0, z0,
    0, 0, 0, 1,
  ).multiply(enu.invert());
}

export class GoogleTiles {
  readonly tiles: TilesRenderer;
  /** Ellipsoid height of our height zero here (m); null until measured. */
  private offset: number | null = null;
  private samples: number[] = [];
  private lastProbe = 0;
  private ray = new THREE.Raycaster();
  private credit: HTMLDivElement;
  private lastCredit = 0;
  /** Shared with every tile material's patch. */
  private u = { uTlLevel: { value: 0 }, uTlExag: { value: 1 }, uTlLight: { value: 1 } };

  /** Called once if the tileset can't be had (bad key, API not enabled, quota): the caller falls back. */
  onFail: ((why: string) => void) | null = null;
  failed = false;

  constructor(private scene: Scene, key: string) {
    const tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken: key, autoRefreshToken: true }));
    const draco = new DRACOLoader().setDecoderPath('/draco/');
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
    tiles.registerPlugin(new TileCompressionPlugin());
    tiles.group.matrixAutoUpdate = false;
    tiles.group.visible = false; // until the heights are measured
    tiles.addEventListener('load-model', (e: { scene: THREE.Object3D }) => e.scene.traverse((o) => this.patch(o)));
    tiles.addEventListener('load-error', (e: { tile: unknown; error: Error }) => {
      if (e.tile || this.failed) return; // a single tile: it retries / is skipped
      this.failed = true;
      console.warn('Google 3D Tiles unavailable:', e.error?.message);
      this.credit.textContent = 'Google 3D Tiles unavailable (check the key and that the Map Tiles API is enabled)';
      setTimeout(() => this.credit.remove(), 8000);
      this.onFail?.(e.error?.message ?? 'failed');
    });
    tiles.setCamera(scene.viewCamera);
    this.tiles = tiles;
    scene.layers.add(tiles.group);
    // Attribution (required): Google's logo text and the data providers in view.
    this.credit = document.createElement('div');
    Object.assign(this.credit.style, {
      position: 'absolute', left: '12px', bottom: '64px', zIndex: '5', pointerEvents: 'none',
      font: '11px/1.3 system-ui, sans-serif', color: '#fff', textShadow: '0 0 3px #000', maxWidth: '60%',
    });
    (scene.canvas.parentElement ?? document.body).appendChild(this.credit);
  }

  /** Cut below the water line, follow the scene's light, and win depth ties with our terrain. */
  private patch(o: THREE.Object3D) {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const mat of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.Material[]) {
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -2;
      mat.polygonOffsetUnits = -4;
      const s = this.scene.shared;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, this.u, { uFogColor: s.uFogColor, uFogNear: s.uFogNear, uFogFar: s.uFogFar,
          uRingMap: s.uRingMap ?? { value: null }, uRMap: s.uRMap ?? { value: new THREE.Vector3(0, 0, 1) }, uROn: s.uROn ?? { value: 0 }, uRSize: s.uRSize ?? { value: 2 } });
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vTlW;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvTlW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', `#include <common>
varying vec3 vTlW;
uniform float uTlLevel;
uniform float uTlExag;
uniform float uTlLight;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
${RING_MAP_GLSL}`)
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
{ vec2 d = vTlW.xz - cameraPosition.xz;
  // Over our sea, clear all of Google's (lumpy) water; on land only what's below the tide.
  float tlCut = (mapRings(vTlW.xz, 1.0e4) < uTlLevel + 0.4 ? uTlLevel + 2.2 : uTlLevel + 0.6) * uTlExag;
  if (vTlW.y < tlCut - dot(d, d) / ${R_DROP.toFixed(1)}) discard; }`)
          .replace(/}\s*$/, `  gl_FragColor.rgb *= uTlLight;
  float tlD = max(length(vTlW - cameraPosition) - uFogNear, 0.0);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, (1.0 - exp(-1.1 * min(tlD, 12000.0) / uFogFar)) * 0.9);
}`);
      };
      mat.needsUpdate = true;
    }
  }

  /** Before each render: place the tileset around the eye, measure heights, stream tiles. */
  update() {
    const s = this.scene, far = s.farField;
    if (!far || this.failed) return;
    const cam = s.viewCamera;
    const eye = cam.position;
    const [lon, lat] = far.lonLat(eye.x, eye.z);
    const ex = s.exag;
    const ell = this.tiles.ellipsoid;
    ecefToLocal((la, lo, m) => ell.getEastNorthUpFrame(la, lo, 0, m), lon, lat, eye.x, eye.z, far.scale, ex, this.offset ?? 0, this.tiles.group.matrix);
    this.tiles.group.updateMatrixWorld(true);
    this.u.uTlLevel.value = s.level;
    this.u.uTlExag.value = ex;
    this.u.uTlLight.value = 1 - 0.85 * (s.shared.uNight.value as number);
    this.tiles.setResolutionFromRenderer(cam, s.renderer);
    cam.updateMatrixWorld();
    this.tiles.update();
    const now = performance.now();
    if (now - this.lastProbe > 700) { this.lastProbe = now; this.probe(); }
    if (now - this.lastCredit > 2000) {
      this.lastCredit = now;
      const a = this.tiles.getAttributions().filter((x) => x.type === 'string').map((x) => String(x.value)).join(' · ');
      this.credit.textContent = `Google${a ? ' · ' + a : ''}`;
    }
  }

  /** Mesh height vs our ground around the target: the lowest hit of a few
   *  rays (ground, not roofs or trees), on land a little above the sea. */
  private probe() {
    const s = this.scene, t = s.camera.target, ex = s.exag;
    const off = this.offset ?? 0;
    let best: number | null = null, g0: number | null = null;
    for (const [dx, dz] of [[0, 0], [25, 0], [-25, 0], [0, 25], [0, -25], [18, 18], [-18, -18]]) {
      const x = t[0] + dx, z = t[2] + dz;
      const g = s.groundAt(x, z);
      if (g == null || g < 2) continue;
      this.ray.set(new THREE.Vector3(x, 20000, z), new THREE.Vector3(0, -1, 0));
      const hit = this.ray.intersectObject(this.tiles.group, true)[0];
      if (!hit) continue;
      // Local y back to an ellipsoid height (undo the drop: rays are cast at the eye's ENU frame).
      const d2 = (x - s.viewCamera.position.x) ** 2 + (z - s.viewCamera.position.z) ** 2;
      const h = (hit.point.y + d2 / R_DROP) / ex + off;
      const diff = h - g;
      if (best == null || diff < best) { best = diff; g0 = g; }
    }
    if (best == null || g0 == null) return;
    this.samples.push(best);
    if (this.samples.length > 15) this.samples.shift();
    const sorted = [...this.samples].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    this.offset = this.offset == null ? med : this.offset + (med - this.offset) * 0.3;
    if (this.samples.length >= 3) this.tiles.group.visible = true;
  }

  dispose() {
    this.scene.layers.remove(this.tiles.group);
    this.tiles.dispose();
    this.credit.remove();
  }
}
