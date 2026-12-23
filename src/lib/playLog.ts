// What the games remember on this device: who plays (an animal, no names), at
// what level, their best scores and stickers, and the courses flown with the
// best run on each to race against.

import type { CraftId } from '@/sim/craft';
import type { Course, Ghost } from '@/sim/games/skyRush';
import type { Level } from '@/sim/games/kit';

export type GameId = 'rush' | 'kraken';
export const PILOTS = ['🦊', '🐼', '🦄', '🐯', '🐸', '🦉'] as const;
export const MEDALS = ['', '🥉', '🥈', '🥇', '👑'] as const;

export type StickerId = 'race' | 'bulls' | 'combo' | 'skims' | 'bridge' | 'ghost' | 'crown' | 'arm' | 'friend' | 'dodge' | 'clean' | 'giggle';
export const STICKERS: { id: StickerId; icon: string; name: string; how: string }[] = [
  { id: 'race', icon: '🏁', name: 'Off we go', how: 'Fly through 5 rings in Sky Rush' },
  { id: 'bulls', icon: '🎯', name: 'Bullseye', how: 'Fly dead centre through 5 rings in one run' },
  { id: 'combo', icon: '🔥', name: 'On fire', how: 'Reach an ×8 combo' },
  { id: 'skims', icon: '🌊', name: 'Daredevil', how: 'Skim 8 times in one run' },
  { id: 'bridge', icon: '🌉', name: 'Under the bridge', how: 'Fly under a bridge in Sky Rush' },
  { id: 'ghost', icon: '👻', name: 'Ghostbuster', how: 'Beat the ghost' },
  { id: 'crown', icon: '👑', name: 'Royalty', how: 'Win a crown in any game' },
  { id: 'arm', icon: '🐙', name: 'Pop!', how: 'Pop a tentacle' },
  { id: 'friend', icon: '🎉', name: 'New best friend', how: 'Beat every wave of the Kraken' },
  { id: 'dodge', icon: '💃', name: 'Can’t touch this', how: 'Dodge 10 spike balls in one fight' },
  { id: 'clean', icon: '✨', name: 'Not a scratch', how: 'Win the Kraken fight without being hit (Flyer or Ace)' },
  { id: 'giggle', icon: '🌈', name: '???', how: 'A secret. What does the Kraken find funny?' },
];

export type Pilot = { level: Level; craft: CraftId; stickers: StickerId[]; best: Partial<Record<`${GameId}-${Level}`, { score: number; medal: number }>> };
export type PlayLog = { pilot: string; pilots: Record<string, Pilot> };
export type SavedCourse = { course: Course; best: { pilot: string; score: number; run: Ghost } | null };

const LOG = 'tl-play', COURSES = 'tl-play-courses', KEPT = 4;
const LEVELS: Level[] = ['little', 'big', 'ace'];
export const freshPilot = (): Pilot => ({ level: 'big', craft: 'dragon', stickers: [], best: {} });

function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}
function save(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch {} // full or blocked: the game goes on
}

export function loadLog(): PlayLog {
  const l = read<PlayLog>(LOG);
  const pilots: Record<string, Pilot> = {};
  if (l && typeof l.pilots === 'object' && l.pilots)
    for (const [k, p] of Object.entries(l.pilots)) if ((PILOTS as readonly string[]).includes(k) && LEVELS.includes(p?.level)) pilots[k] = { ...freshPilot(), ...p };
  const pilot = l && (PILOTS as readonly string[]).includes(l.pilot) ? l.pilot : PILOTS[0];
  pilots[pilot] ??= freshPilot();
  return { pilot, pilots };
}
export const saveLog = (l: PlayLog) => save(LOG, l);

/** 0 none, 1 bronze .. 4 the crown. */
export const medalFor = (score: number, at: readonly number[]) => at.filter((a) => score >= a).length;

/** A run finished: the log with it in, and what's new. */
export function record(log: PlayLog, game: GameId, level: Level, score: number, medal: number, earned: StickerId[]) {
  const was = log.pilots[log.pilot] ?? freshPilot(), key = `${game}-${level}` as const, before = was.best[key];
  const best = !before || score > before.score;
  const stickers = earned.filter((s) => !was.stickers.includes(s));
  const pilot: Pilot = { ...was, stickers: [...was.stickers, ...stickers], best: best ? { ...was.best, [key]: { score, medal } } : was.best };
  return { log: { ...log, pilots: { ...log.pilots, [log.pilot]: pilot } }, best: best && score > 0, stickers };
}

/** Everyone who has played a game, by medal first: a gold on Little beats a silver on Ace, so a family can compete. */
export function board(log: PlayLog, game: GameId) {
  return Object.entries(log.pilots).flatMap(([icon, p]) => {
    const all = LEVELS.flatMap((level) => { const b = p.best[`${game}-${level}`]; return b ? [{ icon, level, ...b }] : []; });
    all.sort((a, b) => b.medal - a.medal || b.score - a.score);
    return all.slice(0, 1);
  }).sort((a, b) => b.medal - a.medal || b.score - a.score);
}

/** Courses are kept by where they are, to about a kilometre and a half. */
export const cellOf = (lat: number, lon: number) => `${Math.round(lat / 0.015)}/${Math.round(lon / 0.015)}`;

export const loadCourse = (cell: string): SavedCourse | null => (read<[string, SavedCourse][]>(COURSES) ?? []).find(([k]) => k === cell)?.[1] ?? null;
export function saveCourse(cell: string, c: SavedCourse) {
  save(COURSES, [[cell, c], ...(read<[string, SavedCourse][]>(COURSES) ?? []).filter(([k]) => k !== cell)].slice(0, KEPT));
}
/** Is a run a better ghost than the one there is? More rings; then the sooner to the last. */
export function beats(a: Ghost, b: Ghost | null | undefined) {
  if (!a.rings.length) return false;
  return !b || a.rings.length > b.rings.length || (a.rings.length === b.rings.length && a.rings.at(-1)! < b.rings.at(-1)!);
}
