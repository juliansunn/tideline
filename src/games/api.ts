// What a game gets to work with. A game is a React component given a GameWorld:
// it flies the craft, hangs things in the air and runs code every frame through
// it. Whatever it did is undone when it's left, however it ends.
// How to make one: docs/build-a-game.md.

import type { ComponentType } from 'react';
import * as THREE from 'three';
import type { Aircraft, Spot } from '@/sim/aircraft';
import type { CraftId } from '@/sim/craft';
import type { Engine } from '@/sim/engine';
import { fair, glow, matte } from '@/sim/games/kit';
import { sunPosition, type Weather } from '@/sim/sky';

/** A game in the ★ Play menu. */
export type GameDef = {
  /** Its own name for saves: lower-case letters, digits and dashes. Don't change it later: scores are kept under it. */
  id: string;
  /** An emoji, its name, and a few words. */
  icon: string; name: string; what: string;
  /** The menu button, top and bottom (CSS colours; the text on it is dark). */
  colours: [string, string];
  /** The game itself, fetched when it's picked. */
  load: () => Promise<{ default: ComponentType<GameProps> }>;
};
export type GameProps = {
  world: GameWorld;
  /** Back to the menu. */
  onExit: () => void;
};

export type Flight = {
  craft?: CraftId;
  /** Steers itself towards plane.easy.aim, and can't crash: for small children, or to watch. */
  easy?: boolean;
  /** Every ride at the same speed, so the pick is only for looks. */
  fair?: boolean;
  /** Start here instead of where the camera looks. */
  at?: Spot;
};

/**
 * The world, on loan to a game.
 *
 * Positions: x (east) and z (south) are metres in the part of the world that's
 * loaded, y is the height as drawn. x and z of a place CHANGE when the world
 * re-centres under a long flight, so keep things in lon and lat, and turn them
 * into x and z each frame.
 */
export class GameWorld {
  private offs = new Set<() => void>();
  private closed = false;
  private restore: () => void;

  /**
   * @param plane the craft: where() it is, surface(x, z) under it, solids, stick, boost, onCrash...
   * @param engine everything else. Not a stable interface: prefer the methods here.
   */
  constructor(readonly id: string, readonly plane: Aircraft, readonly engine: Engine,
    private o: { where: () => [number, number]; alive?: () => boolean; onError?: (e: unknown) => void }) {
    // A sunny day to play in, and afterwards the time, weather, ride and view there were.
    const was = { t: engine.t, mode: engine.mode, weather: engine.sim.weather, craft: plane.craft, view: plane.view };
    engine.setTime(daylight(engine.t, ...o.where()));
    engine.setSimWeather({ cloud: 0.15, rainMm: 0, windMs: 3, visKm: 40 });
    plane.view = 'chase';
    this.restore = () => {
      plane.stop();
      plane.endGame();
      plane.setCraft(was.craft);
      plane.view = was.view;
      engine.setSim({ weather: was.weather });
      if (was.mode === 'live') engine.goLive();
      else {
        engine.setTime(was.t);
        if (was.mode === 'playing') engine.togglePlay();
      }
    };
  }

  /** Where the camera looks, and which way (radians; 0 is north, counting anticlockwise). */
  here(): { lon: number; lat: number; heading: number } {
    const c = this.engine.scene.camera, { lon, lat } = this.toLonLat(c.target[0], c.target[2]);
    return { lon, lat, heading: c.yaw };
  }

  toLocal(lon: number, lat: number) {
    const [x, z] = this.engine.scene.farField!.toLocal(lon, lat);
    return { x, z };
  }

  toLonLat(x: number, z: number) {
    const [lon, lat] = this.engine.scene.farField!.lonLat(x, z);
    return { lon, lat };
  }

  /** Take off, or carry on under different rules. */
  fly(f: Flight = {}) {
    if (this.closed) return;
    const p = this.plane;
    if (f.easy) p.easy ??= { x: 0, y: 0, aim: null };
    else if (p.easy) p.endEasy();
    p.tune = f.fair ? fair : null;
    p.setCraft(f.craft ?? p.craft);
    if (!p.active) p.start();
    if (f.at) p.place(f.at);
  }

  /** Change the weather: any of cloud and humidityPct, rainMm, windMs, windFrom, visKm. */
  weather(w: Partial<Weather>) {
    if (!this.closed) this.engine.setSimWeather(w);
  }

  /** Put something in the world. Returns how to take it out (and free its geometry and materials) early. */
  add(object: THREE.Object3D): () => void {
    if (this.closed) { free(object); return () => {}; }
    const scene = this.engine.scene;
    object.traverse((o) => { o.frustumCulled = false; });
    scene.layers.add(object);
    scene.warm?.(object); // (test scenes have none)
    return this.until(() => { scene.layers.remove(object); free(object); });
  }

  /** Run fn every frame, after the craft has moved; dt is in seconds. Returns how to stop it.
   *  If it throws, the game is stopped, not the world. */
  onFrame(fn: (dt: number) => void): () => void {
    if (this.closed) return () => {};
    const off = this.until(this.engine.addFrameHook((dt) => {
      if (this.closed) return;
      try { fn(dt); } catch (e) { off(); this.o.onError?.(e); }
    }));
    return off;
  }

  /** A material that glows: easy to see by day and night. Under 1, alpha lets the world show through. */
  glow(colour: number, alpha = 1) { return glow(this.engine.scene, colour, alpha); }
  /** A material lit by the sun, hazier far off. */
  matte(colour: number) { return matte(this.engine.scene, colour); }

  /** Remember something on this device (scores, say): one JSON value a game. */
  save(value: unknown) {
    try { localStorage.setItem(`tl-game-${this.id}`, JSON.stringify(value)); } catch {} // full or blocked: the game goes on
  }
  /** What was saved, or null. It may be from an older version of the game: check it. */
  load(): unknown {
    try { return JSON.parse(localStorage.getItem(`tl-game-${this.id}`) ?? 'null'); } catch { return null; }
  }

  /** Everything back as it was. Called for the game when it's left. */
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const off of [...this.offs]) off();
    if (this.o.alive?.() ?? true) this.restore(); // else the world itself has gone
  }

  private until(undo: () => void) {
    const off = () => { if (this.offs.delete(off)) undo(); };
    this.offs.add(off);
    return off;
  }
}

function free(object: THREE.Object3D) {
  object.traverse((o) => {
    const { geometry, material } = o as Partial<THREE.Mesh>;
    geometry?.dispose();
    for (const m of [material ?? []].flat()) m.dispose();
  });
}

/** Sun height (degrees) that's bright enough to play in. */
const BRIGHT = 12;

/** The nearest bright moment: now if it's day, else when the sun is highest within half a day. */
function daylight(t: number, lat: number, lon: number) {
  const alt = (at: number) => sunPosition(at, lat, lon).alt;
  if (alt(t) >= BRIGHT) return t;
  let best = t;
  for (let h = -12; h <= 12; h += 0.5) if (alt(t + h * 3600) > alt(best)) best = t + h * 3600;
  return best;
}
