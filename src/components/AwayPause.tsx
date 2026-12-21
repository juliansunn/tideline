'use client';

import { useEffect, useState } from 'react';
import type { Engine } from '@/sim/engine';
import { IDLE_MS, pagePresence, type PresenceState } from '@/lib/presence';

/**
 * Pauses the world when nobody is watching (presence.ts): the tab in the
 * background, or no input for a while (sooner while flying). Paused, nothing
 * streams or polls. A warning counts down first; the first key or click after
 * pausing only resumes, so it doesn't also steer.
 */
export function AwayPause({ engineRef, flying, ready }: { engineRef: { current: Engine | null }; flying: boolean; ready: boolean }) {
  const [state, setState] = useState<PresenceState>('here');
  const [left, setLeft] = useState(0);

  useEffect(() => {
    const p = pagePresence();
    p.setLimit(flying ? IDLE_MS.fly : IDLE_MS.explore);
    const apply = (s: PresenceState) => {
      // Flying: back from another tab, wait for go rather than carry on mid-air.
      if (s === 'hidden' && flying) p.sleep();
      const e = engineRef.current;
      if (p.active) e?.resume();
      else e?.pause();
      setState(s);
      setLeft(p.leftMs);
    };
    apply(p.state);
    return p.subscribe(apply);
  }, [engineRef, flying, ready]);

  // The countdown.
  useEffect(() => {
    if (state !== 'warning') return;
    const p = pagePresence();
    const id = window.setInterval(() => setLeft(p.leftMs), 250);
    return () => window.clearInterval(id);
  }, [state]);

  // Paused: the first key wakes and goes no further (Esc would land the plane).
  useEffect(() => {
    if (state !== 'away') return;
    const wake = (e: KeyboardEvent) => {
      if (e.repeat || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pagePresence().wake();
    };
    window.addEventListener('keydown', wake, { capture: true });
    return () => window.removeEventListener('keydown', wake, { capture: true });
  }, [state]);

  if (state === 'warning') {
    return (
      <div className="away-warning" role="status" aria-live="polite">
        <span>{flying ? 'Still flying?' : 'Still there?'} Pausing in {Math.ceil(left / 1000)} s</span>
        <button type="button" onClick={() => pagePresence().wake()}>I&apos;m here</button>
      </div>
    );
  }
  if (state !== 'away') return null;
  return (
    <div className="away-pause" role="dialog" aria-modal="true" aria-labelledby="away-title" onPointerDown={(e) => { e.preventDefault(); pagePresence().wake(); }}>
      <div className="away-card">
        <h2 id="away-title">{flying ? 'Flight paused' : 'Paused'}</h2>
        <p>{flying ? 'Your plane is holding right where you left it.' : 'The world stopped updating while you were away.'}</p>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
        <button type="button" className="primary" autoFocus>{flying ? 'Keep flying' : 'Continue'}</button>
        <small>or press any key</small>
      </div>
    </div>
  );
}
