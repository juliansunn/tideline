'use client';
// Seamless world prototype (phase A of docs/world-plan.md). Streams global
// terrain and imagery on a WGS84 globe with 3d-tiles-renderer (Apache-2.0),
// in plain Three.js so our water, waves and sky shaders can join later.
//   Terrain: AWS Terrain Tiles (Terrarium), free, no key.
//   Imagery: NASA GIBS Blue Marble far out, USGS NAIP-based imagery up close.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { sunPosition, toWorld } from '@/sim/sky';
import { createLabels, currentTilesUrl, type Place } from '@/world/labels';
import { createClouds, createSurfCoast, fetchConditions, summarize } from '@/world/live';
import { createCurrents } from '@/world/currents';
import { createDetail, detailUniforms } from '@/world/detail';
import { groundOrigin, patchGround } from '@/world/ground';
import SearchBox from '@/components/SearchBox';
import Link from 'next/link';

type Spot = { lat: number; lon: number; elev: number; surf: { text: string; km: number } | null; current: [number, number] | null; lines: string[] | null; error?: string };
type Layers = { clouds: boolean; surf: boolean; currents: boolean; labels: boolean; detail: boolean };
import { TilesRenderer, GlobeControls } from '3d-tiles-renderer/three';
import * as Plugins from '3d-tiles-renderer/plugins';
import { ImageOverlayPlugin, XYZTilesOverlay, TilesFadePlugin, UpdateOnChangePlugin } from '3d-tiles-renderer/plugins';

// Exported by the package but missing from its type declarations (0.5.4).
type TerrainPluginCtor = new (o: { url: string; maxZoom?: number; tileDimension?: number }) => object;
const TerrariumBase = (Plugins as unknown as { TerrariumMeshPlugin: TerrainPluginCtor }).TerrariumMeshPlugin;
// The source stores open sea as 0 m (no bathymetry near shore), which would
// z-fight with our sea surface: push sea level and below a few metres down,
// and clamp deeper sea floor so imagery isn't stretched down underwater cliffs.
class TerrariumMeshPlugin extends (TerrariumBase as unknown as new (o: object) => { decodeElevation(r: number, g: number, b: number): number }) {
  decodeElevation(r: number, g: number, b: number) {
    const v = r * 256 + g + b / 256 - 32768;
    return v <= 0.5 ? -40 : v; // deep enough to stay under the sea surface from far away
  }
}

// WGS84
const A = 6378137, E2 = 0.00669437999014;

/** Sea surface: a polar grid centred under the camera, wrapped exactly onto
 *  the WGS84 ellipsoid in the vertex shader (dense near the eye, out to the
 *  horizon). Placeholder for the wave renderer. */
