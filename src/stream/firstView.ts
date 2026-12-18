import * as THREE from 'three';
import { diag } from '../lib/diagnostics';
import { attachOrbit } from './previewOrbit';
import type { Scene } from '../sim/scene';
import { texelM, xOfLon, yOfLat } from '../sim/terrain/tiles';
import { buildingJob } from '../lib/areas';
import { staticTile } from './staticTiles';
import { surface } from './surface';
import { focusTile } from './tiles';
import { autoFrame } from '../sim/frame';
import { decodeTerrarium } from '../sim/terrain/decode';

// Interactive first pass. A single height field, with nested photo footprints
// in the same Web Mercator coordinates. The full simulation takes over the
// orbit when it can draw the target. Never use these heights for flood queries.
export class FirstView {
  private abort = new AbortController();
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private view = new THREE.PerspectiveCamera(45, 1, 1, 50000);
  private geometry = new THREE.PlaneGeometry(1, 1, 128, 128);
  private textures: THREE.Texture[] = [];
  private stop: () => void;
  private full?: Scene;
  private changed = false;
  private heights = false;
  private raf = 0;
  private orbit = { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0.42, distance: 2300 };
  private marks: Record<string, number> = { start: performance.now() };

  constructor(
    private canvas: HTMLCanvasElement,
    private lat: number,
    private lon: number,
  ) {
    const root = focusTile(lat, lon, 11);
    const mx = xOfLon(lon, 11),
      my = yOfLat(lat, 11);
    const cell = texelM(11, lat),
      width = cell * 256;
    const bitmap = async (url: string) => {
      const r = await staticTile(url, this.abort.signal, !buildingJob());
      if (!r) throw Error('tile unavailable');
      if (url === root.height) this.marks.heightFetch = r.ms;
      if (url === root.photo) this.marks.photoFetch = r.ms;
      return createImageBitmap(r.blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    };
    if (location.search.includes('debug')) Object.assign(window, { __first: this.marks });
    void bitmap(root.height)
      .then((img) => {
        if (this.abort.signal.aborted) return img.close();
        const h = decodeTerrarium(img);
        const ox = (mx - root.x) * width,
          oz = (my - root.y) * width;
        const pos = this.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          const u = pos.getX(i) + 0.5,
            v = 0.5 - pos.getY(i);
          const y = h[Math.min(255, Math.floor(v * 256)) * 256 + Math.min(255, Math.floor(u * 256))];
          pos.setXYZ(i, u * width - ox, Math.max(0, y), v * width - oz);
        }
        const c = this.orbit;
        if (!this.changed) c.yaw = autoFrame(h, 256, 256, [cell, cell], ox, oz).yaw;
        c.target[1] = Math.max(0, h[Math.floor(oz / cell) * 256 + Math.floor(ox / cell)]);
        this.marks.height = performance.now();
        this.heights = true;
        this.schedule();
      })
      .catch(() => {}); // full viewer remains available if this provider fails
    const material = surface(lat, lon);
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    for (const z of [11, 13, 12, 14, 15, 16]) {
      const tile = focusTile(lat, lon, z);
      void bitmap(tile.photo)
        .then((img) => {
          if (this.abort.signal.aborted) return img.close();
          const map = new THREE.Texture(img);
          this.textures.push(map);
          map.colorSpace = THREE.SRGBColorSpace;
          map.needsUpdate = true;
          material.uniforms['photo' + z].value = map;
          material.uniforms['area' + z].value.z = 1;
          this.marks['z' + z] = performance.now();
          this.schedule();
        })
        .catch(() => {});
    }
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(devicePixelRatio);
    this.scene.background = new THREE.Color(0xc6ddeb);
    // Kick off linking without polling its status. The preview may be
    // disposed before the driver finishes, especially on a quick remount.
    this.renderer.compile(this.scene, this.view);
    this.renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    this.stop = attachOrbit(
      {
        canvas,
        camera: this.orbit,
        explore: true,
        flying: false,
        maxDistance: 2500000,
        extent: [width, width],
        rayToPlane: (x, y, h) => {
          const ray = new THREE.Raycaster();
          ray.setFromCamera(new THREE.Vector2((2 * x) / innerWidth - 1, 1 - (2 * y) / innerHeight), this.view);
          const p = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -h), new THREE.Vector3());
          return p ? [p.x, p.z] : null;
        },
      },
      () => {
        this.changed = true;
        this.sync();
        this.schedule();
      },
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (this.full || e.metaKey || e.ctrlKey || !['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) return;
        const c = this.orbit;
        const dx = Number(e.code === 'KeyD') - Number(e.code === 'KeyA');
        const dz = Number(e.code === 'KeyS') - Number(e.code === 'KeyW');
        c.target[0] += (dx * Math.cos(c.yaw) + dz * Math.sin(c.yaw)) * c.distance * 0.025;
        c.target[2] += (dz * Math.cos(c.yaw) - dx * Math.sin(c.yaw)) * c.distance * 0.025;
        this.changed = true;
        this.schedule();
      },
      { signal: this.abort.signal },
    );
    window.addEventListener('resize', this.schedule, { signal: this.abort.signal });
  }

  connect(scene: Scene) {
    this.full = scene;
    if (!this.changed) this.orbit.yaw = scene.camera.yaw;
    this.sync();
    this.schedule();
  }
  private sync() {
    if (!this.full || !this.changed) return;
    const [x, z] = this.full.farField!.toLocal(this.lon, this.lat);
    const { target, yaw, pitch, distance } = this.orbit;
    Object.assign(this.full.camera, { yaw, pitch, distance, target: [x + target[0], target[1], z + target[2]] });
  }
  private schedule = () => {
    if (this.raf || !this.heights || this.abort.signal.aborted) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const { target, yaw, pitch, distance } = this.orbit;
      const w = this.canvas.clientWidth,
        h = this.canvas.clientHeight;
      if (!w || !h) return;
      if (
        this.canvas.width !== Math.floor(w * devicePixelRatio) ||
        this.canvas.height !== Math.floor(h * devicePixelRatio)
      )
        this.renderer.setSize(w, h, false);
      this.view.aspect = w / h;
      this.view.updateProjectionMatrix();
      const d = distance * Math.cos(pitch);
      this.view.position.set(
        target[0] + d * Math.sin(yaw),
        target[1] + distance * Math.sin(pitch),
        target[2] + d * Math.cos(yaw),
      );
      this.view.lookAt(...target);
      this.marks.draw ??= performance.now();
      this.renderer.render(this.scene, this.view);
      if (!this.marks.submit) diag.firstView();
      this.marks.submit ??= performance.now();
      this.marks.last = performance.now();
    });
  };
  dispose() {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    this.stop();
    cancelAnimationFrame(this.raf);
    for (const t of this.textures) {
      (t.image as ImageBitmap).close();
      t.dispose();
    }
    for (const m of this.scene.children) ((m as THREE.Mesh).material as THREE.Material).dispose();
    this.geometry.dispose();
    this.renderer.dispose();
    if (!this.canvas.isConnected) this.renderer.forceContextLoss();
  }
}
