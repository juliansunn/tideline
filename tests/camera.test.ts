import { describe, expect, test } from 'vitest';
import { CameraRig, type CameraMove } from '../src/sim/camera';
import { Jobs } from '../src/sim/jobs';
import type { OrbitCamera, Scene } from '../src/sim/scene';

// The rig only needs the camera, the drawn pose and a lon/lat frame.
function fakeScene() {
  const scene = {
    camera: { target: [0, 0, 0], yaw: 0, pitch: 0.3, distance: 1000 } as OrbitCamera,
    pose: null as OrbitCamera | null,
    // 1 degree = 1000 m, so lon/lat round-trip exactly.
    farField: { lonLat: (x: number, z: number) => [x / 1000, -z / 1000], toLocal: (lon: number, lat: number) => [lon * 1000, -lat * 1000] },
  };
  return scene as unknown as Scene & typeof scene;
}

describe('camera rig', () => {
  test('taking over mid-glide carries on from the view as drawn', () => {
    const s = fakeScene(), rig = new CameraRig(s);
    rig.apply(0);
    rig.easeFromHere(1000);
    const t0 = performance.now();
    Object.assign(s.camera, { target: [5000, 450, 0], distance: 38, yaw: 3, pitch: 0.2 });
    rig.apply(t0 + 500);
    const drawn = structuredClone(s.pose!);
    rig.takeOver();
    rig.apply(t0 + 516);
    expect(s.pose).toEqual(drawn);
    expect(rig.easing).toBe(false);
  });

  test('an ease glides from the old view to the new one, then lets go', () => {
    const s = fakeScene(), rig = new CameraRig(s);
    rig.apply(0);
    rig.easeFromHere(1000);
    const t0 = performance.now();
    // A controller jumps the camera (e.g. take-off: 38 m behind a plane 5 km away).
    Object.assign(s.camera, { target: [5000, 450, 0], distance: 38, yaw: 3, pitch: 0.2 });
    rig.apply(t0);
    expect(s.pose!.target[0]).toBeCloseTo(0);
    expect(s.pose!.distance).toBeCloseTo(1000);
    rig.apply(t0 + 500);
    expect(s.pose!.target[0]).toBeCloseTo(2500, 0);
    // Distance blends on a log scale: the geometric mean halfway.
    expect(s.pose!.distance).toBeCloseTo(Math.sqrt(1000 * 38), 0);
    rig.apply(t0 + 1000);
    expect(s.pose!.target).toEqual([5000, 450, 0]);
    expect(s.pose!.distance).toBe(38);
  });

  test('moves step until done and stop when cancelled', () => {
    const s = fakeScene(), rig = new CameraRig(s);
    let steps = 0;
    const move: CameraMove = { step: () => ++steps < 3 };
    rig.start(move);
    rig.stepMove(0); rig.stepMove(16);
    expect(rig.moving).toBe(true);
    rig.stepMove(32);
    expect(rig.moving).toBe(false);
    rig.start({ step: () => true });
    rig.cancelMove();
    expect(rig.moving).toBe(false);
  });
});

describe('frame jobs', () => {
  test('one job per frame, the most overdue first', () => {
    const jobs = new Jobs(), ran: string[] = [];
    jobs.every(250, () => ran.push('a'), 0, 0);
    jobs.every(100, () => ran.push('b'), 0, 0.5);
    jobs.tick(10); // a is due (at 0); b not until 50
    expect(ran).toEqual(['a']);
    jobs.tick(60); // b due at 50
    expect(ran).toEqual(['a', 'b']);
    jobs.tick(300); // a due at 260, b at 160: b is more overdue, one per frame
    expect(ran).toEqual(['a', 'b', 'b']);
    jobs.tick(301);
    expect(ran).toEqual(['a', 'b', 'b', 'a']);
  });

  test('removing a job stops it', () => {
    const jobs = new Jobs();
    let n = 0;
    const off = jobs.every(10, () => n++, 0, 0);
    jobs.tick(0);
    off();
    jobs.tick(100);
    expect(n).toBe(1);
  });
});
