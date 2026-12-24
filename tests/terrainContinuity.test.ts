import { expect, test, vi } from 'vitest';
import { Vector2, Vector4 } from 'three';
import { EASE_LAYERS, HeightEase } from '../src/sim/heightEase';
import { GroundMap } from '../src/sim/groundMap';
import { FarField } from '../src/sim/farField';
import { Scene } from '../src/sim/scene';
import { ELEV_GRAD_FS, SOFT_ELEV_FS } from '../src/sim/shaders';

const W = 12, H = 6; // 4 × 2 texels a tile
const flat = (h: number) => new Float32Array(W * H).fill(h);
/** The heights with one window slot (row-major from the north-west) set. */
const withSlot = (base: Float32Array, slot: number, h: number) => base.map((v, i) => (Math.floor((i % W) / 4) + 3 * Math.floor(Math.floor(i / W) / 2) === slot ? h : v));

// --- a survey landing on ground already on screen ---

test('replaced heights carry on from what was drawn and settle on the survey exactly', () => {
  const ease = new HeightEase(W, H), old = flat(10), now = withSlot(old, 4, 16);
  const drawn = () => now[2 * W + 5] + ease.at(5, 2);
  ease.hold(4, old, now);
  expect(drawn()).toBeCloseTo(10);
  expect(ease.at(0, 0)).toBe(0); // the other tiles aren't touched
  let last = drawn(), worst = 0;
  for (let i = 0; i < 90; i++) {
    ease.step(1 / 90);
    worst = Math.max(worst, Math.abs(drawn() - last));
    last = drawn();
  }
  expect(worst).toBeLessThan(0.11); // 6 m over 90 frames; it was 6 m in one
  for (let i = 0; i < 2; i++) ease.step(1 / 90);
  expect(drawn()).toBe(16);
});

test('a second change mid-ease does not step either, and an untouched tile does not restart', () => {
  const ease = new HeightEase(W, H), a = flat(0), b = withSlot(a, 4, 8), c = withSlot(a, 4, -4);
  ease.hold(4, a, b);
  ease.step(0.5);
  const before = 8 + ease.at(5, 2);
  ease.hold(4, b, c);
  expect(-4 + ease.at(5, 2)).toBeCloseTo(before);
  ease.step(0.5);
  const mid = ease.at(5, 2);
  ease.hold(4, c, c);
  expect(ease.at(5, 2)).toBe(mid);
});

test('eases follow their tiles through a window shift and drop off its edge', () => {
  const ease = new HeightEase(W, H), old = flat(0);
  ease.hold(4, old, withSlot(old, 4, 5));
  ease.shift(1, 0); // the window moved a tile east: the centre tile is now the west one
  expect(ease.at(1, 2)).toBeCloseTo(-5);
  expect(ease.at(5, 2)).toBe(0);
  ease.shift(1, 0);
  expect(ease.at(1, 2)).toBe(0);
});

test('only changed layers upload, and the memory goes when the last ease ends', () => {
  const ease = new HeightEase(W, H), old = flat(0);
  const blank = ease.uniforms.uEase.value;
  ease.hold(0, old, old);
  expect(ease.uniforms.uEase.value).toBe(blank); // nothing changed: nothing allocated
  for (let i = 0; i < 9; i++) ease.hold(i, old, flat(3));
  const tex = ease.uniforms.uEase.value;
  expect(tex.image.depth).toBe(EASE_LAYERS);
  expect([...tex.layerUpdates]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 4) expect(ease.at(x, y)).toBe(-3); // surveys landing together all ease
  const disposed = vi.fn();
  tex.addEventListener('dispose', disposed);
  ease.step(1);
  expect(disposed).toHaveBeenCalledOnce();
  expect(ease.uniforms.uEase.value).toBe(blank);
  expect(ease.signature(20)).toBe('');
});

