'use client';

import { useEffect, useRef, useState } from 'react';
import type { GroundRide, RideKind, RideState } from '@/sim/groundRide';

const WHERE: Record<RideState['on'], string> = { road: 'on the road', ground: 'off the road', bridge: 'on a bridge', pier: 'on the wharf', water: 'under way', aground: 'aground' };

/** Speed, depth, keys and a touch stick while driving or boating (prototype). */
export function RideHud({ ride, onSwitch }: { ride: GroundRide; onSwitch: (k: RideKind) => void }) {
  const [f, setF] = useState(() => ride.state());
  useEffect(() => {
    const id = window.setInterval(() => setF(ride.state()), 120);
    return () => window.clearInterval(id);
  }, [ride]);
  const stick = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState<[number, number]>([0, 0]);
  const move = (e: React.PointerEvent) => {
    const r = stick.current!.getBoundingClientRect(), at = (v: number, lo: number, size: number) => Math.max(-1, Math.min(1, ((v - lo) / size) * 2 - 1));
    const x = at(e.clientX, r.left, r.width), y = at(e.clientY, r.top, r.height);
    setKnob([x, y]);
    ride.stick = { steer: x, throttle: -y };
  };
  const release = () => { setKnob([0, 0]); ride.stick = { steer: 0, throttle: 0 }; };
  const boat = f.kind === 'boat';
  const status = f.phase === 'looking' ? (boat ? 'LOOKING FOR WATER…' : 'LOOKING FOR A ROAD…')
    : f.phase === 'none' ? (boat ? 'NO WATER DEEP ENOUGH NEAR HERE' : 'NO ROAD NEAR HERE')
    : f.sunk ? 'SPLASH! Back to the road…' : f.on === 'aground' ? 'AGROUND · back off with S' : null;
  return (
    <div className="flight-hud" role="region" aria-label={boat ? 'Boat' : 'Car'}>
      <div className="flight-inst">
        <div className="fly-mode" role="group" aria-label="Ride">
          <button type="button" aria-pressed={!boat} onClick={() => onSwitch('car')}>Car</button>
          <button type="button" aria-pressed={boat} onClick={() => onSwitch('boat')}>Boat</button>
        </div>
        <button type="button" className="ride view" title="Change view (C)" onClick={() => { ride.view = ride.view === 'chase' ? 'driver' : 'chase'; }}>{f.view === 'chase' ? (boat ? 'Helm' : 'Driver’s view') : 'Outside'}<small><kbd>C</kbd></small></button>
        <button type="button" className="ride view" title={boat ? 'Back to open water (X)' : 'Back to the nearest road (X)'} onClick={() => ride.rescue()}>Reset<small><kbd>X</kbd></small></button>
        <div><span>{Math.round(boat ? f.knots : f.mph)}</span><small>{boat ? 'kt' : 'mph'}</small></div>
        {boat && <div><span>{f.depthFt === null ? '–' : Math.round(f.depthFt)}</span><small>ft deep</small></div>}
        <div><small>{f.phase === 'riding' ? WHERE[f.on] : ' '}</small></div>
      </div>
      {status && <div className={`flight-status${f.sunk || f.on === 'aground' ? ' bad' : ''}`}>{status}</div>}
      <div className="flight-keys">
        <kbd>W</kbd>/<kbd>S</kbd> {boat ? 'ahead/astern' : 'go/brake and reverse'} · <kbd>A</kbd>/<kbd>D</kbd> steer{!boat && <> · <kbd>Space</kbd> handbrake</>} · drag to look around · scroll to move the camera · <kbd>Esc</kbd> stop
      </div>
      <div className="flight-touch">
        <div className="stick" ref={stick} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); move(e); }} onPointerMove={(e) => e.buttons && move(e)} onPointerUp={release} onPointerCancel={release}>
          <b style={{ transform: `translate(${knob[0] * 34}px, ${knob[1] * 34}px)` }} />
        </div>
      </div>
    </div>
  );
}
