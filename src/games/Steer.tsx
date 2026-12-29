'use client';

import { useEffect, useRef, useState } from 'react';
import type { Aircraft } from '@/sim/aircraft';

const soft = (v: number, dead: number, full: number) => Math.sign(v) * Math.max(0, Math.min(1, (Math.abs(v) - dead) / (full - dead)));

/** Fly towards the finger (or the mouse, held down): fills the screen, under the
 *  game's buttons, so put it first. The keys work without it. */
export function Steer({ plane }: { plane: Aircraft }) {
  const hold = useRef<number | null>(null);
  const [finger, setFinger] = useState<[number, number] | null>(null);
  const centre = () => {
    if (plane.easy) plane.easy.x = plane.easy.y = 0;
    plane.stick = { pitch: 0, roll: 0, yaw: 0 };
  };
  const steer = (e: React.PointerEvent) => {
    if (hold.current !== e.pointerId) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - r.left - r.width / 2) / (r.width / 2), dy = (r.top + r.height / 2 - e.clientY) / (r.height / 2);
    const x = soft(dx, 0.05, 0.6), y = soft(dy, plane.easy ? 0.35 : 0.08, 0.75);
    if (plane.easy) Object.assign(plane.easy, { x, y });
    else plane.stick = { pitch: y, roll: x, yaw: 0 };
    setFinger([e.clientX, e.clientY]);
  };
  const letGo = (e: React.PointerEvent) => {
    if (hold.current !== e.pointerId) return;
    hold.current = null;
    centre();
    setFinger(null);
  };
  // Taken away with a finger still down: let go for it.
  useEffect(() => () => { if (hold.current !== null) { hold.current = null; centre(); } }, [plane]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="st-steer" aria-hidden="true"
        onPointerDown={(e) => {
          if (hold.current !== null) return; // a second finger or a palm: ignored
          hold.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          steer(e);
        }}
        onPointerMove={steer} onPointerUp={letGo} onPointerCancel={letGo} onLostPointerCapture={letGo}
        onContextMenu={(e) => e.preventDefault()} />
      {finger && <i className="st-finger" style={{ left: finger[0], top: finger[1] }} />}
    </>
  );
}
