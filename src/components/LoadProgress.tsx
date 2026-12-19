'use client';

import { useEffect, useRef, useState } from 'react';
import { loadProgress } from '@/lib/loadProgress';

/** The loading screen's bar and its one line (issue #62): the bar follows
 *  loadProgress() frame by frame without re-rendering; the line says what's
 *  happening now, or that nothing has moved for a while. At done it shows 100 %. */
export function LoadProgress({ text, done, error }: { text: string; done: boolean; error: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const [stall, setStall] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    if (done || error) return;
    const m = loadProgress();
    const el = fill.current;
    if (el) {
      // Take over from the CSS creep shown before the scripts ran, from where it is.
      const tf = getComputedStyle(el).transform;
      const v = tf && tf !== 'none' ? new DOMMatrixReadOnly(tf).a : 0;
      m.shown(performance.now());
      if (v > 0) m.floor(v);
      // Set before dropping the animation, or the fill snaps back to 0 for a frame.
      el.style.transform = `scaleX(${m.shown(performance.now())})`;
      el.style.animation = 'none';
    }
    let raf = 0, pct = -1, said = 0;
    const tick = () => {
      const t = performance.now();
      const v = m.shown(t);
      if (fill.current) fill.current.style.transform = `scaleX(${v})`;
      const p = Math.floor(v * 100);
      if (p !== pct && bar.current) { pct = p; bar.current.setAttribute('aria-valuenow', String(p)); }
      if (t - said > 250) { said = t; setStall(m.stalled(t)); setLabel(m.label); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [done, error]);
  useEffect(() => {
    if (!done) return;
    if (fill.current) fill.current.style.transform = 'scaleX(1)';
    bar.current?.setAttribute('aria-valuenow', '100');
  }, [done]);
  return (
    <>
      <div ref={bar} className="load-bar" role="progressbar" aria-label="Loading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={0} hidden={error}>
        <span ref={fill} />
      </div>
      <p>{error || done ? text : stall ? `${stall} Slow network?` : label ?? text}</p>
    </>
  );
}

/** A thin bar under the place chip while map detail streams in, from the
 *  HUD's tile text: "n/9 tiles" (the window), or "N tiles" still wanted (the
 *  quadtree: done against the most wanted since it was last empty). */
export function TileBar({ text }: { text: string | null }) {
  const [peak, setPeak] = useState(0);
  const of = text && /^(\d+)\/(\d+)/.exec(text), n = text && /^(\d+) tiles/.exec(text);
  const left = n ? Number(n[1]) : 0, want = text ? Math.max(peak, left) : 0;
  if (want !== peak) setPeak(want);
  if (!text) return null;
  const f = of ? Number(of[1]) / Number(of[2]) : n && want ? 1 - left / want : 0;
  return <span className="tile-bar" aria-hidden="true"><span style={{ transform: `scaleX(${f})` }} /></span>;
}
