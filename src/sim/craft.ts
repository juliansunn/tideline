// The rides you can fly (scripts/build-player-craft.py builds their models in
// Blender): what each is like to fly, and its model as two geometries, the
// opaque body and see-through glass, with what animates tagged per vertex.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type CraftId = 'skylark' | 'pelican' | 'biplane' | 'swift' | 'saucer' | 'roc' | 'unicorn' | 'dragon' | 'chopper' | 'airtaxi';

export type CraftSpec = {
  id: CraftId;
  name: string;
  blurb: string;
  /** m/s: comfortable cruise, flat out, and the slowest it flies (0: hovers) */
  cruise: number;
  max: number;
  stall: number;
  /** Easy mode: steepest bank (rad) and climb (m/s) */
  bank: number;
  /** Easy: steepest climb angle, radians */
  gamma: number;
  climb: number;
  /** Real mode: roll and pitch rates at full stick (rad/s) */
  rollRate: number;
  pitchRate: number;
  /** can set down on water */
  water: boolean;
  /** always flown the easy way (the saucer hovers and slides) */
  arcade?: boolean;
  /** what moves: propellers, wings, a helicopter's rotors, an air taxi's lift rotors (they stop in cruise) */
  anim: 'prop' | 'jet' | 'saucer' | 'wings' | 'heli' | 'evtol';
  /** chase camera distance (m) */
  cam: number;
};

export const CRAFTS: CraftSpec[] = [
  { id: 'skylark', name: 'Skylark', blurb: 'Little high-wing plane. Easy and steady.', cruise: 55, max: 80, stall: 24, bank: 0.95, gamma: 0.2, climb: 8, rollRate: 0.75, pitchRate: 0.35, water: false, anim: 'prop', cam: 34 },
  { id: 'pelican', name: 'Pelican', blurb: 'Floatplane. Lands on lakes and the bay.', cruise: 50, max: 72, stall: 22, bank: 0.85, gamma: 0.18, climb: 7, rollRate: 0.65, pitchRate: 0.3, water: true, anim: 'prop', cam: 36 },
  { id: 'biplane', name: 'Biplane', blurb: 'Two wings, open cockpit, very nimble.', cruise: 45, max: 68, stall: 19, bank: 1.1, gamma: 0.27, climb: 9, rollRate: 1.3, pitchRate: 0.5, water: false, anim: 'prop', cam: 30 },
  { id: 'swift', name: 'Swift', blurb: 'Small jet. Fast: covers the coast in minutes.', cruise: 150, max: 290, stall: 55, bank: 1.05, gamma: 0.3, climb: 40, rollRate: 1.6, pitchRate: 0.45, water: false, anim: 'jet', cam: 42 },
  { id: 'saucer', name: 'Saucer', blurb: 'Flying saucer. Hovers, spins and zips.', cruise: 60, max: 220, stall: 0, bank: 0.3, gamma: 0.6, climb: 30, rollRate: 2, pitchRate: 1, water: true, arcade: true, anim: 'saucer', cam: 40 },
  { id: 'chopper', name: 'Chopper', blurb: 'Helicopter. Stops and hovers anywhere (H), flies low and slow.', cruise: 40, max: 70, stall: 0, bank: 0.45, gamma: 0.3, climb: 8, rollRate: 1, pitchRate: 0.5, water: true, arcade: true, anim: 'heli', cam: 30 },
  { id: 'airtaxi', name: 'Air Taxi', blurb: 'Electric air taxi. Hovers on its rotors, then cruises fast on its wing.', cruise: 60, max: 95, stall: 0, bank: 0.55, gamma: 0.25, climb: 8, rollRate: 1, pitchRate: 0.5, water: true, arcade: true, anim: 'evtol', cam: 34 },
  { id: 'roc', name: 'Eagle', blurb: 'A giant eagle. Soars and glides.', cruise: 28, max: 55, stall: 9, bank: 1, gamma: 0.32, climb: 7, rollRate: 1.1, pitchRate: 0.5, water: true, anim: 'wings', cam: 30 },
  { id: 'unicorn', name: 'Unicorn', blurb: 'A winged unicorn with a rainbow mane.', cruise: 32, max: 60, stall: 9, bank: 0.95, gamma: 0.32, climb: 8, rollRate: 1, pitchRate: 0.5, water: true, anim: 'wings', cam: 26 },
  { id: 'dragon', name: 'Dragon', blurb: 'A friendly dragon. Big wings, strong flaps.', cruise: 38, max: 75, stall: 11, bank: 0.95, gamma: 0.3, climb: 10, rollRate: 0.9, pitchRate: 0.45, water: true, anim: 'wings', cam: 38 },
];

