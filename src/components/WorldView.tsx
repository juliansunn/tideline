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
    return v <= 0.5 ? Math.max(-12, Math.min(v, 0) - 6) : v;
  }
}

// WGS84
const A = 6378137, E2 = 0.00669437999014;

/** Sea surface: a polar grid centred under the camera, wrapped exactly onto
 *  the WGS84 ellipsoid in the vertex shader (dense near the eye, out to the
 *  horizon). Placeholder for the wave renderer. */
function makeOcean() {
  const rings = 160, segs = 160;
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
    tiles.registerPlugin(new ImageOverlayPlugin({
      renderer,
      overlays: [
        new XYZTilesOverlay({ url: BLUE_MARBLE, levels: 9 }),
        new XYZTilesOverlay({ url: USGS_IMAGERY, levels: 17 }),
      ],
    }));
    let labels: ReturnType<typeof createLabels> | null = null;
    let disposed = false;
    currentTilesUrl().then((url) => {
      if (disposed) return;
      labels = createLabels(url, labelHost.current!, camera, setPicked);
      tiles.registerPlugin(labels.plugin);
    });
    tiles.registerPlugin(new TilesFadePlugin());
    tiles.registerPlugin(new UpdateOnChangePlugin());
    tiles.group.rotation.x = -Math.PI / 2; // ECEF z-up -> three y-up
    scene.add(tiles.group);
    const ocean = makeOcean();
    tiles.group.add(ocean);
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

    const onResize = () => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      tiles.setResolutionFromRenderer(camera, renderer);
    };
    window.addEventListener('resize', onResize);

    const carto = { lat: 0, lon: 0, height: 0 };
    const inv = new THREE.Matrix4();
    let raf = 0, last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      controls.update();
      camera.updateMatrixWorld();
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
      tiles.update();
      renderer.render(scene, camera);
      labels?.driver.place(camera, tiles.group.matrixWorld, el.clientWidth, el.clientHeight);
      if (t - last > 250) {
        last = t;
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
    (window as unknown as { __world: unknown }).__world = { tiles, camera, controls, renderer, scene, lookAtPlace, THREE };

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      controls.dispose();
      tiles.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <>
      <div ref={host} style={{ position: 'fixed', inset: 0 }} onClick={() => setPicked(null)} />
      <div ref={labelHost} className="world-labels" />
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
