import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { FarShadow, SunShadow } from '../src/sim/shadows';
import { BOAT_TYPES, BoatFleet, LODS, boatDetail, boatForAis, boatGeometry, boatLook, pickLod, type BoatInstance, type BoatModels } from '../src/sim/boats/models';

describe('pickLod', () => {
  it('goes coarser as a boat shrinks on screen', () => {
    expect(pickLod(400, -1)).toBe(0);
    expect(pickLod(100, -1)).toBe(1);
    expect(pickLod(30, -1)).toBe(2);
    expect(pickLod(3, -1)).toBe(3);
  });
  it('holds a level near its threshold (no flicker)', () => {
    expect(pickLod(210, 0)).toBe(0); // just under 220, was finest: stays
    expect(pickLod(230, 1)).toBe(1); // just over, was coarser: waits
    expect(pickLod(260, 1)).toBe(0);
  });
  it('switches nearer at lower detail', () => {
    expect(pickLod(300, -1, 1)).toBe(0);
    expect(pickLod(300, -1, 0.5)).toBe(1);
    expect(boatDetail(0)).toBe(1);
    expect(boatDetail(9)).toBeLessThan(boatDetail(6));
    expect(boatDetail(9)).toBeGreaterThan(0);
  });
});

describe('boatLook', () => {
  it('is the same for a seed and varies between seeds', () => {
    expect(boatLook('sail', 42)).toEqual(boatLook('sail', 42));
    const hulls = new Set(Array.from({ length: 200 }, (_, i) => boatLook('sail', i).hull.map((c) => c.toFixed(2)).join()));
    expect(hulls.size).toBeGreaterThan(20);
    const accents = new Set(Array.from({ length: 200 }, (_, i) => boatLook('sail', i).accent.join()));
    expect(accents.size).toBeGreaterThan(3);
  });
  it('keeps proportions close to the model', () => {
    for (const t of BOAT_TYPES) for (let s = 0; s < 100; s++) {
      const l = boatLook(t, s * 7919);
      expect(l.beam).toBeGreaterThanOrEqual(0.9); expect(l.beam).toBeLessThanOrEqual(1.1);
      expect(l.height).toBeGreaterThanOrEqual(0.94); expect(l.height).toBeLessThanOrEqual(1.06);
      for (const c of [...l.hull, ...l.accent]) { expect(c).toBeGreaterThanOrEqual(0); expect(c).toBeLessThanOrEqual(1); }
    }
  });
  it('mostly white yachts', () => {
    const white = Array.from({ length: 1000 }, (_, i) => boatLook('motor', i)).filter((l) => l.hull[2] > 0.8).length;
    expect(white).toBeGreaterThan(600);
  });
});

describe('boatForAis', () => {
  it('maps AIS ship types and lengths to models', () => {
    expect(boatForAis(30, 18)).toBe('fishing');
    expect(boatForAis(52, 28)).toBe('tug');
    expect(boatForAis(36, 11)).toBe('sail');
    expect(boatForAis(37, 7)).toBe('runabout');
    expect(boatForAis(37, 14)).toBe('motor');
    expect(boatForAis(60, 70)).toBe('ferry');
    expect(boatForAis(71, 300)).toBe('container');
    expect(boatForAis(84, 250)).toBe('tanker');
    expect(boatForAis(0, 0)).toBe('motor');
    expect(boatForAis(0, 200)).toBe('container');
  });
});

describe('boats.glb', () => {
  const glb = readFileSync('public/models/boats/boats.glb');
  const len = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + len).toString('utf8'));
  it('holds every type at every level, Draco-compressed and small', () => {
    const names = new Set(json.nodes.map((n: { name: string }) => n.name));
    for (const t of BOAT_TYPES) for (let l = 0; l < LODS; l++) expect(names.has(t + '_lod' + l)).toBe(true);
    expect(json.extensionsRequired).toContain('KHR_draco_mesh_compression');
    expect(glb.length).toBeLessThan(300_000);
  });
  it('has a mast material (kept a pixel wide far away)', () => {
    expect(json.materials.map((m: { name: string }) => m.name)).toContain('mast');
  });
});

/** Stand-in models: a box hull and a mast, at every level. */
function fakeModels(): BoatModels {
  const m: BoatModels = new Map();
  for (const t of BOAT_TYPES) m.set(t, Array.from({ length: LODS }, () => boatGeometry([
    { geo: new THREE.BoxGeometry(0.3, 0.1, 1), material: 'hull' },
    { geo: new THREE.CylinderGeometry(0.01, 0.01, 1).translate(0.05, 0.6, 0.1), material: 'mast' },
  ])));
  return m;
}

describe('boatGeometry', () => {
  it('marks mast vertices with their axis and radius, paints hulls', () => {
    const g = fakeModels().get('sail')![0];
    const mast = g.attributes.mast, paint = g.attributes.paint;
    expect(paint.getX(0)).toBe(1);
    expect(mast.getZ(0)).toBe(0);
    const last = mast.count - 1;
    expect(mast.getX(last)).toBeCloseTo(0.05, 3);
    expect(mast.getY(last)).toBeCloseTo(0.1, 3);
    expect(mast.getZ(last)).toBeCloseTo(0.01, 3);
  });
});