test('maps derived from the heights are redrawn where a tile eases, and once more when it settles', () => {
  const ease = new HeightEase(W, H), old = flat(0);
  expect(ease.takeChanged()).toBeNull();
  ease.hold(4, old, withSlot(old, 4, 5));
  expect(ease.takeChanged()).toEqual({ rect: { x0: 4, y0: 2, x1: 8, y1: 4 }, settled: false });
  ease.hold(5, old, withSlot(old, 5, 5));
  expect(ease.takeChanged()).toEqual({ rect: { x0: 4, y0: 2, x1: 12, y1: 4 }, settled: false });
  ease.step(1);
  expect(ease.takeChanged()).toEqual({ rect: { x0: 4, y0: 2, x1: 12, y1: 4 }, settled: true }); // the settled heights themselves
  expect(ease.takeChanged()).toBeNull();
});

test('the slopes and the smoothed seabed read the eased heights the mesh draws', () => {
  for (const fs of [ELEV_GRAD_FS, SOFT_ELEV_FS]) expect(fs).toMatch(/texelFetch\(uElev[^;]*easeAt\(/);
});

// --- the window moving on by a tile ---

const windowScene = (prog: number[]) => Object.assign(Object.create(Scene.prototype), {
  tileTarget: new Array(9).fill(1), tileProg: prog, tileLeaving: new Array(9).fill(false), tileD: new Array(9).fill(5000),
  ease: new HeightEase(W, H), ringMap: { invalidate: vi.fn() },
}) as unknown as Pick<Scene, 'setTileReady'> & { tileProg: number[]; ringMap: { invalidate: ReturnType<typeof vi.fn> } };

test('a prefetched tile grows out of the ring when the window reaches it', () => {
  const s = windowScene([1, 1, 1, 0.4, 1, 1, 1, 1, 1]);
  s.setTileReady(new Array(9).fill(1), true, [0, 1]); // one tile north: a new top row
  expect(s.tileProg).toEqual([0, 0, 0, 1, 1, 1, 0.4, 1, 1]);
  expect(s.ringMap.invalidate).toHaveBeenCalled();
});

test('the window waits for the tiles it leaves behind to fade, and lets them back if you turn round', () => {
  const s = Object.assign(windowScene(new Array(9).fill(1)), {
    tileLeaving: new Array(9).fill(false), nearOn: true, quadOn: false, far: { underReady: true }, uniforms: { uROn: { value: 1 } },
  }) as unknown as Pick<Scene, 'readyToShift' | 'setTileReady'> & { tileProg: number[]; tileLeaving: boolean[]; far: { underReady: boolean } };
  const leaving = () => s.tileLeaving.flatMap((l, i) => (l ? [i] : []));
  expect(s.readyToShift(0, 1)).toBe(false); // north: the south row goes
  expect(leaving()).toEqual([6, 7, 8]);
  expect(s.readyToShift(1, 0)).toBe(false); // east: the west column
  expect(leaving()).toEqual([0, 3, 6]);
  expect(s.readyToShift(0, 0)).toBe(true); // turned round
  expect(leaving()).toEqual([]);
  s.tileProg = [1, 1, 1, 1, 1, 1, 0, 0, 0];
  expect(s.readyToShift(0, 1)).toBe(true);
  s.setTileReady(new Array(9).fill(1), true, [0, 1]);
  expect(leaving()).toEqual([]);
  expect(s.tileProg).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1]);
  // Nothing waits when the camera is a whole tile out, or there is no ring to fade into.
  expect(s.readyToShift(2, 0)).toBe(true);
  s.far.underReady = false;
  expect(s.readyToShift(0, 1)).toBe(true);
});

test('a jump elsewhere shows what is loaded at once', () => {
  const s = windowScene(new Array(9).fill(1));
  s.setTileReady([1, 1, 1, 1, 1, 1, 1, 1, 0], true, [40, -7]);
  expect(s.tileProg).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0]);
});

