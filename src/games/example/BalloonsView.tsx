'use client';

import { useEffect, useRef, useState } from 'react';
import { Chimes } from '@/lib/chimes';
import type { GameProps } from '../api';
import { Steer } from '../Steer';
import { BalloonGame } from './balloons';

/** The example game's screens: a start and finish card, and the score while you fly. */
export function Balloons({ world, onExit }: GameProps) {
  const [game, setGame] = useState<BalloonGame | null>(null);
  const [hud, setHud] = useState({ popped: 0, left: 60 });
  const [best, setBest] = useState(() => Number(world.load()) || 0);
  const chimes = useRef<Chimes | null>(null);

  // Show the score ten times a second, not every frame.
  useEffect(() => {
    if (!game) return;
    const id = window.setInterval(() => {
      setHud({ popped: game.popped, left: game.left });
      if (!game.over) return;
      window.clearInterval(id);
      setBest((b) => { const top = Math.max(b, game.popped); world.save(top); return top; });
    }, 100);
    return () => window.clearInterval(id);
  }, [game, world]);
  useEffect(() => () => chimes.current?.dispose(), []);

  const go = () => {
    chimes.current ??= new Chimes(); // in a tap: browsers keep a page silent until then
    world.fly({ craft: 'roc', easy: true, fair: true });
    game?.dispose();
    const g = new BalloonGame(world);
    g.onPop = () => chimes.current?.pop();
    setGame(g);
    setHud({ popped: 0, left: g.left });
  };

  const playing = !!game && hud.left > 0;
  return (
    <div className="gp" role="region" aria-label="Balloons">
      {playing ? (
        <>
          <Steer plane={world.plane} />
          <div className="gp-top">
            <div className="gp-clock"><b>{Math.ceil(hud.left)}</b><small>seconds</small></div>
            <div className="gp-score"><b>{hud.popped}</b><small>popped</small></div>
          </div>
          <div className="st-corner"><button type="button" aria-label="Stop playing" onClick={onExit}>✕</button></div>
        </>
      ) : (
        <div className="gp-sheet" role="dialog" aria-modal="true" aria-label="Balloons">
          <div className="gp-card">
            <header>
              <h2>{game ? `${hud.popped} popped!` : '🎈 Balloons'}</h2>
              <p>{game ? `Your best is ${best}.` : 'Pop as many as you can in a minute.'}</p>
            </header>
            <button type="button" className="gp-go" onClick={go}>{game ? 'Again!' : 'Go!'}</button>
            <footer><button type="button" className="st-done" onClick={onExit}>All games</button></footer>
          </div>
        </div>
      )}
    </div>
  );
}