describe('BoatFleet', () => {
  const shared = { uEye: { value: new THREE.Vector3() } };
  const camera = (y: number) => {
    const c = new THREE.PerspectiveCamera(50, 1.5, 1, 100000);
    c.position.set(0, y, 0); c.lookAt(0, 0, -1000); c.updateMatrixWorld(); c.updateProjectionMatrix();
    return c;
  };
  const pxAngle = (50 * Math.PI) / 180 / 800;
  // A 2,000-boat marina: rows of slips running away from the camera.
  const marina: BoatInstance[] = Array.from({ length: 2000 }, (_, i) => ({
    x: ((i % 40) - 20) * 6, z: -20 - Math.floor(i / 40) * 15, heading: (i % 2) * Math.PI, length: 8 + (i % 7), type: BOAT_TYPES[i % 5], seed: i,
  }));

  it('draws near boats fine and far ones coarse, culls what is out of view', () => {
    const f = new BoatFleet(fakeModels(), shared);
    f.set([...marina, { x: 0, z: 5000, heading: 0, length: 10, type: 'sail', seed: 1 }]); // behind the camera
    const s = f.update(camera(15), pxAngle);
    expect(s.drawn).toBeLessThanOrEqual(2000);
    expect(s.drawn).toBeGreaterThan(1500);
    expect(s.lods[0]).toBeGreaterThan(0);
    expect(s.lods[3]).toBeGreaterThan(s.lods[0]);
    const meshes = f.children as THREE.InstancedMesh[];
    expect(meshes.reduce((a, m) => a + m.count, 0)).toBe(s.drawn);
  });
  it('submits only occupied model levels as boats enter and leave the view', () => {
    const f = new BoatFleet(fakeModels(), shared);
    const c = camera(10);
    const boat: BoatInstance = { x: 0, z: -50, heading: 0, length: 12, type: 'motor', seed: 3 };
    f.set([boat]);
    for (const z of [-50, 200, -2000]) {
      f.move([{ ...boat, z }]);
      const { drawn } = f.update(c, pxAngle);
      const visible = f.children.filter(m => m.visible);
      expect(visible.length).toBe(z > 0 ? 0 : 1);
      expect(visible.reduce((n, m) => n + (m as THREE.InstancedMesh).count, 0)).toBe(drawn);
    }
  });
  it('casts at instance coordinates and updates the near map for waves and travel', () => {
    const time = { value: 0 };
    const fleet = new BoatFleet(fakeModels(), { ...shared, uTime: time });
    const boat: BoatInstance = { x: 5000, z: -60, heading: 0, length: 12, type: 'motor', seed: 3 };
    const c = camera(10);
    c.position.x = boat.x;
    c.updateMatrixWorld();
    fleet.set([boat]);
    fleet.update(c, pxAngle);
    const near = new SunShadow(2048), far = new FarShadow();
    const centre = new THREE.Vector3(boat.x, 0, boat.z);
    const sun = new THREE.Vector3(0, 0.8, 0.6);
    let submitted = 0;
    const renderer = {
      getRenderTarget: () => null, setRenderTarget() {}, clear() {},
      render(root: THREE.Group, cam: THREE.Camera) {
        root.traverseVisible(o => {
          if (!(o instanceof THREE.InstancedMesh) || !o.layers.test(cam.layers)) return;
          expect(o.material.colorWrite).toBe(false);
          expect(o.material.vertexShader).toBe(fleet.material.vertexShader);
          expect(o.material.uniforms.uTime).toBe(time);
          submitted += o.count;
        });
      },
    } as unknown as THREE.WebGLRenderer;
    near.place(centre, sun, 350);
    const draw = () => near.render(renderer, fleet, 0);
    expect(draw()).toBe(true);
    expect(submitted).toBe(1);
    expect(fleet.children.every(m => (m as THREE.Mesh).material === fleet.material)).toBe(true);
    expect(draw()).toBe(false);
    fleet.move([{ ...boat }]);
    fleet.update(c, pxAngle);
    time.value = 0.01;
    expect(draw()).toBe(false);
    time.value = 0.2;
    expect(draw()).toBe(true);
    fleet.move([{ ...boat, x: boat.x + 2 }]);
    fleet.update(c, pxAngle);
    expect(draw()).toBe(true);
    far.update(renderer, fleet, 0, centre, sun);
    expect(far.drawn).toBe(0);
    fleet.visible = false;
    expect(draw()).toBe(true);
    expect(near.drawn).toBe(0);
    fleet.visible = true;
    expect(draw()).toBe(true);
    near.place(new THREE.Vector3(), sun, 350);
    expect(draw()).toBe(true);
    expect(near.drawn).toBe(0);
    time.value++;
    expect(draw()).toBe(false);
    near.dispose();
    far.dispose();
    fleet.dispose();
  });
  it('puts boats at the water level and scales them by length', () => {
    const f = new BoatFleet(fakeModels(), shared);
    f.level = 1.5; f.exag = 2;
    f.set([{ x: 0, z: -50, heading: Math.PI / 2, length: 12, type: 'motor', seed: 3 }, { x: 5, z: -50, heading: 0, length: 12, type: 'motor', seed: 4, y: 0.2 }]);
    f.update(camera(10), pxAngle);
    const mesh = f.children.find((m) => (m as THREE.InstancedMesh).count > 0) as THREE.InstancedMesh;
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    mesh.getMatrixAt(0, m); m.decompose(p, q, s);
    expect(p.y).toBeCloseTo(3);
    expect(s.z).toBeCloseTo(12);
    // Heading π/2 (east): the bow (-z in the model) points to +x.
    expect(new THREE.Vector3(0, 0, -1).applyQuaternion(q).x).toBeCloseTo(1);
    mesh.getMatrixAt(1, m); m.decompose(p, q, s);
    expect(p.y).toBeCloseTo(0.4);
  });
  it('skips the work when nothing moved', () => {
    const f = new BoatFleet(fakeModels(), shared);
    f.set(marina);
    const c = camera(15);
    const a = f.update(c, pxAngle);
    expect(f.update(c, pxAngle)).toBe(a);
    f.detail = 0.5;
    const b = f.update(c, pxAngle);
    expect(b).not.toBe(a);
    expect(b.lods[0]).toBeLessThanOrEqual(a.lods[0]);
  });
});
