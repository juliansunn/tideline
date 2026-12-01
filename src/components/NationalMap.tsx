'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import type { GeoJSONSource, Map as MlMap, MapMouseEvent, Popup } from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import SearchBox from './SearchBox';
import { compass, coordLabel, spotHref } from '@/lib/format';
import { loadCatalog } from '@/lib/places';
import { predictAll } from '@/lib/tidePredict';
import {
  coastSegments, daylightLow, loadAlerts, loadCoast, loadSurf, maxRunupFt, maxSurfFt, RUNUP_KEY, STORM_KEY, stormColor, SURF_KEY, surfColor, surfFt,
  surfRange, TIDEPOOL_KEY, tidepoolColor, tideStationPoints, type CoastAlert, type CoastPoint, type CoastTides, type SurfData,
} from '@/lib/impactMap';

const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const VIEWS: Array<{ label: string; center: [number, number]; zoom: number }> = [
  { label: 'Lower 48', center: [-97, 38.5], zoom: 3.4 },
  { label: 'Alaska', center: [-152, 60], zoom: 3.2 },
  { label: 'Hawaii', center: [-157.4, 20.6], zoom: 6 },
  { label: 'Puerto Rico', center: [-65.9, 18.2], zoom: 7.2 },
  { label: 'Great Lakes', center: [-84.5, 44.5], zoom: 5 },
];

type View = 'surf' | 'tides' | 'storm' | 'stations';
const TABS: Array<{ id: View; label: string; hint: string }> = [
  { id: 'surf', label: 'Surf', hint: 'Forecast surf height on each stretch of coast' },
  { id: 'tides', label: 'Tide pools', hint: 'Lowest low tide in daylight, by day' },
  { id: 'storm', label: 'Storm', hint: 'Active NWS coastal flood and surf alerts' },
  { id: 'stations', label: 'Stations', hint: 'Tide stations and wave buoys' },
];
const STATION_LAYERS = ['buoys', 'lakes', 'stations', 'stations-glow'];

type Picked = { lat: number; lon: number; title: string; detail: string; extra?: string; named: boolean };

const fmtWhen = (t: number) => new Date(t * 1000).toLocaleString(undefined, { weekday: 'short', hour: 'numeric' });
const fmtTime = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const fmtDay = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { weekday: 'short' });
const ftLabel = (hundredths: number) => `${hundredths < 0 ? '−' : ''}${Math.abs(hundredths / 100).toFixed(1)} ft`;

