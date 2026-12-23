'use client';

import { useState } from 'react';
import type { Aircraft } from '@/sim/aircraft';
import type { Engine } from '@/sim/engine';
import type { GameId } from '@/lib/playLog';
import { GamePlay } from './GamePlay';
import { StarTrailPlay } from './StarTrailPlay';

const GAMES: { id: GameId | 'stars'; icon: string; name: string; what: string }[] = [
  { id: 'rush', icon: '💫', name: 'Sky Rush', what: 'Race the clock and the ghost' },
  { id: 'kraken', icon: '🐙', name: 'Kraken!', what: 'A giant monster in the sea' },
  { id: 'stars', icon: '⭐', name: 'Star Trail', what: 'For the littlest pilots' },
];

/** ★ Play: pick a game, then play it. */
export function PlayMenu(props: { engineRef: { current: Engine | null }; plane: Aircraft; where: () => [number, number]; onExit: () => void }) {
  const [game, setGame] = useState<GameId | 'stars' | null>(null);
  const back = () => setGame(null);
  if (game === 'stars') return <StarTrailPlay {...props} onExit={back} />;
  if (game) return <GamePlay key={game} game={game} {...props} onExit={back} />;
  return (
    <div className="gp-sheet" role="dialog" aria-modal="true" aria-label="Pick a game">
      <div className="gp-menu">
        {GAMES.map((g) => (
          <button type="button" key={g.id} className={g.id} onClick={() => setGame(g.id)}><i>{g.icon}</i><b>{g.name}</b><small>{g.what}</small></button>
        ))}
      </div>
      <button type="button" className="st-done" onClick={props.onExit}>Back to the map</button>
    </div>
  );
}
