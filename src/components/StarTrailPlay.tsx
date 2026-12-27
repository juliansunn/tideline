'use client';

import { useEffect, useRef, useState } from 'react';
import { craftSpec, type CraftId } from '@/sim/craft';
import { ROUND, StarTrail } from '@/sim/starTrail';
import { Chimes } from '@/lib/chimes';
import type { GameProps } from '@/games/api';
import { Steer } from '@/games/Steer';

/** The rides offered: few, and friendly. */
const RIDES: CraftId[] = ['unicorn', 'dragon', 'roc', 'saucer'];
/**
 * Star Trail (sim/starTrail.ts) for a small child: pick a picture, then touch
 * where you want to go, or use the arrow keys. Nothing on screen needs
 * reading. Leaving takes two steps, so a stray tap doesn't end the game.
 */
export function StarTrailPlay({ world, onExit }: GameProps) {
  const { plane } = world;
  const [picking, setPicking] = useState(true);
  const [started, setStarted] = useState(false);
  const [got, setGot] = useState(0);
  const [rounds, setRounds] = useState(0);
  const [party, setParty] = useState(false);
  const [hint, setHint] = useState<-1 | 0 | 1>(0);
  const [muted, setMuted] = useState(false);
  const chimes = useRef<Chimes | null>(null);
  const trail = useRef<StarTrail | null>(null);

  // The game itself, from the first ride picked.
  useEffect(() => {
    if (!started) return;
    const game = trail.current = new StarTrail(world.engine.scene, plane);
    let partyOver = 0;
    game.onStar = (n) => {
      chimes.current?.star(n);
      setGot(n);
      setRounds(game.rounds);
      window.clearTimeout(partyOver);
      setParty(n === ROUND);
      if (n === ROUND) partyOver = window.setTimeout(() => { setParty(false); setGot(0); }, 4500);
    };
    const offFrame = world.onFrame((dt) => game.update(dt));
    const poll = window.setInterval(() => setHint(game.hint()), 150);
    return () => {
      offFrame();
      window.clearInterval(poll);
      window.clearTimeout(partyOver);
      game.dispose();
      trail.current = null;
    };
  }, [started, world, plane]);

  // Stop the sound on the way out. (The world takes the plane down.)
  useEffect(() => () => {
    chimes.current?.dispose();
    chimes.current = null;
  }, []);

  const pick = (id: CraftId) => {
    chimes.current ??= new Chimes(); // in the tap, or the browser keeps it silent
    chimes.current.muted = muted;
    world.fly({ craft: id, easy: true });
    if (!started) {
      setStarted(true);
      chimes.current.say('Catch the stars!');
    }
    plane.onToot = () => chimes.current?.toot();
    setPicking(false);
  };

  return (
    <div className="star-trail" role="region" aria-label="Star Trail">
      <Steer plane={plane} />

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
