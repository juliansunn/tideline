import { createElement } from 'react';
import type { GameDef } from './api';
import { example } from './example';

/** The games in the ★ Play menu, in order. Add yours here (docs/build-a-game.md). */
export const GAMES: GameDef[] = [
  { id: 'rush', icon: '💫', name: 'Sky Rush', what: 'Race the clock and the ghost', colours: ['#ffd76b', '#fff4cf'], load: () => gamePlay('rush') },
  { id: 'kraken', icon: '🐙', name: 'Kraken!', what: 'A giant monster in the sea', colours: ['#c3a5ff', '#efe6ff'], load: () => gamePlay('kraken') },
  { id: 'stars', icon: '⭐', name: 'Star Trail', what: 'For the littlest pilots', colours: ['#7fd0ff', '#d8f1ff'], load: () => import('@/components/StarTrailPlay').then((m) => ({ default: m.StarTrailPlay })) },
];

/** With ?debug, the example game to copy as well. */
export const gamesFor = (search: string) => (new URLSearchParams(search).has('debug') ? [...GAMES, example] : GAMES);

/** Sky Rush and Kraken! share their screens. */
const gamePlay = (game: 'rush' | 'kraken') =>
  import('@/components/GamePlay').then(({ GamePlay }) => ({ default: (p: Parameters<typeof GamePlay>[0] | import('./api').GameProps) => createElement(GamePlay, { ...p, game }) }));
