'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SearchBox from './SearchBox';
import type { Conditions } from '@/data/conditions';
import type { MarineHour, WeatherHour } from '@/data/openmeteo';
import { REGIONS } from '@/data/regions';
import { ForecastChart, windColor, type ForecastData } from '@/sim/forecastChart';
import { tideAt, tideTrend } from '@/sim/physics';
import { compass, coordLabel, degF, ft, kt, miles, mph, sky } from '@/lib/format';

const SPEEDS = [
  { value: 3600, label: '1 h/s' },
  { value: 3 * 3600, label: '3 h/s' },
  { value: 12 * 3600, label: '12 h/s' },
];

function nearestHour<T extends { t: number }>(rows: T[] | undefined, t: number): T | null {
  if (!rows?.length) return null;
  let best = rows[0];
  for (const r of rows) if (Math.abs(r.t - t) < Math.abs(best.t - t)) best = r;
  return Math.abs(best.t - t) <= 5400 ? best : null;
}

function Arrow({ deg, color = 'currentColor' }: { deg: number | null | undefined; color?: string }) {
  if (deg == null) return null;
  // Meteorological "from" direction: the arrow points where the wind or swell is going.
  return (
    <svg className="arrow" viewBox="0 0 24 24" aria-hidden style={{ transform: `rotate(${deg + 180}deg)` }}>
      <path d="M12 3 L18 15 L12 12 L6 15 Z" fill={color} />
    </svg>
  );
}

function regionAt(lat: number, lon: number) {
  return Object.values(REGIONS).find(({ bbox: [w, s, e, n] }) => lon >= w - 0.03 && lon <= e + 0.03 && lat >= s - 0.03 && lat <= n + 0.03) ?? null;
}

