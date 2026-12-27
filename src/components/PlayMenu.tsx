'use client';

import { Component, lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { Aircraft } from '@/sim/aircraft';
import type { Engine } from '@/sim/engine';
import { GameWorld, type GameDef, type GameProps } from '@/games/api';
import { gamesFor } from '@/games';

type Loan = { engineRef: { current: Engine | null }; plane: Aircraft; where: () => [number, number] };

/** ★ Play: pick a game, then play it. */
export function PlayMenu({ onExit, ...loan }: Loan & { onExit: () => void }) {
  const [game, setGame] = useState<GameDef | null>(null);
  if (game) return <GameHost key={game.id} game={game} {...loan} onExit={() => setGame(null)} />;
  return (
    <div className="gp-sheet" role="dialog" aria-modal="true" aria-label="Pick a game">
      <div className="gp-menu">
        {gamesFor(location.search).map((g) => (
          <button type="button" key={g.id} className={g.id} style={{ background: `linear-gradient(${g.colours.join()})` }} onClick={() => setGame(g)}><i>{g.icon}</i><b>{g.name}</b><small>{g.what}</small></button>
        ))}
      </div>
      <button type="button" className="st-done" onClick={onExit}>Back to the map</button>
    </div>
  );
}

/** Lends the world to a game, and takes it back whichever way the game ends. */
function GameHost({ game, engineRef, plane, where, onExit }: Loan & { game: GameDef; onExit: () => void }) {
  const [Game] = useState<ComponentType<GameProps>>(() => lazy(game.load));
  const [world, setWorld] = useState<GameWorld | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || broken) return;
    const w = new GameWorld(game.id, plane, engine, {
      where, alive: () => engineRef.current === engine,
      onError: (e) => { console.error(`${game.name} stopped:`, e); setBroken(true); },
    });
    setWorld(w);
    return () => { w.close(); setWorld(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [broken]);

  if (broken) return (
    <div className="gp-sheet" role="alertdialog" aria-label={`${game.name} stopped`}>
      <div className="gp-card"><header><h2>{game.icon} {game.name} stopped</h2><p>Something went wrong in the game. The world is fine.</p></header></div>
      <button type="button" className="st-done" onClick={onExit}>All games</button>
    </div>
  );
  return (
    <Guard onError={() => setBroken(true)}>
      <Suspense fallback={<div className="gp-sheet" role="status">Loading {game.name}…</div>}>
        {world && <Game world={world} onExit={onExit} />}
      </Suspense>
    </Guard>
  );
}

/** Catches a game that fails to load or to draw. (React logs the error.) */
class Guard extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}
