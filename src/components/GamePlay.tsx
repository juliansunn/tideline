'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Aircraft } from '@/sim/aircraft';
import { craftSpec, type CraftId } from '@/sim/craft';
import type { Engine } from '@/sim/engine';
import { fair, type Level } from '@/sim/games/kit';
import { KRAKEN_MEDALS, KRAKEN_RULES, Kraken, type Goal } from '@/sim/games/kraken';
import { RUSH_MEDALS, SkyRush, type Course } from '@/sim/games/skyRush';
import { Chimes } from '@/lib/chimes';
import { MEDALS, PILOTS, STICKERS, beats, board, cellOf, freshPilot, loadCourse, loadLog, medalFor, record, saveCourse, saveLog, type GameId, type PlayLog, type StickerId } from '@/lib/playLog';
import { usePlayWorld } from './playWorld';

const RIDES: CraftId[] = ['dragon', 'unicorn', 'roc', 'saucer', 'biplane', 'swift'];
const LEVELS: { id: Level; icon: string; name: string; what: string }[] = [
  { id: 'little', icon: '🐣', name: 'Little', what: 'Steers itself. No crashing.' },
  { id: 'big', icon: '🚀', name: 'Flyer', what: 'You fly. Things go bang.' },
  { id: 'ace', icon: '🔥', name: 'Ace', what: 'Tiny rings. No mercy.' },
];
const levelOf = (l: Level) => LEVELS.find((x) => x.id === l)!;

type Hud = {
  score: number; hint: -1 | 0 | 1; fuel: number; boosting: boolean;
  clock: number; combo: number; got: number; stage: number; skimming: number; lead: number | null;
  hearts: number; health: number; wave: number; goal: Goal | null;
};
type Pop = { id: number; text: string; tone: string };
type Result = { score: number; medal: number; best: boolean; stickers: StickerId[]; won: boolean; rings: number; beatGhost: string | null; wave: number };

/**
 * Sky Rush and Kraken! (sim/games): who's flying, how hard and on what; then
 * the game, with its score and clock; then how it went and straight back in.
 * Mounted while one is being played; puts the world back as it was after.
 */