export default function SpotView({ lat, lon, name }: { lat: number; lon: number; name?: string }) {
  const [data, setData] = useState<Conditions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [t, setT] = useState(() => Date.now() / 1000);
  const [mode, setMode] = useState<'live' | 'paused' | 'playing'>('live');
  const [speed, setSpeed] = useState(3 * 3600);
  const canvas = useRef<HTMLCanvasElement>(null);
  const chart = useRef<ForecastChart | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    let stale = false;
    setData(null);
    setError(null);
    // The API snaps to a 0.05° grid; ask for the snapped point to skip the redirect.
    const s = (x: number) => Math.round(x * 20) / 20;
    fetch(`/api/conditions?lat=${s(lat)}&lon=${s(lon)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`conditions failed (${r.status})`);
        return (await r.json()) as Conditions;
      })
      .then((c) => !stale && setData(c))
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [lat, lon]);

  const range = useMemo(() => {
    const now = Date.now() / 1000;
    return { start: now - 12 * 3600, end: now + 7 * 86400 - 3600 };
  }, [data]);

  const onScrub = useCallback((x: number) => {
    setMode('paused');
    setT(x);
  }, []);

  useEffect(() => {
    if (!data || !canvas.current) return;
    const tz = data.spot.tz;
    const c = new ForecastChart(canvas.current, { timeZone: tz, onScrub });
    const sun = data.weather?.sun ?? [];
    const nights: Array<[number, number]> = [];
    for (let i = 0; i < sun.length; i++) nights.push([sun[i].set, sun[i + 1]?.rise ?? sun[i].set + 12 * 3600]);
    if (sun[0]) nights.unshift([sun[0].rise - 12 * 3600, sun[0].rise]);
    const fd: ForecastData = {
      ...range,
      tide: data.tide ? { curve: data.tide.window.curve, turns: data.tide.window.turns, observed: data.tide.observed, mhhw: data.tide.datums.mhhw } : undefined,
      lake: data.lake ? { observed: data.lake.observed } : undefined,
      waves: data.marine?.hourly.map((h) => ({ t: h.t, sea: h.sea.h, swell: h.swell.h })),
      wind: data.weather?.hourly.map((h) => ({ t: h.t, ms: h.windMs, dir: h.windDir })),
      nights,
    };
    c.data = fd;
    chart.current = c;
    const draw = () => {
      c.t = tRef.current;
      c.now = Date.now() / 1000;
      c.draw();
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, [data, range, onScrub]);

  // Clock: live follows wall time; playing advances by speed; both redraw the strip.
  useEffect(() => {
    let raf = 0;
    let prev = performance.now();
    let lastSet = 0;
    const tick = (ms: number) => {
      const dt = (ms - prev) / 1000;
      prev = ms;
      let next = tRef.current;
      if (mode === 'live') next = Date.now() / 1000;
      else if (mode === 'playing') {
        next += dt * speed;
        if (next > range.end) next = range.start;
      }
      next = Math.min(range.end, Math.max(range.start, next));
      tRef.current = next;
      if (chart.current) {
        chart.current.t = next;
        chart.current.now = Date.now() / 1000;
        chart.current.draw();
      }
      if (ms - lastSet > (mode === 'playing' ? 60 : 1000)) {
        lastSet = ms;
        setT(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mode, speed, range]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setMode((m) => (m === 'playing' ? 'paused' : 'playing'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tz = data?.spot.tz ?? 'UTC';
  const fmt = useMemo(() => ({
    when: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
    hm: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }),
    dayHm: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }),
  }), [tz]);

  const region = regionAt(lat, lon);
  const title = name ?? (data?.tide ? `Near ${data.tide.station.name}` : data?.lake ? `Near ${data.lake.gauge.name}` : coordLabel(lat, lon));
  const nowS = Date.now() / 1000;
  const diffH = (t - nowS) / 3600;
  const rel = mode === 'live' ? 'Live' : Math.abs(diffH) < 0.1 ? 'Now' : diffH > 0 ? `in ${diffH < 48 ? diffH.toFixed(1) + ' h' : (diffH / 24).toFixed(1) + ' days'}` : `${(-diffH).toFixed(1)} h ago`;

  // Values at the playhead.
  const level = data?.tide ? tideAt(data.tide.window.curve, t) : data?.lake ? tideAt(data.lake.observed, t) : null;
  const trend = data?.tide ? tideTrend(data.tide.window.turns, t) : null;
  const obs = data?.tide?.observed;
  const lastObs = obs?.length ? obs[obs.length - 1] : null;
  const surge = lastObs && data?.tide ? lastObs.h - (tideAt(data.tide.window.curve, lastObs.t) ?? lastObs.h) : null;
  const m: MarineHour | null = nearestHour(data?.marine?.hourly, t);
  const wx: WeatherHour | null = nearestHour(data?.weather?.hourly, t);
  const sunDay = data?.weather?.sun.find((s) => s.rise <= t + 12 * 3600 && t - 12 * 3600 <= s.set) ?? null;
  const live = mode === 'live' || Math.abs(diffH) < 0.5;

  return (
    <main className="spot">
      <header className="spot-top">
        <Link href="/" className="brand-sm">Tideline</Link>
        <SearchBox />
      </header>

      <section className="spot-head">
        <div>
          <h2>{title}</h2>
          <p>
            {coordLabel(lat, lon)}
            {data?.tide && <> · Tides from NOAA {data.tide.station.id} ({data.tide.station.distanceKm.toFixed(0)} km)</>}
            {data?.moon && <> · {data.moon.name}{data.moon.cycle && data.tide ? ` · ${data.moon.cycle} tides` : ''}</>}
          </p>
        </div>
        {region ? <Link className="primary" href={`/s/${region.id}`}>Open 3D coast →</Link>
          : data?.tide && data.tide.station.distanceKm < 60 ? <Link className="primary" href={`/3d/${lat.toFixed(4)},${lon.toFixed(4)}${name ? `?name=${encodeURIComponent(name)}` : ''}`}>Open 3D coast →</Link> : null}
      </section>

      {data?.alerts.length ? (
        <section className="alerts" aria-label="NWS alerts">
          {data.alerts.slice(0, 4).map((a) => (
            <div key={a.url} className={`alert sev-${a.severity.toLowerCase()}`}>
              <strong>{a.event}</strong>
              <span>{a.ends ? `until ${fmt.dayHm.format(new Date(a.ends))}` : ''}</span>
            </div>
          ))}
        </section>
      ) : null}

      {error && <p className="spot-error">Could not load conditions: {error}</p>}
      {!data && !error && <p className="spot-loading">Gathering tides, swell and weather…</p>}

      {data && (
        <section className="cards">
          <article className="card">
            <h3>{data.lake ? 'Water level' : 'Tide'}</h3>
            {level !== null ? (
              <>
                <div className="big">{ft(level)}</div>
                {trend && <p>{trend.rising ? 'Rising' : 'Falling'} · {trend.next.kind === 'H' ? 'high' : 'low'} {ft(trend.next.h)} at {fmt.hm.format(new Date(trend.next.t * 1000))}</p>}
                {data.lake && <p>Above Low Water Datum · gauge {data.lake.gauge.id} · no astronomical tide on the Great Lakes</p>}
                {live && surge !== null && Math.abs(surge) >= 0.03 && (
                  <p className={surge > 0 ? 'warn' : ''}>Running {ft(Math.abs(surge))} {surge > 0 ? 'above' : 'below'} prediction now</p>
                )}
              </>
            ) : (
              <p>No tide station within 150 km.</p>
            )}
          </article>

          <article className="card wide">
            <h3>Waves</h3>
            {m && m.sea.h !== null ? (
              <>
                <div className="big">{ft(m.sea.h)} <small>{m.sea.p ? `${m.sea.p.toFixed(0)} s` : ''}</small></div>
                <ul className="swells">
                  {[['Swell', m.swell], ['2nd swell', m.swell2], ['Wind waves', m.wind]].map(([label, p]) => {
                    const part = p as MarineHour['swell'];
                    if (part.h === null || part.h < 0.05) return null;
                    return (
                      <li key={label as string}>
                        <Arrow deg={part.d} color="var(--sea)" />
                        <span>{label as string}</span>
                        <b>{ft(part.h)} · {part.p?.toFixed(0)} s</b>
                        <em>{compass(part.d)} {part.d?.toFixed(0)}°</em>
                      </li>
                    );
                  })}
                </ul>
                {live && data.buoy && (
                  <p>Buoy {data.buoy.buoy} ({data.buoy.distanceKm.toFixed(0)} km): {ft(data.buoy.hs)}{data.buoy.period ? ` @ ${data.buoy.period} s` : ''}{data.buoy.direction != null ? ` from ${compass(data.buoy.direction)}` : ''}, {Math.round((nowS - data.buoy.observed) / 60)} min ago</p>
                )}
              </>
            ) : (
              <p>No wave forecast for this point. Try a spot on the open coast.</p>
            )}
          </article>

          <article className="card">
            <h3>Wind</h3>
            {wx?.windMs != null ? (
              <>
                <div className="big" style={{ color: windColor(wx.windMs) }}>
                  <Arrow deg={wx.windDir} color={windColor(wx.windMs)} /> {kt(wx.windMs)}
                </div>
                <p>From {compass(wx.windDir)} · gusts {kt(wx.gustMs)} · {mph(wx.windMs)}</p>
              </>
            ) : <p>—</p>}
          </article>

          <article className="card">
            <h3>Weather</h3>
            {wx ? (
              <>
                <div className="big">{degF(wx.airC)} <small>{sky(wx.code, wx.cloud)}</small></div>
                <p>Cloud {wx.cloud ?? '—'}% · visibility {miles(wx.visKm)}{wx.precipMm ? ` · ${wx.precipMm.toFixed(1)} mm/h` : ''}</p>
              </>
            ) : <p>—</p>}
          </article>

          <article className="card">
            <h3>Water</h3>
            <div className="big">{degF(m?.sst ?? data.buoy?.water_temp_c)}</div>
            <p>{m?.sst != null ? 'Sea surface, wave model' : data.buoy?.water_temp_c != null ? `Buoy ${data.buoy.buoy}` : 'No reading'}</p>
          </article>

          <article className="card">
            <h3>Sun</h3>
            {sunDay ? (
              <>
                <div className="big">{fmt.hm.format(new Date(sunDay.rise * 1000))}</div>
                <p>Sunrise · sunset {fmt.hm.format(new Date(sunDay.set * 1000))}</p>
              </>
            ) : <p>—</p>}
          </article>
        </section>
      )}

      <section className="forecast" aria-label="Seven-day forecast">
        <div className="timebar">
          <div className="when">
            <span id="when">{data ? fmt.when.format(new Date(t * 1000)) : '—'}</span>
            <span className="rel">{rel}</span>
          </div>
          <div className="buttons">
            <button type="button" disabled={mode === 'live'} onClick={() => { setMode('live'); setT(Date.now() / 1000); }}>Now</button>
            <button type="button" aria-pressed={mode === 'playing'} onClick={() => setMode((x) => (x === 'playing' ? 'paused' : 'playing'))}>
              {mode === 'playing' ? 'Pause' : 'Play'}
            </button>
            <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
              {SPEEDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>
        <canvas ref={canvas} className="forecast-chart" tabIndex={0} aria-label="Seven-day tide, wave and wind forecast; drag or use arrow keys to move through time" />
      </section>

      <footer className="sources">
        Tides: NOAA CO-OPS{data?.tide ? ` (${data.tide.window.method}; datums ${data.tide.datumSource})` : ''}. Waves and weather:{' '}
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> (CC BY 4.0), NOAA NDBC buoys. Alerts: NWS.
        Not for navigation or safety decisions.
      </footer>
    </main>
  );
}