test('a ground map drawn for the old window is redrawn on the very next update', () => {
  const render = vi.fn();
  const map = Object.assign(Object.create(GroundMap.prototype), {
    on: true, rt: {}, placed: [0, 0, 10], sig: 'a|0,0,10', frame: 0, version: 0,
    scene: { add: vi.fn() }, draw: { value: new Vector4() }, uniforms: { uGMap: { value: new Vector4() }, uGOn: { value: 1 } },
    renderer: { getRenderTarget: () => null, setRenderTarget: vi.fn(), render },
  }) as GroundMap;
  expect(map.update('b', [])).toBe(false); // odd frame: waits its turn
  map.invalidate();
  (map as unknown as { frame: number }).frame = 0;
  expect(map.update('b', [])).toBe(true);
});

test('a place keeps its ground cell when the window shifts', () => {
  const [w, h] = [1440, 960], cell = 12, extent = [cell * (w - 1), cell * (h - 1)];
  const far = Object.assign(Object.create(FarField.prototype), { origin: new Vector4(), scale: new Vector2() }) as FarField;
  const s = Object.assign(Object.create(Scene.prototype), { far, extent, width: w, height: h, uniforms: { uOceanOffset: { value: new Vector2() } } }) as Scene;
  const at = (i: number) => { s.setGeo([-122.1 + i * 0.06, 36.9, -121.92 + i * 0.06, 37.008]); return far.toLocal(-122.01, 36.95); };
  const a = at(0), b = at(1);
  // The heights slid by a tile of whole cells, 480 × 12 m, and so did the camera.
  expect(a[0] - b[0]).toBeCloseTo(480 * cell, 3);
  expect(b[1]).toBeCloseTo(a[1], 6);
  // Cell centres sit on the mesh's vertices: the first is half a cell in.
  s.setGeo([-122.1, 36.9, -121.92, 37.008]);
  expect(far.toLocal(-122.1 + 0.18 / w / 2, 37)[0]).toBeCloseTo(0, 3);
});

// --- an outer ring re-centring ---

test('a re-centred ring starts from what it drew before, its edge easing included', () => {
  const box = [-20, -20, 20, 20], half = 1 / 360; // one degree either side
  const ring = (h: number, cx: number, span: number) => ({
    shown: true, loaded: true, morph: 1, n: 1, grid: 101, box, elev: new Float32Array(256 * 256).fill(h),
    merc: [0.5 + cx - span, 0.5 - span, 0.5 + cx + span, 0.5 + span], prev: null as unknown, par: null as unknown,
  });
  const outer = ring(20, 0, 8 / 360), fine = { ...ring(100, 0, half), par: outer };
  const field = (r: object) => Object.assign(Object.create(FarField.prototype), { rise: 0, rings: [r, outer] }) as FarField;
  // Moved east by a seventh of its width, as z13 does.
  const moved = (morph: number) => ({ ...ring(100, (2 * half) / 7, half), par: outer, morph, prev: { elev: fine.elev, size: 256, merc: fine.merc } });
  const lons = Array.from({ length: 24 }, (_, i) => -0.6 + i * 0.07); // short of the trailing rim
  const was = lons.map((lon) => field(fine).heightAt(lon, 0)!);
  const start = lons.map((lon) => field(moved(0)).heightAt(lon, 0)!);
  start.forEach((h, i) => expect(Math.abs(h - was[i])).toBeLessThan(1.5));
  // And ends as the settled ring in its new place.
  const settled = { ...moved(1), prev: null };
  for (const lon of lons) expect(field(moved(1)).heightAt(lon, 0)).toBeCloseTo(field(settled).heightAt(lon, 0)!);
  // The new rim meets the outer mesh throughout.
  for (const k of [0, 0.3, 0.8]) expect(field(moved(k)).heightAt(1 + 2 / 7 - 0.005, 0)).toBeCloseTo(20);
});