export function GamePlay({ game, engineRef, plane, where, onExit }: {
  game: GameId; engineRef: { current: Engine | null }; plane: Aircraft; where: () => [number, number]; onExit: () => void;
}) {
  const [stage, setStage] = useState<'ready' | 'play' | 'over'>('ready');
  const [log, setLog] = useState<PlayLog>(loadLog);
  const [hud, setHud] = useState<Hud | null>(null);
  const [pops, setPops] = useState<Pop[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [rival, setRival] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [hurt, setHurt] = useState(0);
  const [finger, setFinger] = useState<[number, number] | null>(null);
  const chimes = useRef<Chimes | null>(null);
  const running = useRef<{ rush: SkyRush | null; kraken: Kraken | null; stop: () => void } | null>(null);
  /** Where the game was opened: every go is flown from here. */
  const base = useRef<{ lat: number; lon: number; heading: number } | null>(null);
  const hold = useRef<number | null>(null);
  const popId = useRef(0);
  const me = log.pilots[log.pilot] ?? freshPilot();

  usePlayWorld(engineRef, plane, where);

  const change = (next: PlayLog) => { setLog(next); saveLog(next); };
  const set = (p: Partial<typeof me>) => change({ ...log, pilots: { ...log.pilots, [log.pilot]: { ...me, ...p } } });

  const pop = useCallback((text: string, tone = '') => {
    const id = ++popId.current;
    setPops((l) => [...l.slice(-3), { id, text, tone }]);
    window.setTimeout(() => setPops((l) => l.filter((x) => x.id !== id)), 1300);
  }, []);

  const act = useCallback((on: boolean) => {
    const g = running.current;
    if (plane.boost) plane.boost.on = on && !!g?.rush && !g.rush.over;
    if (g?.kraken) g.kraken.firing = on && !g.kraken.over;
  }, [plane]);

  const finish = useCallback((level: Level) => {
    const g = running.current;
    if (!g) return;
    act(false);
    plane.stick = { pitch: 0, roll: 0, yaw: 0 };
    plane.easy = { x: 0, y: 0, aim: null }; // it flies itself while you look at the score
    hold.current = null;
    setFinger(null);
    const rush = g.rush, kraken = g.kraken, score = Math.round((rush ?? kraken)!.score);
    const medal = medalFor(score, (rush ? RUSH_MEDALS : KRAKEN_MEDALS)[level]), earned: StickerId[] = [];
    let beatGhost: string | null = null;
    const now = loadLog();
    if (medal === 4) earned.push('crown');
    if (rush) {
      const cell = cellOf(rush.course.lat, rush.course.lon), kept = loadCourse(cell), run = rush.run();
      if (rush.got >= 5) earned.push('race');
      if (rush.best.bulls >= 5) earned.push('bulls');
      if (rush.best.combo >= 8) earned.push('combo');
      if (rush.best.skims >= 8) earned.push('skims');
      if (rush.best.bridges) earned.push('bridge');
      if (beats(run, kept?.best?.run)) {
        if (kept?.best) { beatGhost = kept.best.pilot; earned.push('ghost'); }
        saveCourse(cell, { course: rush.course, best: { pilot: now.pilot, score, run } });
      }
    }
    if (kraken) {
      if (kraken.wave > 1 || kraken.won || kraken.score >= 200) earned.push('arm');
      if (kraken.won) earned.push('friend');
      if (kraken.won && level !== 'little' && !kraken.best.hurts) earned.push('clean');
      if (kraken.best.dodges >= 10) earned.push('dodge');
      if (kraken.best.giggles) earned.push('giggle');
    }
    const r = record(now, game, level, score, medal, earned);
    saveLog(r.log);
    setLog(r.log);
    setResult({ score, medal, best: r.best, stickers: r.stickers, won: !!kraken?.won, rings: rush?.got ?? 0, beatGhost, wave: kraken?.wave ?? 0 });
    setStage('over');
    chimes.current?.fanfare(medal);
    if (kraken?.won) chimes.current?.say('Hooray! He just wanted to play!');
    else if (level === 'little') chimes.current?.say('Great flying!');
  }, [act, game, plane]);

  /** Off we go, or straight back in. */
  const go = useCallback((fresh = false) => {
    const engine = engineRef.current, far = engine?.scene.farField;
    if (!engine || !far) return;
    const pilot = log.pilots[log.pilot] ?? freshPilot(), level = pilot.level;
    chimes.current ??= new Chimes(); // in the tap, or the browser keeps it silent
    chimes.current.muted = muted;
    const c = chimes.current, scene = engine.scene;
    if (!base.current) {
      const [lon, lat] = far.lonLat(scene.camera.target[0], scene.camera.target[2]);
      base.current = { lat, lon, heading: scene.camera.yaw };
    }
    const at = base.current;
    running.current?.stop();
    plane.easy = level === 'little' ? { x: 0, y: 0, aim: null } : null;
    plane.tune = fair;
    plane.boost = { fuel: 0.4, on: false };
    plane.crashS = 1.3;
    plane.setCraft(pilot.craft);
    if (!plane.active) plane.start();
    let rush: SkyRush | null = null, kraken: Kraken | null = null;
    if (game === 'rush') {
      const cell = cellOf(at.lat, at.lon), kept = fresh ? null : loadCourse(cell);
      const course: Course = kept?.course ?? { lon: at.lon, lat: at.lat, heading: at.heading, seed: Math.floor(Math.random() * 2 ** 31) };
      // (Kept under where the course starts, so the next go finds it.)
      if (!kept) saveCourse(cell, { course, best: null });
      setRival(kept?.best?.pilot ?? null);
      rush = new SkyRush(scene, plane, level, course, kept?.best?.run ?? null);
      rush.onEvent = (e) => {
        if (e.kind === 'ring' || e.kind === 'bull') { c.ring(e.combo, e.kind === 'bull'); pop(e.kind === 'bull' ? `🎯 +${e.points}` : `+${e.points}`, e.kind === 'bull' ? 'big' : ''); }
        else if (e.kind === 'miss') { c.miss(); pop('Missed!', 'bad'); }
        else if (e.kind === 'skim') { c.skim(); pop(`😎 Close! +${e.points}`, 'cool'); }
        else if (e.kind === 'bridge') { c.fanfare(1); pop(`🌉 Under the bridge! +${e.points}`, 'big'); }
        else if (e.kind === 'stage') { c.fanfare(0); pop(`Stage ${e.stage}!`, 'big'); }
        else if (e.kind === 'crash') { c.crash(); pop('💥', 'bad'); }
        else if (e.kind === 'over') finish(level);
      };
    } else {
      const [x, z] = far.toLocal(at.lon, at.lat);
      kraken = new Kraken(scene, plane, level, { x, z, heading: at.heading });
      engine.setSimWeather(level === 'little' ? { cloud: 0.15, windMs: 3, visKm: 40 } : { cloud: 0.8, windMs: 11, visKm: 22 });
      kraken.onEvent = (e) => {
        if (e.kind === 'rise') { c.roar(); pop(e.wave === 1 ? '🐙 KRAKEN!' : `🐙 It’s back! Round ${e.wave}`, 'big'); }
        else if (e.kind === 'shot') c.shot();
        else if (e.kind === 'hit') c.hit();
        else if (e.kind === 'pop') { c.pop(); pop(`POP! +${e.points}`, 'big'); }
        else if (e.kind === 'jewel') { c.roar(); pop('Now shoot the gold jewel!', 'big'); }
        else if (e.kind === 'wave') {
          c.pop(); c.fanfare(3); pop(`🎉 +${e.points}`, 'big');
          if (kraken?.wave === KRAKEN_RULES[level].waves) engine.setSimWeather({ cloud: 0.1, windMs: 3, visKm: 40 }); // the sun comes out
        }
        else if (e.kind === 'dodge') { c.skim(); pop(`💃 Dodged! +${e.points}`, 'cool'); }
        else if (e.kind === 'giggle') { c.giggle(); pop(`😂 Hee hee! +${e.points}`, 'big'); }
        else if (e.kind === 'hurt') { c.hurt(); setHurt((n) => n + 1); pop(`${e.by === 'arm' ? 'Hit a tentacle!' : e.by === 'head' ? 'Hit the Kraken!' : 'Hit by a spike ball!'} −1 ❤️`, 'bad'); }
        else if (e.kind === 'crash') { c.crash(); setHurt((n) => n + 1); pop('Crashed! −1 ❤️', 'bad'); }
        else if (e.kind === 'over') finish(level);
      };
    }
    const it = (rush ?? kraken)!;
    if (process.env.NODE_ENV !== 'production' || new URLSearchParams(location.search).has('debug')) Object.assign(window, { __game: it }); // scripts/games-check.mjs
    plane.respawn = () => it.spot();
    plane.onCrash = () => it.crashed();
    plane.onToot = () => { c.toot(); kraken?.toot(); };
    plane.place(it.spot());
    scene.rig.easeFromHere(1100);
    let warned = 99;
    const offFrame = engine.addFrameHook((dt) => it.update(dt));
    const poll = window.setInterval(() => {
      if (rush && !rush.over && rush.clock < 6 && Math.ceil(rush.clock) < warned) c.tick();
      warned = rush ? Math.ceil(rush.clock) : 99;
      setHud({
        score: Math.round(it.score), hint: it.hint(), fuel: plane.boost?.fuel ?? 0, boosting: plane.boosting,
        clock: rush?.clock ?? 0, combo: rush?.combo ?? 1, got: rush?.got ?? 0, stage: rush?.stage ?? 1, skimming: rush?.skimming ?? 0, lead: rush?.lead() ?? null,
        hearts: kraken?.hearts ?? 0, health: kraken?.health ?? 0, wave: kraken?.wave ?? 0, goal: kraken?.goal ?? null,
      });
    }, 100);
    running.current = { rush, kraken, stop: () => { offFrame(); window.clearInterval(poll); it.dispose(); running.current = null; } };
    setPops([]);
    setHud(null);
    setResult(null);
    setLeaving(false);
    setStage('play');
    if (level === 'little') c.say(game === 'rush' ? 'Fly through the rings!' : 'Shoot the gold balls!');
  }, [engineRef, finish, game, log, muted, plane, pop]);

  // Take the plane down on the way out, and stop the sound.
  useEffect(() => () => {
    running.current?.stop();
    plane.stop();
    plane.endGame();
    chimes.current?.dispose();
    chimes.current = null;
  }, [plane]);

  // Space: boost or fire (not the clock: Viewer). Enter: go, or again.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        const button = (e.target as HTMLElement).closest?.('button');
        if (stage !== 'play' && button) return; // presses it
        e.preventDefault();
        e.stopImmediatePropagation();
        act(e.type === 'keydown' && stage === 'play');
      } else if (e.code === 'Enter' && e.type === 'keydown' && !e.repeat && stage !== 'play' && !(e.target as HTMLElement).closest?.('button')) {
        e.preventDefault();
        go();
      }
    };
    const off = () => act(false);
    window.addEventListener('keydown', key, { capture: true });
    window.addEventListener('keyup', key, { capture: true });
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('keydown', key, { capture: true });
      window.removeEventListener('keyup', key, { capture: true });
      window.removeEventListener('blur', off);
    };
  }, [act, go, stage]);

  useEffect(() => {
    if (!leaving) return;
    const id = window.setTimeout(() => setLeaving(false), 3000);
    return () => window.clearTimeout(id);
  }, [leaving]);

  // Towards the finger, whichever way it flies.
  const steer = (e: React.PointerEvent) => {
    if (hold.current !== e.pointerId) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - r.left - r.width / 2) / (r.width / 2), dy = (r.top + r.height / 2 - e.clientY) / (r.height / 2);
    const soft = (v: number, dead: number, full: number) => Math.sign(v) * Math.max(0, Math.min(1, (Math.abs(v) - dead) / (full - dead)));
    const x = soft(dx, 0.05, 0.6), y = soft(dy, plane.easy ? 0.35 : 0.08, 0.75);
    if (plane.easy) Object.assign(plane.easy, { x, y });
    else plane.stick = { pitch: y, roll: x, yaw: 0 };
    setFinger([e.clientX, e.clientY]);
  };
  const letGo = (e: React.PointerEvent) => {
    if (hold.current !== e.pointerId) return;
    hold.current = null;
    if (plane.easy) plane.easy.x = plane.easy.y = 0;
    plane.stick = { pitch: 0, roll: 0, yaw: 0 };
    setFinger(null);
  };

  const medals = (game === 'rush' ? RUSH_MEDALS : KRAKEN_MEDALS)[me.level];
  const title = game === 'rush' ? 'Sky Rush' : 'Kraken!';
  const got = hud ? medalFor(hud.score, medals) : 0;
  const rows = stage === 'play' ? [] : board(log, game);

  return (
    <div className="gp" role="region" aria-label={title}>
      {stage === 'play' && (
        <div className="st-steer" aria-hidden="true"
          onPointerDown={(e) => {
            if (hold.current !== null) return;
            hold.current = e.pointerId;
            e.currentTarget.setPointerCapture(e.pointerId);
            steer(e);
          }}
          onPointerMove={steer} onPointerUp={letGo} onPointerCancel={letGo} onLostPointerCapture={letGo} onContextMenu={(e) => e.preventDefault()} />
      )}
      {finger && <i className="st-finger" style={{ left: finger[0], top: finger[1] }} />}
      {hud?.boosting && stage === 'play' && <div className="gp-speed" aria-hidden="true" />}
      {hurt > 0 && stage === 'play' && <div key={hurt} className="gp-hurt" aria-hidden="true" />}

      {stage === 'play' && hud && (
        <>
          <div className="gp-top">
            {game === 'rush' ? (
              <div className={`gp-clock${hud.clock < 6 ? ' low' : ''}`}><b>{hud.clock.toFixed(1)}</b><small>seconds</small></div>
            ) : (
              <div className="gp-boss">
                {me.level !== 'little' && <span aria-label={`${hud.hearts} hearts left`}>{'❤️'.repeat(Math.max(0, hud.hearts))}</span>}
                <i><b style={{ width: `${hud.health * 100}%` }} /></i>
                <small>🐙 Round {Math.max(1, hud.wave)} of {KRAKEN_RULES[me.level].waves}</small>
              </div>
            )}
            <div className="gp-score"><b>{hud.score.toLocaleString('en-US')}</b><small>{got < 4 ? <>{MEDALS[got + 1]} at {medals[got].toLocaleString('en-US')}</> : '👑 Crown!'}</small></div>
            {game === 'rush' && (
              <div className="gp-combo" data-hot={hud.combo >= 5 || undefined}><b>×{hud.combo}</b><small>{hud.got} {hud.got === 1 ? 'ring' : 'rings'}{hud.lead !== null && rival && <> · 👻{rival} {hud.lead > 0 ? `+${hud.lead}` : hud.lead}</>}</small></div>
            )}
          </div>
          {hud.goal && hud.goal.kind !== 'wait' && (
            <div className="gp-goal" role="status">
              {hud.goal.kind === 'beaten' ? <b>You beat it! 🎉</b> : <>
                <i className="gp-gold" /><b>{hud.goal.kind === 'bulbs' ? `Shoot the gold balls: ${hud.goal.done} of ${hud.goal.total}` : 'Shoot the gold jewel on its head!'}</b>
                {me.level !== 'little' && <><i className="gp-red" /><span>Dodge red</span></>}
              </>}
            </div>
          )}
          {hud.hint !== 0 && <div className={`st-hint ${hud.hint < 0 ? 'left' : 'right'}`} aria-hidden="true">{hud.hint < 0 ? '⬅' : '➡'}</div>}
          {hud.skimming > 30 && <div className="gp-skim" aria-hidden="true">😎 {Math.round(hud.skimming / 10) * 10}</div>}
          {game === 'rush' && (
            <div className={`gp-fuel${hud.boosting ? ' on' : ''}`} role="meter" aria-label="Boost" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hud.fuel * 100)}>
              <i><b style={{ width: `${hud.fuel * 100}%` }} /></i>
              <small><kbd>Space</kbd> boost{me.level !== 'little' && ' · fly low to fill it'}</small>
            </div>
          )}
          {game === 'kraken' && me.level !== 'little' && <div className="gp-fuel"><small>Hold <kbd>Space</kbd> to fire</small></div>}
        </>
      )}
      <div className="gp-pops" aria-live="polite">{pops.map((p) => <b key={p.id} className={p.tone}>{p.text}</b>)}</div>

      {stage === 'play' && (
        <>
          <div className="st-corner">
            <button type="button" className={leaving ? 'gp-leave' : ''} aria-label={leaving ? 'Yes, stop this go' : 'Stop this go'}
              onClick={() => { if (!leaving) { setLeaving(true); return; } running.current?.stop(); plane.easy = { x: 0, y: 0, aim: null }; setPops([]); setStage('ready'); }}>{leaving ? 'Stop?' : '✕'}</button>
            <button type="button" aria-label={muted ? 'Sound on' : 'Sound off'} aria-pressed={muted}
              onClick={() => { const m = !muted; setMuted(m); if (chimes.current) chimes.current.muted = m; }}>{muted ? '🔇' : '🔊'}</button>
            {plane.canToot && <button type="button" aria-label="Rainbow toot (F)" onClick={() => plane.toot()}>🌈</button>}
          </div>
          {(game === 'rush' || me.level !== 'little') && (
            <button type="button" className="st-toot gp-act" aria-label={game === 'rush' ? 'Boost (hold)' : 'Fire (hold)'} onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); act(true); }} onPointerUp={() => act(false)} onPointerCancel={() => act(false)} onLostPointerCapture={() => act(false)}>{game === 'rush' ? '⚡' : '💥'}</button>
          )}
        </>
      )}

      {stage !== 'play' && (
        <div className="gp-sheet" role="dialog" aria-modal="true" aria-label={title}>
          <div className="gp-card">
            {stage === 'over' && result ? (
              <header className="gp-result">
                <span className="gp-medal">{MEDALS[result.medal] || (result.won ? '🎉' : '🌟')}</span>
                <div>
                  <h2>{result.won ? 'You beat the Kraken! He just wanted to play.' : game === 'kraken' ? 'Out of hearts: the Kraken won' : result.beatGhost ? <>You beat {result.beatGhost === log.pilot ? 'your own ghost' : `${result.beatGhost}’s ghost`}!</> : result.best ? 'Your best yet!' : result.rings === 1 ? '1 ring!' : `${result.rings} rings!`}</h2>
                  {game === 'kraken' && !result.won && <p>You got to round {result.wave} of {KRAKEN_RULES[me.level].waves}. Dodge the red spike balls and keep clear of the arms.</p>}
                  <p><b>{result.score.toLocaleString('en-US')}</b>{result.medal < 4 && <> · {(medals[result.medal] - result.score).toLocaleString('en-US')} more for {MEDALS[result.medal + 1]}</>}</p>
                </div>
              </header>
            ) : (
              <header>
                <h2>{game === 'rush' ? '💫 Sky Rush' : '🐙 Kraken!'}</h2>
                <p>{game === 'rush' ? 'Fly through the rings before time runs out. Skim roofs, trees and waves to fill your boost.' : `Beat the Kraken ${KRAKEN_RULES[me.level].waves} times to win.`}</p>
              </header>
            )}
            {game === 'kraken' && stage === 'ready' && (
              <ul className="gp-rules">
                <li><i className="gp-gold" /><span><b>Gold: shoot it.</b> First the balls on its arms, then the jewel on its head.</span></li>
                <li><i className="gp-red" /><span><b>Red: dodge it.</b> {me.level === 'little' ? 'It can’t hurt you, though.' : 'Spike balls cost a heart. So do touching an arm and crashing.'}</span></li>
                {me.level !== 'little' && <li><i>❤️</i><span><b>{KRAKEN_RULES[me.level].hearts} hearts.</b> Lose them all and the Kraken wins.</span></li>}
              </ul>
            )}
            {!!result?.stickers.length && stage === 'over' && (
              <div className="gp-new">{result.stickers.map((id) => { const s = STICKERS.find((x) => x.id === id)!; return <span key={id}><i>{s.icon}</i>New sticker: {id === 'giggle' ? 'Toot power' : s.name}</span>; })}</div>
            )}
            <div className="gp-pilots" role="group" aria-label="Who’s flying?">
              {PILOTS.map((icon) => <button type="button" key={icon} aria-pressed={icon === log.pilot} aria-label={`Pilot ${icon}`} onClick={() => change({ pilot: icon, pilots: { ...log.pilots, [icon]: log.pilots[icon] ?? freshPilot() } })}>{icon}</button>)}
            </div>
            <div className="gp-levels" role="group" aria-label="How hard?">
              {LEVELS.map((l) => <button type="button" key={l.id} aria-pressed={l.id === me.level} onClick={() => set({ level: l.id })}><b>{l.icon} {l.name}</b><small>{l.what}</small></button>)}
            </div>
            <div className="gp-rides" role="group" aria-label="Ride">
              {RIDES.map((id) => <button type="button" key={id} aria-pressed={id === me.craft} aria-label={craftSpec(id).name} title={craftSpec(id).name} onClick={() => set({ craft: id })}><img src={`/models/player/thumbs/${id}.png`} alt="" width={96} height={72} /></button>)}
            </div>
            <button type="button" className="gp-go" onClick={() => go()}>{stage === 'over' ? 'Again!' : 'Go!'}<small><kbd>Enter</kbd></small></button>
            {me.level !== 'little' && <p className="gp-keys"><kbd>↓</kbd> climb <kbd>↑</kbd> dive <kbd>←</kbd><kbd>→</kbd> turn · <kbd>Space</kbd> {game === 'rush' ? 'boost' : 'fire'} · or hold a finger where you want to go</p>}
            {rows.length > 0 && (
              <ol className="gp-board" aria-label="Best scores">{rows.map((r) => <li key={r.icon}><span>{r.icon}</span><span>{MEDALS[r.medal] || '·'}</span><b>{r.score.toLocaleString('en-US')}</b><small>{levelOf(r.level).name}</small></li>)}</ol>
            )}
            <ul className="gp-stickers" aria-label="Stickers">{STICKERS.map((s) => { const has = me.stickers.includes(s.id); return <li key={s.id} className={has ? 'on' : ''} title={`${s.name}: ${s.how}`} aria-label={`${s.name}: ${s.how}${has ? ' (got it)' : ''}`}>{has ? s.icon : '?'}</li>; })}</ul>
            <footer>
              {game === 'rush' && stage === 'over' && <button type="button" className="st-done" onClick={() => go(true)}>New course</button>}
              <button type="button" className="st-done" onClick={onExit}>All games</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
