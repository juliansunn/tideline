// The rules of the example game: pop as many balloons as you can in a minute.
// No React in here, so tests can play it (tests/gamePlugins.test.ts).

import * as THREE from 'three';
import type { GameWorld } from '../api';

const COLOURS = [0xff4f6d, 0xffc21a, 0x59d0ff, 0x8be04e];
/** How close (m) pops one, how high they float over the ground (m), and how far apart they are (m). */
const REACH = 40, HIGH = 110, GAP = 280;

export class BalloonGame {
  popped = 0;
  left = 60;
  onPop: (() => void) | null = null;
  private balloon: THREE.Mesh;
  private at = { lon: 0, lat: 0 };
  private undo: (() => void)[];

  constructor(private world: GameWorld) {
    this.balloon = new THREE.Mesh(new THREE.SphereGeometry(12, 24, 16), world.glow(COLOURS[0]));
    this.next();
    this.undo = [world.add(this.balloon), world.onFrame((dt) => this.update(dt))];
  }

  /** Before another go. (Leaving the game does this by itself.) */
  dispose() { for (const off of this.undo) off(); }

  get over() { return this.left <= 0; }

  /** Float one ahead of the craft, a little to one side. */
  private next() {
    const p = this.world.plane.where(), a = p.heading + (Math.random() - 0.5) * 0.9;
    // Heading 0 is north, which is -z.
    this.at = this.world.toLonLat(p.x - Math.sin(a) * GAP, p.z - Math.cos(a) * GAP);
    (this.balloon.material as THREE.RawShaderMaterial).uniforms.uTint.value.set(COLOURS[this.popped % COLOURS.length]);
  }

  private update(dt: number) {
    const { plane } = this.world;
    this.left = Math.max(0, this.left - dt);
    this.balloon.visible = !this.over;
    if (this.over) return;
    // It's kept in lon and lat: x and z change when the world re-centres.
    const p = plane.where(), { x, z } = this.world.toLocal(this.at.lon, this.at.lat);
    const y = plane.surface(x, z).h + HIGH, away = Math.hypot(x - p.x, z - p.z);
    this.balloon.position.set(x, y, z);
    if (plane.easy) plane.easy.aim = { x, y, z }; // hands off, it flies there by itself
    if (away < REACH) {
      this.popped++;
      this.onPop?.();
      this.next();
    } else if (away > GAP * 2) this.next(); // flown past it
  }
}
