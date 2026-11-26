'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import type { GeoJSONSource, Map as MlMap, MapMouseEvent } from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import SearchBox from './SearchBox';
import { coordLabel, spotHref } from '@/lib/format';
import { loadCatalog } from '@/lib/places';

const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const VIEWS: Array<{ label: string; center: [number, number]; zoom: number }> = [
  { label: 'Lower 48', center: [-97, 38.5], zoom: 3.4 },
  { label: 'Alaska', center: [-152, 60], zoom: 3.2 },
  { label: 'Hawaii', center: [-157.4, 20.6], zoom: 6 },
  { label: 'Puerto Rico', center: [-65.9, 18.2], zoom: 7.2 },
  { label: 'Great Lakes', center: [-84.5, 44.5], zoom: 5 },
];

type Picked = { lat: number; lon: number; title: string; detail: string };

export default function NationalMap() {
  const router = useRouter();
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [counts, setCounts] = useState<{ stations: number; buoys: number } | null>(null);

  useEffect(() => {
    let disposed = false;
    (async () => {
      const [maplibregl, catalog] = await Promise.all([import('maplibre-gl'), loadCatalog()]);
      if (disposed || !el.current) return;
      maplibregl.setWorkerUrl('/vendor/maplibre/maplibre-gl-worker.mjs');
      const map = new maplibregl.Map({
        container: el.current,
        style: STYLE,
        center: VIEWS[0].center,
        zoom: VIEWS[0].zoom,
        attributionControl: { compact: true },
        renderWorldCopies: false,
      });
      mapRef.current = map;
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
        map.addSource('pick', { type: 'geojson', data: fc([]) });
        map.addLayer({
          id: 'stations-glow', type: 'circle', source: 'stations',
          paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3, 9, 10], 'circle-color': '#4fb4be', 'circle-opacity': 0.12, 'circle-blur': 1 },
        });
        map.addLayer({
          id: 'stations', type: 'circle', source: 'stations',
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, ['case', ['==', ['get', 'r'], 1], 2.2, 1.3], 9, ['case', ['==', ['get', 'r'], 1], 6, 4]],
            'circle-color': ['case', ['==', ['get', 'r'], 1], '#7fe3ea', '#3d98a3'],
            'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.6,
          },
        });
        map.addLayer({
          id: 'lakes', type: 'circle', source: 'lakes',
          paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2, 9, 6], 'circle-color': '#9fb6ff', 'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.6 },
        });
        map.addLayer({
          id: 'buoys', type: 'circle', source: 'buoys',
          paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 2.2, 9, 6], 'circle-color': '#f4c34f', 'circle-stroke-color': '#0b1218', 'circle-stroke-width': 0.8 },
        });
        map.addLayer({
          id: 'pick', type: 'circle', source: 'pick',
          paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#f4c34f', 'circle-stroke-width': 2.5 },
        });
      });

      const layers = ['buoys', 'lakes', 'stations'];
      map.on('mousemove', (e: MapMouseEvent) => {
        const hit = map.getLayer('stations') && map.queryRenderedFeatures(e.point, { layers }).length > 0;
        map.getCanvas().style.cursor = hit ? 'pointer' : 'crosshair';
      });
      map.on('click', (e: MapMouseEvent) => {
        const box: [[number, number], [number, number]] = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
        const [f] = map.getLayer('stations') ? map.queryRenderedFeatures(box, { layers }) : [];
        let p: Picked;
        if (f && f.geometry.type === 'Point') {
          const [lon, lat] = f.geometry.coordinates as [number, number];
          p = { lat, lon, title: String(f.properties.name), detail: String(f.properties.detail) };
        } else {
          p = { lat: e.lngLat.lat, lon: e.lngLat.lng, title: 'This spot', detail: coordLabel(e.lngLat.lat, e.lngLat.lng) };
        }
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

  return (
    <main className="national">
      <div className="map" ref={el} />
      <header className="national-top">
        <div className="brand-lockup">
          <h1>Tideline</h1>
          <p>Tides, swell and weather for the whole US coast</p>
        </div>
        <SearchBox />
      </header>
      <nav className="jump" aria-label="Regions">
        {VIEWS.map((v) => (
          <button key={v.label} type="button" onClick={() => mapRef.current?.flyTo({ center: v.center, zoom: v.zoom, duration: 1600 })}>{v.label}</button>
        ))}
      </nav>
      <aside className="map-key">
        <span><i className="dot harmonic" />Tide station</span>
        <span><i className="dot subordinate" />Subordinate station</span>
        <span><i className="dot buoy" />Wave buoy</span>
        <span><i className="dot lake" />Great Lakes gauge</span>
        {counts && <span className="fine">{counts.stations.toLocaleString()} stations · {counts.buoys} buoys · click anywhere</span>}
      </aside>
      {picked && (
        <div className="pick-card" role="dialog" aria-label="Selected spot">
          <button type="button" className="close" aria-label="Close" onClick={() => setPicked(null)}>×</button>
          <div className="pick-title">{picked.title}</div>
          <div className="pick-detail">{picked.detail}</div>
          <button type="button" className="primary" onClick={() => router.push(spotHref(picked.lat, picked.lon, picked.title === 'This spot' ? undefined : picked.title))}>
            See tides &amp; waves →
          </button>
          <button type="button" onClick={() => router.push(`/3d/${picked.lat.toFixed(4)},${picked.lon.toFixed(4)}${picked.title === 'This spot' ? '' : `?name=${encodeURIComponent(picked.title)}`}`)}>
            Fly into 3D →
          </button>
        </div>
      )}
    </main>
  );
}