export const craftSpec = (id: string): CraftSpec => CRAFTS.find((c) => c.id === id) ?? CRAFTS[0];

/** Per-vertex animation kinds (aKind). */
export const KIND = { none: 0, prop: 1, spin: 2, flapL: 3, flapR: 4, glow: 5, tail: 6, rotor: 7, trotor: 8 } as const;

export type CraftModel = {
  body: THREE.BufferGeometry;
  glass: THREE.BufferGeometry | null;
  /** metres from the model's origin down to its lowest point (wheels, floats, feet) */
  gear: number;
};

const cache = new Map<CraftId, Promise<CraftModel>>();
let loader: GLTFLoader | null = null;

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** A craft's model: the GLB's parts merged into one geometry (and one for the glass). */
export function loadCraft(id: CraftId): Promise<CraftModel> {
  let p = cache.get(id);
  if (!p) {
    p = (async () => {
      loader ??= new GLTFLoader();
      const gltf = await loader.loadAsync(`/models/player/${id}.glb`);
      gltf.scene.updateMatrixWorld(true);
      type Part = { g: THREE.BufferGeometry; col: THREE.Color; kind: number; glass: boolean; own?: THREE.Vector3 };
      const parts: Part[] = [];
      gltf.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const name = (Array.isArray(m.material) ? m.material[0] : m.material).name.split('.')[0];
        const [tag, hex = 'cccccc'] = name.split('_');
        const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrixWorld);
        for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
        const c = new THREE.Color(lin(parseInt(hex.slice(0, 2), 16) / 255), lin(parseInt(hex.slice(2, 4), 16) / 255), lin(parseInt(hex.slice(4, 6), 16) / 255));
        // rotor*: each spins about the vertical through its own centre (one material per rotor); trotor: a tail rotor, about the side axis.
        const kind = tag.startsWith('rotor') ? KIND.rotor : tag === 'trotor' ? KIND.trotor : tag === 'spinp' ? KIND.prop : tag === 'spinu' ? KIND.spin : tag === 'flapL' ? KIND.flapL : tag === 'flapR' ? KIND.flapR : tag === 'glow' ? KIND.glow : tag === 'tail' ? KIND.tail : KIND.none;
        let own: THREE.Vector3 | undefined;
        if (kind === KIND.rotor || kind === KIND.trotor) { g.computeBoundingBox(); own = g.boundingBox!.getCenter(new THREE.Vector3()); }
        parts.push({ g, col: c, kind, glass: tag === 'glass', own });
      });
      // Each animated kind turns about one point: the middle of its parts, or for wings, their root.
      const pivots = new Map<number, THREE.Vector3>();
      for (const kind of [KIND.prop, KIND.spin, KIND.flapL, KIND.flapR, KIND.tail]) {
        const box = new THREE.Box3();
        for (const p of parts) if (p.kind === kind) { p.g.computeBoundingBox(); box.union(p.g.boundingBox!); }
        if (box.isEmpty()) continue;
        const c = box.getCenter(new THREE.Vector3());
        if (kind === KIND.flapL) c.x = box.max.x;
        if (kind === KIND.flapR) c.x = box.min.x;
        if (kind === KIND.spin) c.x = c.z = 0;
        if (kind === KIND.tail) { c.x = 0; c.z = box.min.z; } // its front (forward is -z)
        pivots.set(kind, c);
      }
      const merge = (list: Part[]) => {
        if (!list.length) return null;
        const pos: number[] = [], nrm: number[] = [], col: number[] = [], kinds: number[] = [], piv: number[] = [];
        for (const p of list) {
          const P = p.g.attributes.position.array as Float32Array, N = p.g.attributes.normal.array as Float32Array;
          const C = p.g.attributes.color as THREE.BufferAttribute | undefined; // painted per vertex (linear)
          const pv = p.own ?? pivots.get(p.kind) ?? new THREE.Vector3();
          for (let i = 0; i < P.length / 3; i++) {
            pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
            nrm.push(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
            if (C) col.push(p.col.r * C.getX(i), p.col.g * C.getY(i), p.col.b * C.getZ(i));
            else col.push(p.col.r, p.col.g, p.col.b);
            kinds.push(p.kind);
            piv.push(pv.x, pv.y, pv.z);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        g.setAttribute('aKind', new THREE.Float32BufferAttribute(kinds, 1));
        g.setAttribute('aPivot', new THREE.Float32BufferAttribute(piv, 3));
        g.computeBoundingBox();
        return g;
      };
      const body = merge(parts.filter((p) => !p.glass))!;
      const glass = merge(parts.filter((p) => p.glass));
      return { body, glass, gear: -body.boundingBox!.min.y };
    })();
    p.catch(() => cache.delete(id));
    cache.set(id, p);
  }
  return p;
}
