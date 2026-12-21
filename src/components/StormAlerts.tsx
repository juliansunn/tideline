'use client';

// Storm alerts (NWS) around the 3D view: a small banner on the sky line and a
// glowing curtain standing on the edge of each alert's area, so you can see
// which stretch of coast or water a warning covers (#72). Data comes straight
// from api.weather.gov (open CORS), by the probe points around the camera.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import type { Engine } from '@/sim/engine';
import { COMMON } from '@/sim/shaders';
import type { StormAlert } from '@/data/coastAlerts';
import { pagePresence, whilePresent } from '@/lib/presence';
import styles from './StormAlerts.module.css';

/** Colour by severity (rank 1–5), banner and curtain alike. */
export const ALERT_COLORS = ['#f4c34f', '#f4c34f', '#f4c34f', '#f5a524', '#ef7a55', '#ff4d6d'];
const FT = 0.3048;
/** The sandbox surge slider's top (m): a forecast surge is clamped to it. */
const SURGE_MAX = 3;

const VS = /* glsl */ `${COMMON}
in vec2 aLL;
in float aUp;
in vec3 aColor;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform vec2 uShift;
uniform vec2 uScaleLL;
uniform float uBase;
uniform float uHeight;
out float vUp;
out vec3 vColor;
out vec3 vPos;
void main() {
  vec3 pos = vec3(uShift.x + aLL.x * uScaleLL.x, uBase + aUp * uHeight, uShift.y - aLL.y * uScaleLL.y);
  vec2 d = pos.xz - uEye.xz;
  pos.y -= dot(d, d) / (2.0 * 6371000.0);
  vUp = aUp;
  vColor = aColor;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

const FS = /* glsl */ `${COMMON}
in float vUp;
in vec3 vColor;
in vec3 vPos;
uniform float uOpacity;
uniform float uFar;
out highp vec4 fragColor;
void main() {
  // A bright foot on the waterline, fading up the curtain; a slow breath.
  float a = 0.42 * (1.0 - vUp) * (1.0 - vUp) + 0.5 * (1.0 - smoothstep(0.0, 0.06, vUp));
  a *= 0.85 + 0.15 * sin(uTime * 1.6);
  float dist = length(vPos.xz - uEye.xz);
  a *= 1.0 - smoothstep(uFar * 0.6, uFar, dist);
  a *= uOpacity;
  if (a < 0.004) discard;
  vec3 col = mix(vColor, hazeColor(vPos), hazeAt(vPos) * 0.6);
  fragColor = vec4(col, a);
}`;

/** Edges longer than this (degrees) are split so the earth's curve can bend them. */
const SPLIT = 0.02;

/** The curtain geometry for a set of alerts: one quad strip per ring edge, in
 *  degrees from (refLon, refLat). Exported for tests. */
export function curtainGeometry(alerts: StormAlert[], refLon: number, refLat: number) {
  const ll: number[] = [], up: number[] = [], col: number[] = [], idx: number[] = [];
  const c = new THREE.Color();
  for (const a of alerts) {
    c.set(ALERT_COLORS[Math.min(5, a.rank)]);
    for (const ring of a.rings) {
      const pts: number[][] = [];
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / SPLIT));
        for (let k = 0; k < n; k++) pts.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]);
      }
      pts.push(pts[0]);
      const base = ll.length / 2;
      for (const [x, y] of pts) {
        for (const u of [0, 1]) { ll.push(x - refLon, y - refLat); up.push(u); col.push(c.r, c.g, c.b); }
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const v = base + i * 2;
        idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aLL', new THREE.Float32BufferAttribute(ll, 2));
  g.setAttribute('aUp', new THREE.Float32BufferAttribute(up, 1));
  g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

/** The curtains in the scene: one draw call, a few thousand triangles at most. */
class AlertCurtain {
  private mesh: THREE.Mesh;
  private mat: THREE.RawShaderMaterial;
  private ref: [number, number] = [0, 0];
  private opacity = 0;
  private off: () => void;
  constructor(private engine: Engine) {
    const scene = engine.scene;
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        ...scene.shared,
        uShift: { value: new THREE.Vector2() },
        uScaleLL: { value: new THREE.Vector2(1, 1) },
        uBase: { value: 0 },
        uHeight: { value: 50 },
        uOpacity: { value: 0 },
        uFar: { value: 1e5 },
      },
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
    // Link while the first alert request is in flight.
    scene.warm(this.mesh);
    scene.layers.add(this.mesh);
    this.off = engine.addFrameHook((dt) => this.update(dt));
  }
  set(alerts: StormAlert[]) {
    this.mesh.geometry.dispose();
    const [w, s, e, n] = alerts.reduce((b, a) => [Math.min(b[0], a.bbox[0]), Math.min(b[1], a.bbox[1]), Math.max(b[2], a.bbox[2]), Math.max(b[3], a.bbox[3])], [180, 90, -180, -90]);
    this.ref = alerts.length ? [(w + e) / 2, (s + n) / 2] : [0, 0];
    this.mesh.geometry = alerts.length ? curtainGeometry(alerts, ...this.ref) : new THREE.BufferGeometry();
    if (!alerts.length) { this.mesh.visible = false; this.opacity = 0; }
  }
  private update(dt: number) {
    const scene = this.engine.scene, far = scene.farField;
    const want = this.mesh.geometry.index && far ? 1 : 0;
    this.opacity += (want - this.opacity) * Math.min(1, dt * 2);
    this.mesh.visible = !!far && this.opacity > 0.01;
    if (!this.mesh.visible || !far) return;
    const u = this.mat.uniforms;
    const [x, z] = far.toLocal(this.ref[0], this.ref[1]);
    (u.uShift.value as THREE.Vector2).set(x, z);
    const sc = far.scale as unknown as { x: number; y: number };
    (u.uScaleLL.value as THREE.Vector2).set(sc.x, sc.y);
    const d = scene.camera.distance;
    u.uBase.value = scene.level * scene.exag;
    // Tall enough to see from where you are: tens of metres close up, kilometres from high up.
    u.uHeight.value = Math.min(3000, Math.max(12, d * 0.035));
    u.uFar.value = Math.max(30000, d * 8);
    u.uOpacity.value = this.opacity;
  }
  dispose() {
    this.off();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

/** When an alert runs, in the place's own time. */
function when(a: StormAlert, tz: string | undefined) {
  const f = (iso: string) => new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(iso));
  const now = Date.now();
  if (a.onset && Date.parse(a.onset) > now) return `from ${f(a.onset)}${a.ends ? ` to ${f(a.ends)}` : ''}`;
  return a.ends ? `until ${f(a.ends)}` : 'in effect';
}

/** How far out to frame an alert's area (m). */
const frameDistance = (a: StormAlert) => {
  const [w, s, e, n] = a.bbox, lat = (s + n) / 2;
  const span = Math.max((e - w) * 111300 * Math.cos((lat * Math.PI) / 180), (n - s) * 111300);
  return Math.min(400000, Math.max(8000, span * 1.3));
};

export default function StormAlerts({ engine, where, goTo, ready, slot }: {
  engine: () => Engine | null;
  /** Where the camera looks now and how far away it is (m). */
  where: () => { lat: number; lon: number; distance: number };
  goTo: (lat: number, lon: number, distance: number) => void;
  ready: boolean;
  /** Where the banner goes (under the search on the sky line); null hides it, the curtains stay. */
  slot: HTMLElement | null;
}) {
  const [alerts, setAlerts] = useState<StormAlert[]>([]);
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const curtain = useRef<AlertCurtain | null>(null);
  const whereRef = useRef(where);
  whereRef.current = where;

  // Fetch around the view: now, every 10 minutes, and after moving a good way.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false, last: { lat: number; lon: number; at: number; km: number } | null = null, busy = false;
    const check = async () => {
      const p = whereRef.current();
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || busy) return;
      const km = Math.min(60, Math.max(8, (p.distance / 1000) * 0.3));
      const moved = last ? Math.hypot((p.lat - last.lat) * 111.3, (p.lon - last.lon) * 111.3 * Math.cos((p.lat * Math.PI) / 180)) : Infinity;
      if (last && moved < Math.max(15, last.km) && Date.now() - last.at < 10 * 60 * 1000 && Math.abs(Math.log(km / last.km)) < 1) return;
      last = { lat: p.lat, lon: p.lon, at: Date.now(), km };
      busy = true;
      try {
        const { stormAlertsNear } = await import('@/data/coastAlerts');
        const found = await stormAlertsNear(p.lat, p.lon, km);
        if (!cancelled) setAlerts((prev) => (JSON.stringify(prev.map((a) => a.id)) === JSON.stringify(found.map((a) => a.id)) ? prev : found));
      } catch { /* no alerts shown when NWS is unreachable */ }
      busy = false;
    };
    void check();
    // Only while someone is watching (presence.ts).
    const stop = whilePresent(pagePresence(), 20000, () => void check());
    return () => { cancelled = true; stop(); };
  }, [ready]);

  // The curtains follow the list.
  useEffect(() => {
    const e = engine();
    if (!ready || !e) return;
    const c = (curtain.current ??= new AlertCurtain(e));
    c.set(alerts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts, ready]);
  useEffect(() => () => { curtain.current?.dispose(); curtain.current = null; }, []);

  if (!alerts.length || !slot) return null;
  const top = alerts[0];
  const tz = engine()?.timeZone;
  const surgeTo = (a: StormAlert) => Math.min(SURGE_MAX, (a.surgeFt ?? 5) * FT);
  const here = where();
  return createPortal(
    <div className={styles.wrap} role="region" aria-label="Storm alerts">
      <button type="button" className={styles.banner} aria-expanded={open} onClick={() => setOpen((o) => !o)}
        style={{ ['--c' as string]: ALERT_COLORS[Math.min(5, top.rank)] }} title="National Weather Service alerts for this area">
        <span className={styles.dot} aria-hidden="true" />
        <span className={styles.event}>{top.event}</span>
        <span className={styles.when}>{when(top, tz)}</span>
        {alerts.length > 1 && <span className={styles.more}>+{alerts.length - 1}</span>}
        <span className={styles.chev} aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className={styles.panel}>
          <ul className={styles.list}>
            {alerts.slice(0, 6).map((a) => (
              <li key={a.id} style={{ ['--c' as string]: ALERT_COLORS[Math.min(5, a.rank)] }}>
                <div className={styles.head}>
                  <span className={styles.dot} aria-hidden="true" />
                  <strong>{a.event}</strong>
                  <span className={styles.when}>{when(a, tz)}</span>
                </div>
                <p className={styles.area}>{a.area}</p>
                <div className={styles.actions}>
                  <button type="button" onClick={() => goTo((a.bbox[1] + a.bbox[3]) / 2, (a.bbox[0] + a.bbox[2]) / 2, frameDistance(a))}>Show the area</button>
                  <button type="button" aria-expanded={reading === a.id} onClick={() => setReading((r) => (r === a.id ? null : a.id))}>
                    {reading === a.id ? 'Hide alert text' : 'Read the alert'}
                  </button>
                  {/Surge|Hurricane/.test(a.event) && (
                    <button type="button" className={styles.surge} onClick={() => engine()?.setSim({ surge: surgeTo(a) })}
                      title={a.surgeFt != null ? `Forecast peak surge: up to ${a.surgeFt} ft above ground (from the alert text)` : 'The alert gives no height: shows a 5 ft surge'}>
                      {a.surgeFt != null ? `Show forecast surge (+${a.surgeFt} ft)` : 'Show a storm surge (+5 ft)'}
                    </button>
                  )}
                </div>
                {reading === a.id && (
                  <div className={styles.text}>
                    <p className={styles.headline}>{a.headline}</p>
                    <pre>{[a.description, a.instruction].filter(Boolean).join('\n\n').replace(/([^\n])\n(?![\n*-])/g, '$1 ')}</pre>
                    <p className={styles.src}>{a.sender}</p>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <a className={styles.link} href={`https://forecast.weather.gov/MapClick.php?lat=${here.lat.toFixed(4)}&lon=${here.lon.toFixed(4)}`} target="_blank" rel="noreferrer">
            Forecast and alerts on weather.gov ↗
          </a>
        </div>
      )}
    </div>,
    slot,
  );
}
