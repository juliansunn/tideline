'use client';

// World settings → Performance (issue #31): is it a data source that's slow,
// or the drawing? Reads the page's diagnostics (src/lib/diagnostics) twice a
// second while open; GPU timing runs only while this is mounted.

import { useEffect, useState } from 'react';
import { diag, type Summary } from '@/lib/diagnostics';
import { browserInfo, report } from '@/lib/diagnostics/report';

const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const msr = (v: number | null | undefined) => (v == null ? '–' : v < 10 ? v.toFixed(1) : v.toFixed(0));

export default function PerfPanel() {
  const [s, setS] = useState<Summary | null>(null);
  const [copy, setCopy] = useState<{ ok: boolean; text?: string } | null>(null);
  useEffect(() => {
    diag.gpuWanted = true;
    const read = () => setS(diag.summary());
    read();
    const id = window.setInterval(read, 500);
    return () => { window.clearInterval(id); diag.gpuWanted = false; };
  }, []);
  if (!s) return null;

  const doCopy = async () => {
    const text = report(diag.summary(), browserInfo());
    try { await navigator.clipboard.writeText(text); setCopy({ ok: true }); }
    catch { setCopy({ ok: false, text }); }
  };
  const f = s.frames, g = s.gpu, r = s.render;
  const work = Object.entries(s.work).filter(([, v]) => v > 0);
  const failing = s.providers.filter((p) => p.failed + p.timeouts > 0 || p.pending > 0);

  return (
    <div className="section-body perf">
      <div className="perf-startup" role="status" aria-live="polite">
        {s.firstView === null ? (
          <>
            <p><strong>{s.current}</strong> · {sec(s.now)} since the page opened</p>
            {s.waiting.slice(0, 3).map((w) => (
              <p key={w.p} className="perf-wait" data-slow={w.oldest > 8000 || undefined}>
                Waiting on {w.p}: {w.n} request{w.n === 1 ? '' : 's'}, oldest {sec(w.oldest)}
              </p>
            ))}
          </>
        ) : <p>First view in <strong>{sec(s.firstView)}</strong></p>}
        {s.terrain && <p className="fine">{s.terrain}</p>}
        {s.tiles && <p className="fine">Tiles: {s.tiles}</p>}
      </div>

      <dl className="readouts perf-readouts">
        <div><dt>Frame rate</dt><dd>{f.fps == null ? '–' : Math.round(f.fps)}</dd><dd className="sub">fps, last 5 s</dd></div>
        <div><dt>Frame time</dt><dd>{msr(f.interval?.p50)}</dd><dd className="sub">ms median · p95 {msr(f.interval?.p95)}</dd></div>
        <div><dt>GPU time</dt>
          {g.state === 'unavailable' ? <><dd>n/a</dd><dd className="sub">no GPU timers in this browser</dd></>
            : <><dd>{msr(g.stat?.p50)}</dd><dd className="sub">ms median · p95 {msr(g.stat?.p95)}</dd></>}
        </div>
      </dl>
      <p className="fine">
        Main-thread work {msr(f.cpu?.p50)} ms median, p95 {msr(f.cpu?.p95)}.
        {r && <> {r.api} · {r.gpu} · {r.width}×{r.height} px at {r.dpr}× · quality {r.quality}</>}
      </p>
      {work.length > 0 && <p className="fine">Still loading: {work.map(([k, v]) => `${k} ${v}`).join(', ')}</p>}

      <div className="perf-scroll">
      <table className="perf-table">
        <caption className="sr-only">Requests by data source</caption>
        <thead><tr><th scope="col">Source</th><th scope="col" title="Pending (oldest)">Waiting</th><th scope="col" title="Time to response: median / 95th percentile">ms</th><th scope="col">OK</th><th scope="col" title="Failed / timed out">Fail</th><th scope="col" title="Another source stood in">Fallbk</th></tr></thead>
        <tbody>
          {s.providers.map((p) => (
            <tr key={p.provider} data-bad={p.failed + p.timeouts > 0 || p.oldestMs > 8000 || undefined}>
              <th scope="row">{p.provider}</th>
              <td>{p.pending ? `${p.pending} · ${sec(p.oldestMs)}` : '–'}</td>
              <td>{p.p50 == null ? '–' : `${msr(p.p50)} / ${msr(p.p95)}`}</td>
              <td>{p.ok}</td>
              <td title={p.lastFailure ? `Last: ${p.lastFailure}` : undefined}>{p.failed + p.timeouts ? `${p.failed}${p.timeouts ? ` · ${p.timeouts} t/o` : ''}` : '–'}</td>
              <td>{p.fallbacks || '–'}</td>
            </tr>
          ))}
          {!s.providers.length && <tr><td colSpan={6}>No requests yet</td></tr>}
        </tbody>
      </table>
      </div>
      {failing.some((p) => p.lastFailure) && (
        <p className="fine">{failing.filter((p) => p.lastFailure).map((p) => `${p.provider}: ${p.lastFailure} ${sec(p.lastFailureAgoMs ?? 0)} ago`).join(' · ')}</p>
      )}

      <div className="row">
        <button type="button" onClick={() => void doCopy()}>Copy diagnostics</button>
        {copy?.ok && <span className="fine" role="status">Copied</span>}
      </div>
      {copy && !copy.ok && (
        <textarea className="perf-report" readOnly value={copy.text} aria-label="Diagnostics report: copy it from here" ref={(el) => el?.select()} />
      )}
      <p className="fine">Kept in this tab only. The report has no locations, addresses or keys.</p>
    </div>
  );
}
