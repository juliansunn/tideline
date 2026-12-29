import type { GameDef } from '../api';

/** A small game to copy: see docs/build-a-game.md. Shown in the menu with ?debug. */
export const example: GameDef = {
  id: 'example', icon: '🎈', name: 'Balloons', what: 'The example to copy',
  colours: ['#ff9db0', '#ffe3e8'],
  load: () => import('./BalloonsView').then((m) => ({ default: m.Balloons })),
};