export default function NationalMap() {
  const router = useRouter();
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const [ready, setReady] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [counts, setCounts] = useState<{ stations: number; buoys: number } | null>(null);
  const [view, setView] = useState<View>('surf');
  const [coast, setCoast] = useState<CoastPoint[] | null>(null);
  const [surf, setSurf] = useState<SurfData | null>(null);
  const [tides, setTides] = useState<CoastTides | null>(null);
  const [alerts, setAlerts] = useState<CoastAlert[] | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Bumped once GeoJSON sources finish parsing: feature-state needs features.
  const [coastLoaded, setCoastLoaded] = useState(false);
  const [tidesLoaded, setTidesLoaded] = useState(false);
  const tideDay = useRef('');
  // Event handlers are bound once; they read the latest state through this ref.
  const live = useRef({ view, step, surf, tides, alerts, coast });
  live.current = { view, step, surf, tides, alerts, coast };

  // Data: coast geometry and the surf forecast first, alerts and tides after.
  useEffect(() => {
    let off = false;
    loadCoast().then((c) => !off && setCoast(c.points));
    loadSurf()
      .then((s) => {
        if (off) return;
        setSurf(s);
        setStep(Math.max(0, Math.min(s.header.steps - 1, Math.floor((Date.now() / 1000 - s.header.t0) / s.header.step))));
      })
      .catch(() => !off && setError('Surf forecast unavailable right now'));
    const later = setTimeout(() => {
      loadAlerts().then((a) => !off && setAlerts(a.alerts), () => !off && setAlerts([]));
      // Tides are predicted here from NOAA harmonic constants: no API calls.
      const now = Date.now() / 1000;
      predictAll(now - 86400, now + 8 * 86400).then((t) => !off && setTides({ generated: Math.round(now), ...t }), () => {});
    }, 1200);
    return () => { off = true; clearTimeout(later); };
  }, []);

  useEffect(() => {
    let disposed = false;
    (async () => {
      const [maplibregl, catalog] = await Promise.all([import('maplibre-gl'), loadCatalog()]);
      if (disposed || !el.current) return;
      maplibregl.setWorkerUrl('/vendor/maplibre/maplibre-gl-worker.mjs');
      const map = new maplibregl.Map({
        container: el.current,
        style: STYLE,
        bounds: [[-125.5, 23.5], [-66, 49.5]],
        fitBoundsOptions: { padding: 24 },
        attributionControl: { compact: true },
        renderWorldCopies: false,
      });
      mapRef.current = map;
      if (process.env.NODE_ENV !== 'production') (window as unknown as { __map: MlMap }).__map = map;
      popupRef.current = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'impact-pop', offset: 10 });
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'bottom-right');
      setCounts({ stations: catalog.stations.length, buoys: catalog.buoys.length });

      const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
      const pt = (lon: number, lat: number, props: Record<string, unknown>): GeoJSON.Feature => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props,
      });
      map.on('load', () => {
        map.addSource('stations', { type: 'geojson', data: fc(catalog.stations.map((s) => pt(s.lon, s.lat, { name: s.name, detail: `${s.type === 'R' ? 'Harmonic' : 'Subordinate'} tide station ${s.id}${s.state ? ' · ' + s.state : ''}`, r: s.type === 'R' ? 1 : 0 }))) });
        map.addSource('lakes', { type: 'geojson', data: fc(catalog.gauges.filter((g) => g.greatLakes).map((g) => pt(g.lon, g.lat, { name: g.name, detail: `Great Lakes water-level gauge ${g.id}` }))) });
        map.addSource('buoys', { type: 'geojson', data: fc(catalog.buoys.map((b) => pt(b.lon, b.lat, { name: b.name || `Buoy ${b.id}`, detail: `Wave buoy ${b.id}` }))) });
        // tolerance 0: each 4 km segment is sub-pixel at low zoom and would be simplified away.
        map.addSource('coast', { type: 'geojson', data: fc([]), tolerance: 0 });
        map.addSource('tidepools', { type: 'geojson', data: fc([]) });
        map.addSource('pick', { type: 'geojson', data: fc([]) });
        const width = ['interpolate', ['linear'], ['zoom'], 3, 2.2, 6, 4, 10, 8];
        map.addLayer({
          id: 'coast-glow', type: 'line', source: 'coast',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': surfColor as never, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 7, 8, 18] as never, 'line-blur': 6, 'line-opacity': 0.35 },
        });
        map.addLayer({
          id: 'coast', type: 'line', source: 'coast',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': surfColor as never, 'line-width': width as never },
        });
        map.addLayer({
          id: 'tidepools', type: 'circle', source: 'tidepools', layout: { visibility: 'none' },
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, ['interpolate', ['linear'], ['coalesce', ['feature-state', 'low'], 9], -2, 6, 0, 3.5, 1.5, 2], 9, ['interpolate', ['linear'], ['coalesce', ['feature-state', 'low'], 9], -2, 13, 0, 8, 1.5, 5]] as never,
            'circle-color': tidepoolColor as never,
            'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.8,
          },
        });
        map.addLayer({
          id: 'stations-glow', type: 'circle', source: 'stations', layout: { visibility: 'none' },
          paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3, 9, 10], 'circle-color': '#4fb4be', 'circle-opacity': 0.12, 'circle-blur': 1 },
        });
        map.addLayer({
          id: 'stations', type: 'circle', source: 'stations', layout: { visibility: 'none' },
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, ['case', ['==', ['get', 'r'], 1], 2.2, 1.3], 9, ['case', ['==', ['get', 'r'], 1], 6, 4]],
            'circle-color': ['case', ['==', ['get', 'r'], 1], '#7fe3ea', '#3d98a3'],
            'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.6,
          },
        });
        map.addLayer({
          id: 'lakes', type: 'circle', source: 'lakes', layout: { visibility: 'none' },
          paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2, 9, 6], 'circle-color': '#9fb6ff', 'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.6 },
        });
        map.addLayer({
          id: 'buoys', type: 'circle', source: 'buoys', layout: { visibility: 'none' },
          paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.2, 9, 6], 'circle-color': '#f4c34f', 'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.8 },
        });
        map.addLayer({
          id: 'pick', type: 'circle', source: 'pick',
          paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#f4c34f', 'circle-stroke-width': 2.5 },
        });
        setReady(true);
      });

      const describe = (f: { layer: { id: string }; id?: string | number; properties: Record<string, unknown> }, lngLat: { lat: number; lng: number }): Picked | null => {
        const s = live.current;
        if (f.layer.id === 'coast' && s.coast) {
          const i = Number(f.id);
          const p = s.coast[i];
          if (!p) return null;
          if (s.view === 'storm') {
            const hit = (s.alerts ?? []).filter((a) => a.points.includes(i));
            const r = s.surf ? maxRunupFt(s.surf, s.step, s.step + 16, i) : -1;
            const runup = r >= 0 ? `Waves run up to ~${Math.round(r)} ft above the tide here (next 48 h, typical beach)` : '';
            const alertText = hit.length ? hit.map((a) => a.event).filter((e, k, l) => l.indexOf(e) === k).join(' · ') : 'No NWS coastal alerts';
            return { lat: p.lat, lon: p.lon, named: false, title: hit[0]?.event ?? (r >= 0 ? `Runup ~${Math.round(r)} ft` : 'No coastal alerts'), detail: runup ? `${alertText}<br>${runup}` : alertText, extra: hit[0]?.ends ? 'Until ' + new Date(hit[0].ends).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : undefined };
          }
          if (!s.surf) return null;
          const ft = surfFt(s.surf, s.step, i);
          const n = s.surf.node[i];
          const k = s.step * s.surf.header.nodes + n;
          const t = s.surf.header.t0 + s.step * s.surf.header.step;
          return { lat: p.lat, lon: p.lon, named: false, title: 'Surf ' + surfRange(ft), detail: `${s.surf.period[k]} s swell from ${compass(s.surf.dir[k] * 2)} · ${fmtWhen(t)}`, extra: `Shore faces ${compass(p.normal)} · ${coordLabel(p.lat, p.lon)}` };
        }
        if (f.layer.id === 'tidepools' && s.tides) {
          const i = Number(f.id);
          const { name, state, lat, lon } = s.tides.stations[i];
          const t = s.surf ? s.surf.header.t0 + s.step * s.surf.header.step : Date.now() / 1000;
          const d = daylightLow(s.tides.turns[i] ?? [], t, lat, lon);
          const dark = d?.low && Math.abs(d.low[0] - d.t) > 1800 ? ` (low ${ftLabel(d.low[1])} at ${fmtTime(d.low[0])}, in the dark)` : '';
          return { lat, lon, named: true, title: name, detail: d ? `${fmtDay(t)}: lowest in daylight ${ftLabel(Math.round(d.ft * 100))} at ${fmtTime(d.t)}${dark}` : `No predictions for ${fmtDay(t)}`, extra: `${state ? state + ' · ' : ''}Predicted from NOAA harmonics, MLLW` };
        }
        if (STATION_LAYERS.includes(f.layer.id)) return { lat: lngLat.lat, lon: lngLat.lng, named: true, title: String(f.properties.name), detail: String(f.properties.detail) };
        return null;
      };
      const hitLayers = () => (live.current.view === 'stations' ? ['buoys', 'lakes', 'stations'] : live.current.view === 'tides' ? ['tidepools', 'coast'] : ['coast']).filter((l) => map.getLayer(l));
      const near = (e: MapMouseEvent) => map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: hitLayers() });

      map.on('mousemove', (e: MapMouseEvent) => {
        const [f] = map.getLayer('coast') ? near(e) : [];
        map.getCanvas().style.cursor = f ? 'pointer' : 'crosshair';
        const d = f && live.current.view !== 'stations' ? describe(f as never, e.lngLat) : null;
        if (d && popupRef.current) popupRef.current.setLngLat(e.lngLat).setHTML(`<b>${d.title}</b><br>${d.detail}`).addTo(map);
        else popupRef.current?.remove();
      });
      map.on('mouseout', () => popupRef.current?.remove());
      map.on('click', (e: MapMouseEvent) => {
        const [f] = map.getLayer('coast') ? near(e) : [];
        const p = (f && describe(f as never, e.lngLat)) || { lat: e.lngLat.lat, lon: e.lngLat.lng, title: 'This spot', detail: coordLabel(e.lngLat.lat, e.lngLat.lng), named: false };
        setPicked(p);
        (map.getSource('pick') as GeoJSONSource | undefined)?.setData(fc([pt(p.lon, p.lat, {})]));
      });
    })();
    return () => {
      disposed = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  // Geometry into the map once both exist.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !coast) return;
    const done = (e: { sourceId?: string; isSourceLoaded?: boolean }) => {
      if (e.sourceId === 'coast' && e.isSourceLoaded) { map.off('sourcedata', done); setCoastLoaded(true); }
    };
    map.on('sourcedata', done);
    (map.getSource('coast') as GeoJSONSource).setData(coastSegments(coast));
    return () => { map.off('sourcedata', done); };
  }, [ready, coast]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !tides) return;
    const done = (e: { sourceId?: string; isSourceLoaded?: boolean }) => {
      if (e.sourceId === 'tidepools' && e.isSourceLoaded) { map.off('sourcedata', done); tideDay.current = ''; setTidesLoaded(true); }
    };
    map.on('sourcedata', done);
    (map.getSource('tidepools') as GeoJSONSource).setData(tideStationPoints(tides));
    return () => { map.off('sourcedata', done); };
  }, [ready, tides]);

  const alertRank = useMemo(() => {
    if (!coast || !alerts) return null;
    const r = new Uint8Array(coast.length);
    for (const a of alerts) for (const i of a.points) r[i] = Math.max(r[i], a.rank);
    return r;
  }, [coast, alerts]);

  // Layer visibility and colours per view.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const vis = (id: string, on: boolean) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    for (const l of STATION_LAYERS) vis(l, view === 'stations');
    vis('coast', view !== 'stations');
    vis('coast-glow', view === 'surf' || view === 'storm');
    vis('tidepools', view === 'tides');
    const color = view === 'storm' ? stormColor : view === 'tides' ? '#2a3a47' : surfColor;
    map.setPaintProperty('coast', 'line-color', color as never);
    map.setPaintProperty('coast-glow', 'line-color', color as never);
    map.setPaintProperty('coast-glow', 'line-opacity', (view === 'storm' ? ['case', ['>', ['coalesce', ['feature-state', 'a'], 0], 0], 0.5, 0] : 0.35) as never);
    popupRef.current?.remove();
  }, [ready, view]);

  // Per-sample values for the current step (feature-state: no data re-upload).
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !coast || !coastLoaded) return;
    if (view === 'surf' && surf) {
      for (let i = 0; i < coast.length; i++) map.setFeatureState({ source: 'coast', id: i }, { v: surfFt(surf, step, i) });
    } else if (view === 'storm' && alertRank) {
      for (let i = 0; i < coast.length; i++)
        map.setFeatureState({ source: 'coast', id: i }, { a: alertRank[i], v: surf ? maxSurfFt(surf, step, step + 16, i) : -1, r: surf ? maxRunupFt(surf, step, step + 16, i) : -1 });
    }
  }, [ready, view, step, surf, coast, alertRank, coastLoaded]);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !tides || view !== 'tides' || !tidesLoaded) return;
    const t = surf ? surf.header.t0 + step * surf.header.step : Date.now() / 1000;
    // Only recompute when the day changes, not every 3 h step.
    const day = new Date(t * 1000).toDateString();
    if (tideDay.current === day + tides.generated) return;
    tideDay.current = day + tides.generated;
    tides.turns.forEach((turns, i) => {
      const { lat, lon } = tides.stations[i];
      const d = daylightLow(turns ?? [], t, lat, lon);
      map.setFeatureState({ source: 'tidepools', id: i }, { low: d ? d.ft : 9 });
    });
  }, [ready, view, step, tides, surf, tidesLoaded]);

  const days = useMemo(() => {
    if (!surf) return [];
    const out: Array<{ label: string; first: number }> = [];
    for (let s = 0; s < surf.header.steps; s++) {
      const label = fmtDay(surf.header.t0 + s * surf.header.step);
      if (!out.length || out[out.length - 1].label !== label) out.push({ label, first: s });
    }
    return out;
  }, [surf]);
  const stepTime = surf ? surf.header.t0 + step * surf.header.step : null;
  const curDay = stepTime ? fmtDay(stepTime) : null;
  const alertGroups = useMemo(() => {
    const g = new Map<string, CoastAlert[]>();
    for (const a of alerts ?? []) g.set(a.event, [...(g.get(a.event) ?? []), a]);
    return [...g.entries()];
  }, [alerts]);
  const flyToAlert = (a: CoastAlert) => {
    if (!coast || !mapRef.current) return;
    let w = 180, s = 90, e = -180, n = -90;
    for (const i of a.points) { const p = coast[i]; w = Math.min(w, p.lon); e = Math.max(e, p.lon); s = Math.min(s, p.lat); n = Math.max(n, p.lat); }
    mapRef.current.fitBounds([[w, s], [e, n]], { padding: 120, maxZoom: 9, duration: 1400 });
  };
  const showTime = view === 'surf' || view === 'tides';

  return (
    <main className="national">
      <div className="map" ref={el} />
      <header className="national-top">
        <div className="brand-lockup">
          <h1>Tideline</h1>
          <p>Tides, swell and weather for the whole US coast</p>
        </div>
        <SearchBox />
        <nav className="views" aria-label="Map view">
          {TABS.map((t) => (
            <button key={t.id} type="button" title={t.hint} aria-pressed={view === t.id} className={view === t.id ? 'on' : ''} onClick={() => setView(t.id)}>{t.label}</button>
          ))}
        </nav>
      </header>
      <nav className={`jump${showTime ? ' raised' : ''}`} aria-label="Regions">
        {VIEWS.map((v) => (
          <button key={v.label} type="button" onClick={() => mapRef.current?.flyTo({ center: v.center, zoom: v.zoom, duration: 1600 })}>{v.label}</button>
        ))}
      </nav>
      <aside className={`map-key view-${view}`}>
        {view === 'stations' && (
          <>
            <span><i className="dot harmonic" />Tide station</span>
            <span><i className="dot subordinate" />Subordinate station</span>
            <span><i className="dot buoy" />Wave buoy</span>
            <span><i className="dot lake" />Great Lakes gauge</span>
            {counts && <span className="fine">{counts.stations.toLocaleString()} stations · {counts.buoys} buoys · click anywhere</span>}
          </>
        )}
        {view === 'surf' && (
          <>
            <b>Surf height</b>
            <div className="ramp" style={{ background: `linear-gradient(90deg, ${SURF_KEY.map(([v, c]) => `${c} ${(v / 25) * 100}%`).join(', ')})` }} />
            <div className="ramp-labels"><span>0</span><span>6</span><span>15</span><span>25 ft</span></div>
            <span className="fine">{surf ? 'Open-Meteo swell forecast × shore exposure' : error ?? 'Loading forecast…'}</span>
          </>
        )}
        {view === 'tides' && (
          <>
            <b>Lowest tide in daylight · {curDay ?? 'today'}</b>
            <div className="ramp" style={{ background: `linear-gradient(90deg, ${TIDEPOOL_KEY.map(([v, c]) => `${c} ${((v + 2) / 3.5) * 100}%`).join(', ')})` }} />
            <div className="ramp-labels"><span>−2</span><span>−1</span><span>0</span><span>+1.5 ft</span></div>
            <span className="fine">{tides ? 'Bigger, purple dots = better tidepooling (MLLW)' : 'Predicting tides…'}</span>
          </>
        )}
        {view === 'storm' && (
          <>
            <b>Coastal alerts now</b>
            {STORM_KEY.map(([c, l]) => <span key={l}><i className="dot" style={{ background: c }} />{l}</span>)}
            <b className="sub-head">Wave runup, next 48 h</b>
            <div className="ramp" style={{ background: `linear-gradient(90deg, ${RUNUP_KEY.map(([v, c]) => `${c} ${(v / 18) * 100}%`).join(', ')})` }} />
            <div className="ramp-labels"><span>0</span><span>4</span><span>8</span><span>12</span><span>18 ft</span></div>
            {alerts === null && <span className="fine">Loading NWS alerts…</span>}
            {alerts && !alerts.length && <span className="fine">No active coastal alerts</span>}
            <div className="alert-list">
              {alertGroups.map(([event, list]) => (
                <button key={event} type="button" onClick={() => flyToAlert(list[0])}>
                  {event} <em>{list.length}</em>
                </button>
              ))}
            </div>
          </>
        )}
      </aside>
      {showTime && surf && (
        <div className="map-time" role="group" aria-label="Forecast time">
          <div className="days">
            {days.map((d) => (
              <button key={d.first} type="button" className={d.label === curDay ? 'on' : ''} onClick={() => setStep(Math.min(surf.header.steps - 1, d.first + (step % 8)))}>{d.label}</button>
            ))}
          </div>
          <div className="slide">
            <input type="range" min={0} max={surf.header.steps - 1} value={step} onChange={(e) => setStep(Number(e.target.value))} aria-label="Forecast hour" />
            <span className="when">{view === 'tides' ? curDay : stepTime && fmtWhen(stepTime)}</span>
          </div>
        </div>
      )}
      {picked && (
        <div className={`pick-card${showTime ? ' raised' : ''}`} role="dialog" aria-label="Selected spot">
          <button type="button" className="close" aria-label="Close" onClick={() => setPicked(null)}>×</button>
          <div className="pick-title">{picked.title}</div>
          <div className="pick-detail">{picked.detail}</div>
          {picked.extra && <div className="pick-detail">{picked.extra}</div>}
          <button type="button" className="primary" onClick={() => router.push(spotHref(picked.lat, picked.lon, picked.named ? picked.title : undefined))}>
            See tides &amp; waves →
          </button>
          <button type="button" onClick={() => router.push(`/3d/${picked.lat.toFixed(4)},${picked.lon.toFixed(4)}${picked.named ? `?name=${encodeURIComponent(picked.title)}` : ''}`)}>
            Fly into 3D →
          </button>
          <button type="button" onClick={() => router.push(`/explore/${picked.lat.toFixed(4)},${picked.lon.toFixed(4)}${picked.named ? `?name=${encodeURIComponent(picked.title)}` : ''}`)}>
            Explore along the coast →
          </button>
        </div>
      )}
    </main>
  );
}
