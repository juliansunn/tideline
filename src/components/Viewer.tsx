'use client';

import { useEffect, useRef, useState } from 'react';
import { Engine, type Snapshot } from '@/sim/engine';
import { FT } from '@/sim/physics';
import type { RegionInfo, TideWindow, WavesPayload } from '@/sim/types';
import type { MarineHourLike } from '@/sim/waves';

async function getJSON<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || body.error || `${url} failed (${res.status})`);
  return body as T;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

const SPEEDS = [
  { value: 1800, label: '30 min/s' },
  { value: 3600, label: '1 h/s' },
  { value: 10800, label: '3 h/s' },
];

export default function Viewer({ regionId }: { regionId: string }) {
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [meta, setMeta] = useState<{ name: string; demo: boolean; sources: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const base = `/regions/${regionId}`;
    (async () => {
      const [info, terrainBuf, tides, waves] = await Promise.all([
        getJSON<RegionInfo>(`${base}/region.json`),
        fetch(`${base}/terrain.f32`).then((r) => {
          if (!r.ok) throw new Error('Terrain download failed');
          return r.arrayBuffer();
        }),
        getJSON<TideWindow>(`/api/tides?region=${regionId}`),
        getJSON<WavesPayload>(`/api/waves?region=${regionId}`).catch((err: Error) => ({ error: err.message })),
      ]);
      const imagery = info.terrain.imagery ? await loadImage(`${base}/imagery.jpg`) : null;
      if (cancelled || !sceneRef.current || !chartRef.current) return;
      const { region, terrain } = info;
      setMeta({
        name: region.name,
        demo: info.demo,
        sources:
          `Elevation: ${terrain.sources.join('; ')}. Tides: ${tides.method}, station ${tides.station}. ` +
          `Datums: ${region.datum_source}.` + (terrain.imagery ? ' Imagery: USGS NAIP.' : ''),
      });
      const engine = new Engine(sceneRef.current, chartRef.current,
        { info, elev: new Float32Array(terrainBuf), tides, waves, imagery }, setSnap);
      engineRef.current = engine;
      if (process.env.NODE_ENV !== 'production') (window as unknown as { __tideline: Engine }).__tideline = engine;
      // Swell partitions over time (Open-Meteo), for the region's centre. Optional.
      const [w, s, e, n] = region.bbox;
      getJSON<{ marine: { hourly: MarineHourLike[] } | null }>(`/api/conditions?lat=${((s + n) / 2).toFixed(4)}&lon=${((w + e) / 2).toFixed(4)}`)
        .then((c) => {
          if (!cancelled && c.marine) engine.setForecast(c.marine.hourly);
        })
        .catch((err: Error) => console.warn('wave forecast unavailable:', err.message));
    })().catch((err: Error) => {
      console.error(err);
      if (!cancelled) setError(`Tideline could not start: ${err.message}`);
    });
    setSettingsOpen(window.innerWidth > 720);
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        engineRef.current?.togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [regionId]);

  const engine = () => engineRef.current;
  const s = snap;
  const playing = s?.mode === 'playing';

  return (
    <>
      <canvas id="scene" ref={sceneRef} aria-label="3D coastline with water level" />

      <header className="hud" aria-live="polite">
        <div className="brand">
          <h1>Tideline</h1>
          <span className="place">{meta?.name ?? 'Loading…'}</span>
          {meta?.demo && <span className="badge">DEMO DATA</span>}
        </div>
        <dl className="readouts">
          <div><dt>Tide</dt><dd>{s?.tide ?? '—'}</dd><dd className="sub">{s?.trend}</dd></div>
          <div><dt>Waves</dt><dd>{s?.waves ?? '—'}</dd><dd className="sub">{s?.swells}</dd><dd className="sub">{s?.buoy}</dd></div>
          <div><dt>Runup</dt><dd>{s?.runup ?? '—'}</dd><dd className="sub">{s?.reach}</dd></div>
        </dl>
        <p className="status" data-tone={s?.status.tone ?? ''}>{s?.status.text}</p>
        <ul className="legend" aria-label="Map key">
          <li><i className="sw water" />Sea at this tide</li>
          <li><i className="sw swash" />Wave runup</li>
          <li><i className="sw tidal" />Exposed intertidal</li>
          <li><i className="sw cut" />Low but cut off from the sea</li>
        </ul>
      </header>

      <details className="settings" open={settingsOpen} onToggle={(e) => setSettingsOpen(e.currentTarget.open)}>
        <summary>Layers &amp; waves</summary>
        <div className="settings-body">
          <label className="check">
            <input type="checkbox" checked={s?.layers.imagery ?? true} disabled={!s?.hasImagery}
              onChange={(e) => engine()?.setLayers({ imagery: e.target.checked })} /> Aerial imagery
          </label>
          <label className="check">
            <input type="checkbox" checked={s?.layers.intertidal ?? true}
              onChange={(e) => engine()?.setLayers({ intertidal: e.target.checked })} /> Intertidal zone
          </label>
          <label className="check">
            <input type="checkbox" checked={s?.layers.swash ?? true}
              onChange={(e) => engine()?.setLayers({ swash: e.target.checked })} /> Wave runup
          </label>
          <label className="range" htmlFor="opt-exag">Vertical exaggeration <span>{s?.exag ?? 2}×</span></label>
          <input type="range" id="opt-exag" min="1" max="6" step="0.5" value={s?.exag ?? 2}
            onChange={(e) => engine()?.setExag(Number(e.target.value))} />
          <label className="range" htmlFor="opt-wexag">Wave exaggeration <span>{s?.waveExag ?? 3}×</span></label>
          <input type="range" id="opt-wexag" min="1" max="5" step="0.5" value={s?.waveExag ?? 3}
            onChange={(e) => engine()?.setWaveExag(Number(e.target.value))} />
          <div className="row">
            <label className="inline" htmlFor="opt-wspeed">Wave motion</label>
            <select id="opt-wspeed" value={s?.waveSpeed ?? 1} onChange={(e) => engine()?.setWaveSpeed(Number(e.target.value))}>
              <option value={1}>Real time</option>
              <option value={0.5}>Slow ½×</option>
              <option value={0.25}>Slow ¼×</option>
            </select>
            <button type="button" onClick={() => engine()?.trueScale()}>True scale</button>
          </div>
          <label className="range" htmlFor="opt-hs">
            Offshore wave height <span>{s ? `${s.inputs.hs.toFixed(1)} m · ${(s.inputs.hs / FT).toFixed(0)} ft` : ''}</span>
          </label>
          <input type="range" id="opt-hs" min="0" max="8" step="0.1" value={s?.inputs.hs ?? 2}
            onChange={(e) => engine()?.setInputs({ hs: Number(e.target.value) })} />
          <label className="range" htmlFor="opt-period">Wave period <span>{s ? `${s.inputs.period} s` : ''}</span></label>
          <input type="range" id="opt-period" min="4" max="22" step="1" value={s?.inputs.period ?? 12}
            onChange={(e) => engine()?.setInputs({ period: Number(e.target.value) })} />
          <label className="range" htmlFor="opt-shelter">
            Bay shelter <span>{s ? `${Math.round(s.inputs.shelter * 100)}% reaches shore` : ''}</span>
          </label>
          <input type="range" id="opt-shelter" min="0.1" max="1" step="0.05" value={s?.inputs.shelter ?? 0.5}
            onChange={(e) => engine()?.setInputs({ shelter: Number(e.target.value) })} />
          <button type="button" disabled={!s?.inputs.manual} onClick={() => engine()?.resetInputs()}>Use forecast &amp; buoy</button>
          <p className="fine">{meta?.sources}</p>
        </div>
      </details>

      <section className="timeline" aria-label="Time">
        <div className="timebar">
          <div className="when"><span id="when">{s?.when ?? '—'}</span><span className="rel">{s?.rel}</span></div>
          <div className="buttons">
            <button type="button" disabled={!s || s.mode === 'live'} onClick={() => engine()?.goLive()}>Now</button>
            <button type="button" aria-pressed={playing} onClick={() => engine()?.togglePlay()}>{playing ? 'Pause' : 'Play'}</button>
            <select aria-label="Playback speed" defaultValue={3600} onChange={(e) => engine()?.setSpeed(Number(e.target.value))}>
              {SPEEDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>
        <canvas id="chart" ref={chartRef} tabIndex={0} aria-label="Tide curve; drag or use arrow keys to move through time" />
      </section>

      {s?.probe && (
        <div className="probe" role="dialog" aria-label="Spot details" style={{ left: s.probe.left, top: s.probe.top }}>
          <button type="button" className="close" aria-label="Close" onClick={() => engine()?.closeProbe()}>×</button>
          <div className="probe-elev">{s.probe.elev}</div>
          <div className="probe-state">{s.probe.state}</div>
          <div className="probe-spans">{s.probe.spans}</div>
        </div>
      )}

      <div className={`overlay${s ? ' done' : ''}`}><p>{error ?? 'Loading terrain…'}</p></div>
    </>
  );
}
