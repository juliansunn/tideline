'use client';

import { useEffect, useRef, useState } from 'react';
import type { Aircraft } from '@/sim/aircraft';
import { craftSpec, type CraftId } from '@/sim/craft';
import type { Engine } from '@/sim/engine';
import { sunPosition } from '@/sim/sky';
import { ROUND, StarTrail } from '@/sim/starTrail';
import { Chimes } from '@/lib/chimes';

/** The rides offered: few, and friendly. */
const RIDES: CraftId[] = ['unicorn', 'dragon', 'roc', 'saucer'];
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

/**
 * Star Trail (sim/starTrail.ts) for a small child: pick a picture, then touch
 * where you want to go, or use the arrow keys. Nothing on screen needs
 * reading. Leaving takes two steps, so a stray tap doesn't end the game.
 * Mounted while it's being played; puts the world back as it was after.
 */
export function StarTrailPlay({ engineRef, plane, where, onExit }: {
  engineRef: { current: Engine | null }; plane: Aircraft; where: () => [number, number]; onExit: () => void;
}) {
  const [picking, setPicking] = useState(true);
  const [started, setStarted] = useState(false);
  const [got, setGot] = useState(0);
  const [rounds, setRounds] = useState(0);
  const [party, setParty] = useState(false);
  const [hint, setHint] = useState<-1 | 0 | 1>(0);
  const [muted, setMuted] = useState(false);
  const [finger, setFinger] = useState<[number, number] | null>(null);
  const chimes = useRef<Chimes | null>(null);
  const trail = useRef<StarTrail | null>(null);
  const hold = useRef<number | null>(null);

  // A sunny day to play in, and afterwards the time, weather, ride and view there were.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const was = { t: engine.t, mode: engine.mode, weather: engine.sim.weather, craft: plane.craft, view: plane.view };
    engine.setTime(daylight(engine.t, ...where()));
    engine.setSimWeather({ cloud: 0.15, rainMm: 0, windMs: 3, visKm: 40 });
    plane.view = 'chase';
    return () => {
      if (engineRef.current !== engine) return; // the world has gone
      plane.setCraft(was.craft);
      plane.view = was.view;
      engine.setSim({ weather: was.weather });
      if (was.mode === 'live') engine.goLive();
      else {
        engine.setTime(was.t);
        if (was.mode === 'playing') engine.togglePlay();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The game itself, from the first ride picked.
  useEffect(() => {
    const engine = engineRef.current;
    if (!started || !engine) return;
    const game = trail.current = new StarTrail(engine.scene, plane);
    let partyOver = 0;
    game.onStar = (n) => {
      chimes.current?.star(n);
      setGot(n);
      setRounds(game.rounds);
      window.clearTimeout(partyOver);
      setParty(n === ROUND);
      if (n === ROUND) partyOver = window.setTimeout(() => { setParty(false); setGot(0); }, 4500);
    };
    const offFrame = engine.addFrameHook((dt) => game.update(dt));
    const poll = window.setInterval(() => setHint(game.hint()), 150);
    return () => {
      offFrame();
      window.clearInterval(poll);
      window.clearTimeout(partyOver);
      game.dispose();
      trail.current = null;
    };
  }, [started, engineRef, plane]);

  // Take the plane down on the way out, and stop the sound.
  useEffect(() => () => {
    plane.stop();
    plane.endEasy();
    plane.onToot = null;
    chimes.current?.dispose();
    chimes.current = null;
  }, [plane]);

  // The space bar would start the clock (Viewer): not in here.
  useEffect(() => {
    const quiet = (e: KeyboardEvent) => { if (e.code === 'Space') e.stopImmediatePropagation(); };
    window.addEventListener('keydown', quiet, { capture: true });
    return () => window.removeEventListener('keydown', quiet, { capture: true });
  }, []);

  const pick = (id: CraftId) => {
    chimes.current ??= new Chimes(); // in the tap, or the browser keeps it silent
    chimes.current.muted = muted;
    plane.setCraft(id);
    if (!started) {
      plane.easy = { x: 0, y: 0, aim: null };
      plane.start();
      setStarted(true);
      chimes.current.say('Catch the stars!');
    }
    plane.onToot = () => chimes.current?.toot();
    setPicking(false);
  };

  // Towards the finger: left, right, up or down of the middle.
  const steer = (e: React.PointerEvent) => {
    if (hold.current !== e.pointerId || !plane.easy) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - r.left - r.width / 2) / (r.width / 2), dy = (r.top + r.height / 2 - e.clientY) / (r.height / 2);
    const soft = (v: number, dead: number, full: number) => Math.sign(v) * Math.max(0, Math.min(1, (Math.abs(v) - dead) / (full - dead)));
    plane.easy.x = soft(dx, 0.06, 0.6);
    plane.easy.y = soft(dy, 0.35, 0.8);
    setFinger([e.clientX, e.clientY]);
  };
  const letGo = (e: React.PointerEvent) => {
    if (hold.current !== e.pointerId) return;
    hold.current = null;
    if (plane.easy) plane.easy.x = plane.easy.y = 0;
    setFinger(null);
  };

  return (
    <div className="star-trail" role="region" aria-label="Star Trail">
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

      {started && (
        <div className="st-count" role="status" aria-label={`${got} of ${ROUND} stars, ${rounds} rounds finished`}>
          {Array.from({ length: ROUND }, (_, i) => <span key={i} className={i < got ? 'on' : ''}>★</span>)}
        </div>
      )}
      {started && !picking && !party && hint !== 0 && <div className={`st-hint ${hint < 0 ? 'left' : 'right'}`} aria-hidden="true">{hint < 0 ? '⬅' : '➡'}</div>}
      {party && (
        <div className="st-party" aria-hidden="true">
          {Array.from({ length: 36 }, (_, i) => (
            <i key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i % 9) * 0.14}s`, fontSize: 22 + ((i * 13) % 34), color: `hsl(${(i * 47) % 360} 95% 65%)` }}>★</i>
          ))}
          <b>🎉</b>
        </div>
      )}

      {started && !picking && (
        <div className="st-corner">
          <button type="button" aria-label="Change ride, or stop playing" onClick={() => setPicking(true)}>
            <img src={`/models/player/thumbs/${plane.craft}.png`} alt="" width={64} height={48} />
          </button>
          <button type="button" aria-label={muted ? 'Sound on' : 'Sound off'} aria-pressed={muted}
            onClick={() => { const m = !muted; setMuted(m); if (chimes.current) chimes.current.muted = m; }}>{muted ? '🔇' : '🔊'}</button>
        </div>
      )}
      {started && !picking && plane.canToot && (
        <button type="button" className="st-toot" aria-label="Rainbow toot (F)" onPointerDown={() => plane.toot()} onClick={(e) => { if (!e.detail) plane.toot(); }}>🌈<i>💨</i></button>
      )}
      {picking && (
        <div className="st-pick" role="dialog" aria-modal="true" aria-label="Pick a ride">
          <div className="st-rides">
            {RIDES.map((id) => (
              <button type="button" key={id} aria-label={craftSpec(id).name} onClick={() => pick(id)}>
                <img src={`/models/player/thumbs/${id}.png`} alt="" width={240} height={180} />
                <b>{craftSpec(id).name}</b>
              </button>
            ))}
          </div>
          <button type="button" className="st-done" onClick={onExit}>Grown-ups: stop playing</button>
        </div>
      )}
    </div>
  );
}