function makeOcean() {
  const rings = 240, segs = 512; // fine enough that chords stay within metres of the ellipsoid out to the horizon
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const r = Math.pow(i / rings, 3);
    for (let j = 0; j <= segs; j++) {
      const a = (j / segs) * Math.PI * 2;
      pos.push(Math.cos(a) * r, Math.sin(a) * r, 0);
    }
  }
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      const a = i * (segs + 1) + j, b = a + segs + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uLat: { value: 0 }, uLon: { value: 0 }, uMaxAngle: { value: 0.1 },
      uSun: { value: new THREE.Vector3(0, 1, 0) }, uFogColor: { value: new THREE.Color() }, uFogDensity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform float uLat, uLon, uMaxAngle;
      varying vec3 vNormalW;
      varying vec3 vWorld;
      const float A = ${A.toFixed(1)};
      const float E2 = ${E2};
      void main() {
        // Offset from the nadir: angle along the surface, then bearing.
        float th = length(position.xy) * uMaxAngle;
        float br = atan(position.y, position.x);
        float lat0 = uLat, lon0 = uLon;
        float lat = asin(sin(lat0) * cos(th) + cos(lat0) * sin(th) * cos(br));
        float lon = lon0 + atan(sin(br) * sin(th) * cos(lat0), cos(th) - sin(lat0) * sin(lat));
        float N = A / sqrt(1.0 - E2 * sin(lat) * sin(lat));
        vec3 ecef = vec3(N * cos(lat) * cos(lon), N * cos(lat) * sin(lon), N * (1.0 - E2) * sin(lat));
        vec3 nrm = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
        vec4 w = modelMatrix * vec4(ecef, 1.0);
        vWorld = w.xyz;
        vNormalW = normalize(mat3(modelMatrix) * nrm);
        gl_Position = projectionMatrix * viewMatrix * w;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uSun, uFogColor;
      uniform float uFogDensity;
      varying vec3 vNormalW;
      varying vec3 vWorld;
      void main() {
        #include <logdepthbuf_fragment>
        vec3 n = normalize(vNormalW);
        vec3 v = normalize(cameraPosition - vWorld);
        float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 deep = vec3(0.03, 0.14, 0.22);
        vec3 sky = vec3(0.55, 0.68, 0.82);
        vec3 col = mix(deep * (0.15 + 0.85 * smoothstep(-0.1, 0.3, dot(n, uSun))), uFogColor, fres * 0.8);
        vec3 r = reflect(-v, n);
        col += vec3(1.0, 0.95, 0.85) * pow(max(dot(r, uSun), 0.0), 900.0) * 1.2;
        float d = length(cameraPosition - vWorld);
        float fog = 1.0 - exp(-pow(d * uFogDensity, 1.5));
        gl_FragColor = vec4(mix(col, uFogColor, fog), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  return mesh;
}

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const BLUE_MARBLE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg';
const USGS_IMAGERY = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
const DEG = Math.PI / 180;

export default function WorldView() {
  const host = useRef<HTMLDivElement>(null);
  const labelHost = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState('');
  const [picked, setPicked] = useState<Place | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [layers, setLayers] = useState<Layers>({ clouds: true, surf: true, currents: true, labels: true, detail: true });
  const flyRef = useRef<((lat: number, lon: number, height: number) => void) | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  useEffect(() => setPanelOpen(window.innerWidth > 720), []);
  const layersRef = useRef(layers);
  layersRef.current = layers;

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.setClearColor(0x0b1218);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, el.clientWidth / el.clientHeight, 1, 1e8);
    const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x404040, 1.2);
    scene.add(hemi);
    const sunDir = new THREE.Vector3(0, 1, 0);
    let lastSun = -1e9;
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    scene.add(sun, sun.target);

    const tiles = new TilesRenderer();
    tiles.registerPlugin(new TerrariumMeshPlugin({ url: TERRAIN, maxZoom: 15, tileDimension: 256 }));
    const clouds = createClouds();
    // US-only aerial imagery: fades in as you descend, so from orbit the
    // globe is Blue Marble + live clouds without a US-shaped patch.
    const usgs = new XYZTilesOverlay({ url: USGS_IMAGERY, levels: 17 });
    tiles.registerPlugin(new ImageOverlayPlugin({
      renderer,
      overlays: [
        new XYZTilesOverlay({ url: BLUE_MARBLE, levels: 9 }),
        usgs,
        ...(clouds.overlays as unknown as XYZTilesOverlay[]),
      ],
    }));
    let labels: ReturnType<typeof createLabels> | null = null;
    let disposed = false;
    let coast: Awaited<ReturnType<typeof createSurfCoast>> | null = null;
    createSurfCoast(tiles.ellipsoid).then((c) => {
      if (disposed) return;
      coast = c;
      ecef.add(c.line);
    }).catch((e) => console.warn('surf coast unavailable', e));
    let flow: Awaited<ReturnType<typeof createCurrents>> | null = null;
    createCurrents(tiles.ellipsoid).then((f) => {
      if (disposed) return;
      flow = f;
      ecef.add(f.lines);
    }).catch((e) => console.warn('currents unavailable', e));
    let detail: ReturnType<typeof createDetail> | null = null;
    currentTilesUrl().then((url) => {
      if (disposed) return;
      detail = createDetail(ecef, tiles.ellipsoid, url);
      labels = createLabels(url, labelHost.current!, camera, setPicked);
      tiles.registerPlugin(labels.plugin);
    });
    tiles.registerPlugin(new TilesFadePlugin());
    tiles.registerPlugin(new UpdateOnChangePlugin());
    tiles.group.rotation.x = -Math.PI / 2; // ECEF z-up -> three y-up
    scene.add(tiles.group);
    // Our own Earth-fixed (ECEF) layers. tiles.group only keeps its tile
    // children's transforms current, so mirror its matrix into a plain group.
    const ecef = new THREE.Group();
    ecef.matrixAutoUpdate = false;
    scene.add(ecef);
    const ocean = makeOcean();
    ecef.add(ocean);
    const oceanU = (ocean.material as THREE.ShaderMaterial).uniforms;
    // Haze: thicker the lower you fly, gone from orbit.
    const skyColor = new THREE.Color(0x9fb8d0);
    scene.fog = new THREE.FogExp2(skyColor, 0);
    tiles.setCamera(camera);
    tiles.setResolutionFromRenderer(camera, renderer);

    const controls = new GlobeControls(scene, camera, renderer.domElement);
    controls.setEllipsoid(tiles.ellipsoid, tiles.group);
    controls.enableDamping = true;

    // Start over the continental US.
    tiles.group.updateMatrixWorld(true);
    const p = new THREE.Vector3();
    tiles.ellipsoid.getCartographicToPosition(38 * DEG, -97 * DEG, 6.5e6, p);
    p.applyMatrix4(tiles.group.matrixWorld);
    camera.position.copy(p);
    camera.lookAt(new THREE.Vector3().setFromMatrixPosition(tiles.group.matrixWorld));

    // Tap (not drag) anywhere: what's here, and conditions right now.
    let down: [number, number] | null = null;
    const ray = new THREE.Raycaster();
    const onDown = (e: PointerEvent) => { down = [e.clientX, e.clientY]; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObject(tiles.group, true).find((x) => x.object !== ocean && x.object !== coast?.line);
      if (!hit) { setSpot(null); return; }
      const c = { lat: 0, lon: 0, height: 0 };
      tiles.ellipsoid.getPositionToCartographic(hit.point.clone().applyMatrix4(new THREE.Matrix4().copy(tiles.group.matrixWorld).invert()), c);
      const lat = c.lat / DEG, lon = c.lon / DEG;
      const surf = coast?.surfNear(lat, lon) ?? null;
      setPicked(null);
      setSpot({ lat, lon, elev: c.height, surf, current: flow?.sample(lat, lon) ?? null, lines: null });
      fetchConditions(lat, lon)
        .then((cond) => setSpot((s) => (s && s.lat === lat ? { ...s, lines: summarize(cond) } : s)))
        .catch((err: Error) => setSpot((s) => (s && s.lat === lat ? { ...s, lines: [], error: err.message } : s)));
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    // USGS imagery has no tiles offshore; those 404s surface as undecodable
    // images. Expected, so keep them out of the console.
    const quiet = (e: PromiseRejectionEvent) => {
      if (/could not be decoded/i.test(String((e.reason as Error)?.message ?? e.reason))) e.preventDefault();
    };
    window.addEventListener('unhandledrejection', quiet);

    const onResize = () => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      tiles.setResolutionFromRenderer(camera, renderer);
    };
    window.addEventListener('resize', onResize);

    const carto = { lat: 0, lon: 0, height: 0 };
    const inv = new THREE.Matrix4();
    let raf = 0, last = 0, lastFrame = performance.now();
    let lookLat = 38, lookLon = -97, lastDetail = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (flight) stepFlight(t);
      else controls.update();
      camera.updateMatrixWorld();
      ecef.matrix.copy(tiles.group.matrixWorld);
      ecef.matrixWorldNeedsUpdate = true;
      // Sea surface and haze follow the camera's position on the globe.
      inv.copy(tiles.group.matrixWorld).invert();
      tiles.ellipsoid.getPositionToCartographic(camera.position.clone().applyMatrix4(inv), carto);
      const h = Math.max(carto.height, 1);
      // From orbit the imagery's own ocean reads better than a far-off disc.
      ocean.visible = h < 400000;
      oceanU.uLat.value = carto.lat;
      oceanU.uLon.value = carto.lon;
      oceanU.uMaxAngle.value = Math.min(Math.PI / 2, Math.acos(A / (A + h)) + 0.02);
      // The real sun for this place and moment.
      if (t - lastSun > 1000) {
        lastSun = t;
        const [e, u, s] = toWorld(sunPosition(Date.now() / 1000, carto.lat / DEG, carto.lon / DEG));
        const cl = Math.cos(carto.lat), sl = Math.sin(carto.lat), co = Math.cos(carto.lon), so = Math.sin(carto.lon);
        sunDir.set(-so * e + cl * co * u + sl * co * s, co * e + cl * so * u + sl * so * s, sl * u - cl * s)
          .transformDirection(tiles.group.matrixWorld);
        const day = THREE.MathUtils.smoothstep(u, -0.1, 0.15);
        sun.intensity = 2.2 * day;
        detailUniforms.uNight.value = 1 - day;
        hemi.intensity = 0.35 + 1.1 * day;
        skyColor.setRGB(0.62 * day + 0.04, 0.72 * day + 0.06, 0.82 * day + 0.12);
      }
      sun.target.position.copy(camera.position);
      sun.position.copy(camera.position).addScaledVector(sunDir, 1000);
      oceanU.uSun.value.copy(sunDir);
      const density = h < 200000 ? 1 / (25000 + h * 12) : 0;
      (scene.fog as THREE.FogExp2).density = density;
      oceanU.uFogDensity.value = density;
      oceanU.uFogColor.value.copy(skyColor);
      const space = Math.min(1, h / 400000);
      renderer.setClearColor(new THREE.Color(0x0b1218).lerp(skyColor, 1 - space));
      const L = layersRef.current;
      clouds.setAltitude(h, L.clouds);
      usgs.opacity = THREE.MathUtils.clamp((450000 - h) / 250000, 0, 1);
      coast?.setView(h, el.clientWidth, el.clientHeight, L.surf);
      const dt = Math.min(0.05, (t - lastFrame) / 1000);
      lastFrame = t;
      // Degrees of latitude per pixel at the ground under the camera.
      const degPerPx = ((h * 2 * Math.tan((camera.fov * DEG) / 2)) / el.clientHeight) / 111320;
      // Particles gather around the view when zoomed in (radius ~ a screen width).
      flow?.focus(lookLat, lookLon, h < 300000 ? Math.max(0.05, degPerPx * el.clientWidth * 1.2) : 0);
      flow?.update(dt, degPerPx, L.currents, h);
      if (t - lastDetail > 400) {
        lastDetail = t;
        detail?.update(lookLat, lookLon, h, L.detail);
        if (h < 3000) {
          // Ground detail: origin snapped near the camera (1 km steps), new tiles patched.
          const o = camera.position.clone().applyMatrix4(inv);
          groundOrigin.set(Math.round(o.x / 1000) * 1000, Math.round(o.y / 1000) * 1000, Math.round(o.z / 1000) * 1000);
          tiles.group.traverse((m) => { if ((m as THREE.Mesh).isMesh) patchGround(m as THREE.Mesh); });
        }
      }
      // Lift the line layers off the sea with distance so depth precision
      // never lets the sea surface swallow them (a radial scale about the
      // Earth's centre; a few metres up close, ~1 km from 600 km up).
      const lift = 1 + Math.max(2, h * 0.0016) / A;
      coast?.line.scale.setScalar(lift);
      flow?.lines.scale.setScalar(lift);
      if (labelHost.current) labelHost.current.style.display = L.labels ? '' : 'none';
      tiles.update();
      renderer.render(scene, camera);
      if (L.labels) labels?.driver.place(camera, tiles.group.matrixWorld, el.clientWidth, el.clientHeight);
      if (t - last > 250) {
        last = t;
        // Where the screen centre meets the globe: a sphere with the local
        // Earth radius under the camera (the equatorial radius is ~20 km off).
        const o = camera.position.clone().applyMatrix4(inv), dir = new THREE.Vector3();
        camera.getWorldDirection(dir).transformDirection(inv);
        const R = tiles.ellipsoid.getCartographicToPosition(carto.lat, carto.lon, 0, new THREE.Vector3()).length();
        const bq = o.dot(dir), cq = o.lengthSq() - R * R, disc = bq * bq - cq;
        if (disc > 0) {
          const g = o.addScaledVector(dir, -bq - Math.sqrt(disc));
          const cc = { lat: 0, lon: 0, height: 0 };
          tiles.ellipsoid.getPositionToCartographic(g, cc);
          lookLat = cc.lat / DEG;
          lookLon = cc.lon / DEG;
        } else {
          lookLat = carto.lat / DEG;
          lookLon = carto.lon / DEG;
        }
        const alt = carto.height;
        setInfo(`${(carto.lat / DEG).toFixed(3)}, ${(carto.lon / DEG).toFixed(3)} · ${alt > 10000 ? (alt / 1000).toFixed(0) + ' km' : Math.round(alt) + ' m'} up · ${Math.round(tiles.loadProgress * 100)}% loaded`);
      }
    };
    raf = requestAnimationFrame(loop);
    // Debug/testing: put the camera south of (lat, lon) at a height, looking north at it.
    const lookAtPlace = (lat: number, lon: number, height: number, back = height * 1.2) => {
      const target = new THREE.Vector3(), eye = new THREE.Vector3(), up = new THREE.Vector3();
      tiles.ellipsoid.getCartographicToPosition(lat * DEG, lon * DEG, 0, target).applyMatrix4(tiles.group.matrixWorld);
      tiles.ellipsoid.getCartographicToPosition(lat * DEG - back / 6.371e6, lon * DEG, height, eye).applyMatrix4(tiles.group.matrixWorld);
      tiles.ellipsoid.getCartographicToNormal(lat * DEG, lon * DEG, up).transformDirection(tiles.group.matrixWorld);
      camera.position.copy(eye);
      camera.up.copy(up);
      camera.lookAt(target);
    };
    // Smooth flight: ease the eye and look-at point along the globe, rising
    // in the middle of long trips so you see where you're going.
    let flight: { t0: number; dur: number; from: { lat: number; lon: number; h: number }; to: { lat: number; lon: number; h: number } } | null = null;
    const flyTo = (lat: number, lon: number, height: number) => {
      const c = { lat: 0, lon: 0, height: 0 };
      tiles.ellipsoid.getPositionToCartographic(camera.position.clone().applyMatrix4(new THREE.Matrix4().copy(tiles.group.matrixWorld).invert()), c);
      const from = { lat: lookLat, lon: lookLon, h: c.height };
      const km = Math.hypot((lat - from.lat) * 111, (lon - from.lon) * 111 * Math.cos(lat * DEG));
      flight = { t0: performance.now(), dur: Math.min(6000, 1800 + km * 4), from, to: { lat, lon, h: height } };
    };
    flyRef.current = flyTo;
    const stepFlight = (now: number) => {
      if (!flight) return;
      const f = Math.min(1, (now - flight.t0) / flight.dur);
      const e = f < 0.5 ? 4 * f * f * f : 1 - Math.pow(-2 * f + 2, 3) / 2;
      const { from, to } = flight;
      const km = Math.hypot((to.lat - from.lat) * 111, (to.lon - from.lon) * 111);
      const arc = Math.sin(Math.PI * e) * Math.min(1500000, km * 600);
      const hh = Math.exp(Math.log(Math.max(from.h, 50)) * (1 - e) + Math.log(to.h) * e) + arc;
      lookAtPlace(from.lat + (to.lat - from.lat) * e, from.lon + (to.lon - from.lon) * e, hh, hh * 1.3);
      if (f >= 1) flight = null;
    };
    const at = new URLSearchParams(location.search).get('at')?.split(',').map(Number);
    if (at && at.length >= 2 && at.every(Number.isFinite)) lookAtPlace(at[0], at[1], at[2] ?? 4000, (at[2] ?? 4000) * 1.3);
    renderer.domElement.addEventListener('pointerdown', () => { flight = null; });

    (window as unknown as { __world: unknown }).__world = { tiles, camera, controls, renderer, scene, lookAtPlace, THREE };

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('unhandledrejection', quiet);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls.dispose();
      tiles.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <>
      <div ref={host} style={{ position: 'fixed', inset: 0 }} />
      <div ref={labelHost} className="world-labels" />
      <div className="world-top">
        <SearchBox onPick={(p) => flyRef.current?.(p.lat, p.lon, p.kind === 'place' ? 6000 : 2500)} />
      </div>
      <div className={`world-layers${panelOpen ? '' : ' closed'}`} role="group" aria-label="Layers">
        <button type="button" className="world-brand" aria-expanded={panelOpen} onClick={() => setPanelOpen((o) => !o)}>Tideline {panelOpen ? '−' : '+'}</button>
        {([['clouds', 'Live satellite clouds'], ['surf', 'Surf along the coast'], ['currents', 'Ocean currents (HF radar)'], ['detail', 'Buildings & trees (close up)'], ['labels', 'Place names']] as const).map(([k, label]) => (
          <label key={k} className="check">
            <input type="checkbox" checked={layers[k]} onChange={(e) => setLayers((l) => ({ ...l, [k]: e.target.checked }))} /> {label}
          </label>
        ))}
        <span className="fine">Tap anywhere for conditions right now</span>
        <Link className="fine-link" href="/map">2D map: surf, tide pools, storms →</Link>
      </div>
      {spot && !picked && (
        <div className="world-card" role="dialog" aria-label="Conditions here">
          <button type="button" className="close" aria-label="Close" onClick={() => setSpot(null)}>×</button>
          <b>{spot.elev > 1 ? `Land · ${Math.round(spot.elev / 0.3048).toLocaleString()} ft` : 'Water'}</b>
          <span className="fine">{Math.abs(spot.lat).toFixed(4)}°{spot.lat >= 0 ? 'N' : 'S'}, {Math.abs(spot.lon).toFixed(4)}°{spot.lon >= 0 ? 'E' : 'W'}</span>
          {spot.surf && <span>Surf {spot.surf.text} on the nearest shore</span>}
          {spot.current && <span>Current {(Math.hypot(...spot.current) * 1.944).toFixed(1)} kt toward {['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((Math.atan2(spot.current[0], spot.current[1]) / DEG + 360) % 360) / 45) % 8]}</span>}
          {spot.lines === null ? <span className="fine">Loading conditions…</span> : spot.lines.map((l) => <span key={l}>{l}</span>)}
          {spot.error && <span className="fine">Conditions unavailable here</span>}
          {spot.surf && <a className="go" href={`/at/${spot.lat.toFixed(4)},${spot.lon.toFixed(4)}`}>See the waves here in 3D →</a>}
        </div>
      )}
      {picked && (
        <div className="world-card" role="dialog" aria-label={picked.name}>
          <button type="button" className="close" aria-label="Close" onClick={() => setPicked(null)}>×</button>
          <b>{picked.name}</b>
          <span className="kind">{picked.kind.replace(/_/g, ' ')}</span>
          {Number(picked.props.ele_ft) > 0 && <span>Elevation {Number(picked.props.ele_ft).toLocaleString()} ft</span>}
          <span className="fine">{Math.abs(picked.lat / DEG).toFixed(4)}°{picked.lat >= 0 ? 'N' : 'S'}, {Math.abs(picked.lon / DEG).toFixed(4)}°{picked.lon >= 0 ? 'E' : 'W'} · OpenStreetMap</span>
        </div>
      )}
      <div className="world-info" style={{ position: 'fixed', left: 12, bottom: 12, padding: '6px 10px', font: '12px var(--font-mono)', background: 'var(--panel)', borderRadius: 6, color: 'var(--ink-2)' }}>
        {info} · Terrain: AWS Terrain Tiles · Imagery: NASA GIBS, USGS · Labels: © OpenStreetMap, OpenFreeMap
      </div>
    </>
  );
}
