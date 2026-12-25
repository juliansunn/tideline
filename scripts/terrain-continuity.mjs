// node scripts/terrain-continuity.mjs OUT [BASE]
// SIZE=1440x900 for the full-resolution window (default 680x480, the small one).
// Does ground already on screen move by itself? Same Santa Cruz route as
// foundation-bench.mjs. Fixed lon/lat points are sampled every frame, so a
// height step is a data or LOD swap, never camera motion.
//   hold:  NOAA surveys are held back until the global heights are drawn, then
//          released with the camera still (every survey lands in view).
//   route: the seven approaches, live arrival order.
//   light: as hold, at noon and near sunset under a clear sky, but counts the
//          pixels that change brightness from one frame to the next.
//   cross: the camera glides inland from the cliffs to the UCSC forest, so
//          the 3×3 window shifts and prefetched tiles enter it ahead of you.
//   back:  gliding on inland from the campus, looking back at the tiles that
//          leave the window.
import { mkdir, writeFile } from 'node:fs/promises';
import { openBenchPage } from './bench-browser.mjs';

const [dir, base = 'http://127.0.0.1:3287', only = ''] = process.argv.slice(2);
if (!dir || process.env.CDP) throw Error('Use local Chrome, OUT [BASE]');
const route = [
  ['west', 36.9517, -122.0368, 52, 110, 40],
  ['point', 36.9497, -122.0304, 38, 113, 55],
  ['ocean', 36.947, -122.023, 13, 54, 80],
  ['wharf', 36.9549, -122.0169, 36, 346, 40],
  ['downtown', 36.9702, -122.0258, 84, 345, 55],
  ['forest', 36.9968, -122.057, 355, 330, 80],
  ['return', 36.9517, -122.0368, 52, 110, 40],
];
const [width, height] = (process.env.SIZE ?? '680x480').split('x').map(Number), viewport = { width, height };
await mkdir(dir, { recursive: true });

// Runs in the page: samples a grid of fixed points every frame until stop().
function install() {
  // Name what rewrote the heights: World.place (a tile's heights) and shift.
  const w0 = window.__world, calls = [], grids = new Map();
  for (const name of ['place', 'shift']) {
    const f = w0[name];
    w0[name] = function (...a) {
      const was = [this.ci, this.cj], r = f.apply(this, a);
      if (name === 'place' ? a[2] : r) {
        const k = a[0] + ',' + a[1], g = this.full.get(k), had = grids.get(k);
        // A tile's second set of full heights is its survey.
        if (name === 'place' && g) grids.set(k, had && had.g !== g ? { g, survey: true } : had ?? { g });
        calls.push(name + ' ' + (name === 'place' ? (a[0] - this.ci) + ',' + (a[1] - this.cj) + (!g ? ' sketch' : grids.get(k).survey ? ' survey' : ' global') : was + '>' + this.ci + ',' + this.cj));
      }
      return r;
    };
  }
  const frame = () => new Promise(requestAnimationFrame);
  window.__watch = (lat0, lon0, reachM = 1500, n = 13, anchor = false) => {
    const anchors = [];
    calls.length = 0;
    const e = window.__tideline, s = e.scene, w = window.__world, far = s.farField;
    const M = 111320, cos = Math.cos(lat0 * Math.PI / 180), pts = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++)
      pts.push([lon0 + ((i / (n - 1)) * 2 - 1) * reachM / (M * cos), lat0 + ((j / (n - 1)) * 2 - 1) * reachM / M]);
    let prev = null, was = null, last = performance.now(), on = true;
    const t0 = last, steps = [], frames = [];
    const state = () => ({ ver: s.elevVer, win: w.ci + ',' + w.cj, exag: s.exag, lift: s.liftVer ?? 0,
      fade: s.shared.uTileFade.value.join(), rings: far.rings.map(r => r.key + r.morph + r.shown).join() });
    const loop = async () => {
      while (on) {
        await frame();
        const now = performance.now(), st = state();
        const cur = pts.map(([lon, lat]) => { const [x, z] = far.toLocal(lon, lat); const g = s.groundWithSource(x, z); return g && { ...g, x, z }; });
        if (prev) {
          let land = 0, seen = 0, bed = 0, px = 0, at = null, moved = 0;
          cur.forEach((g, i) => {
            const p = prev[i];
            if (!g || !p) return;
            const d = Math.abs(g.h - p.h) * s.exag;
            if (Math.max(g.h, p.h) <= s.level) { bed = Math.max(bed, d); return; }
            if (d > 0.25) moved++;
            const a = s.project(g.x, Math.max(g.h, s.level) * s.exag, g.z), b = s.project(g.x, Math.max(p.h, s.level) * s.exag, g.z);
            if (a && b && a[0] >= 0 && a[1] >= 0 && a[0] <= innerWidth && a[1] <= innerHeight) { px = Math.max(px, Math.hypot(a[0] - b[0], a[1] - b[1])); seen = Math.max(seen, d); }
            if (d > land) { land = d; at = { lon: pts[i][0], lat: pts[i][1], from: +p.h.toFixed(2), to: +g.h.toFixed(2), src: p.src + '>' + g.src }; }
          });
          const why = Object.keys(st).filter(k => st[k] !== was[k]);
          if (land > 0.25 || bed > 1) steps.push({ t: Math.round(now - t0), dt: Math.round(now - last), land: +land.toFixed(2), seen: +seen.toFixed(2), bed: +bed.toFixed(2), px: +px.toFixed(1), moved, why, calls: calls.slice(), at });
          calls.length = 0;
          frames.push(now - last);
          if (anchor && frames.length % 2) {
            const q = window.__anchor(lat0, lon0);
            if (q) anchors.push([q.p50, q.p95, q.max]);
          }
        }
        prev = cur; was = st; last = now;
      }
    };
    const running = loop();
    return { stop: async () => { on = false; await running; const ms = frames.slice().sort((a, b) => a - b); return { steps, n: frames.length, ms: [.5, .95, 1].map(f => Math.round(ms[Math.floor((ms.length - 1) * f)])),
      ...(anchor && { standing: [0, 1, 2].map(i => Math.max(0, ...anchors.map(q => q[i]))) }), // worst frame's p50, p95, max gap
      maxLand: Math.max(0, ...steps.map(q => q.land)), maxBed: Math.max(0, ...steps.map(q => q.bed)), maxPx: Math.max(0, ...steps.map(q => q.px)), maxSeen: Math.max(0, ...steps.map(q => q.seen)),
      over1m: steps.filter(q => q.land > 1).length }; } };
  };
  // What objects stand on (the GPU ground map) against the ground drawn there.
  // Read as one block, so it can run every frame.
  window.__anchor = (lat0, lon0, reachM = 900, n = 31) => {
    const s = window.__tideline.scene, far = s.farField, gm = s.groundMap, gl = s.renderer.getContext();
    if (!gm?.rt || !gm.uniforms.uGOn.value) return null;
    const fb = s.renderer.properties.get(gm.rt).__webglFramebuffer, [x0, z0, span] = gm.uniforms.uGMap.value.toArray(), N = gm.size;
    const old = gl.getParameter(gl.FRAMEBUFFER_BINDING), M = 111320, cos = Math.cos(lat0 * Math.PI / 180), gaps = [];
    const [cx, cz] = far.toLocal(lon0, lat0), texel = v => Math.floor(v / span * N), R = Math.ceil(reachM / span * N) + 3;
    const bx = Math.max(0, texel(cx - x0) - R), bz = Math.max(0, texel(cz - z0) - R), bw = Math.min(N, bx + 2 * R) - bx, bh = Math.min(N, bz + 2 * R) - bz;
    if (bw <= 2 || bh <= 2) return null;
    const px = new Float32Array(bw * bh * 4), read = (i, j) => px[((j - bz) * bw + i - bx) * 4];
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.readPixels(bx, bz, bw, bh, gl.RGBA, gl.FLOAT, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, old);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const lon = lon0 + ((i / (n - 1)) * 2 - 1) * reachM / (M * cos), lat = lat0 + ((j / (n - 1)) * 2 - 1) * reachM / M;
      const [x, z] = far.toLocal(lon, lat), g = s.groundAt(x, z);
      const fx = (x - x0) / span * N - 0.5, fz = (z - z0) / span * N - 0.5;
      const i0 = Math.floor(fx), j0 = Math.floor(fz);
      if (g == null || g <= s.level || i0 < bx || j0 < bz || i0 > bx + bw - 2 || j0 > bz + bh - 2) continue;
      const u = fx - i0, v = fz - j0, h = (read(i0, j0) * (1 - u) + read(i0 + 1, j0) * u) * (1 - v) + (read(i0, j0 + 1) * (1 - u) + read(i0 + 1, j0 + 1) * u) * v;
      if (h > -9000) gaps.push({ gap: (h - g) * s.exag, lon, lat, g, h });
    }
    const abs = gaps.map(q => Math.abs(q.gap)).sort((a, b) => a - b), p = f => +(abs[Math.floor((abs.length - 1) * f)] ?? 0).toFixed(3);
    return { n: gaps.length, texelM: span / N, p50: p(.5), p95: p(.95), max: p(1), worst: gaps.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 3) };
  };
  // Height gap across the window's edge: just inside against just outside.
  window.__seam = () => {
    const s = window.__tideline.scene, [W, H] = s.extent, out = [];
    for (let k = 1; k < 120; k++) for (const [ax, az, bx, bz] of [[W * k / 120, 2, W * k / 120, -2], [W * k / 120, H - 2, W * k / 120, H + 2], [2, H * k / 120, -2, H * k / 120], [W - 2, H * k / 120, W + 2, H * k / 120]]) {
      const a = s.groundWithSource(ax, az), b = s.groundWithSource(bx, bz);
      if (a && b && Math.max(a.h, b.h) > s.level) out.push({ gap: (Math.max(a.h, s.level) - Math.max(b.h, s.level)) * s.exag, a: a.h, b: b.h, src: a.src + '|' + b.src });
    }
    const abs = out.map(q => Math.abs(q.gap)).sort((a, b) => a - b), p = f => +(abs[Math.floor((abs.length - 1) * f)] ?? 0).toFixed(2);
    // Along the edge, points where one side draws sea and the other land.
    const shore = s.__shore = out.filter(q => (q.a > s.level) !== (q.b > s.level));
    const mean = out.reduce((a, q) => a + q.gap, 0) / Math.max(1, out.length);
    return { shore: shore.length, shoreMax: +Math.max(0, ...shore.map(q => Math.abs(q.gap))).toFixed(2), n: out.length, meanSigned: +mean.toFixed(2), p50: p(.5), p95: p(.95), max: p(1), worst: out.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 2) };
  };
}

async function open(holdSurveys) {
  const b = await openBenchPage(viewport, 1);
  const errors = [], held = [];
  let hold = holdSurveys;
  b.page.on('pageerror', e => errors.push(e.message));
  b.page.on('console', m => { if (/Shader Error|GL_INVALID|CONTEXT_LOST/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  if (holdSurveys) await b.page.route(/gis\.ngdc\.noaa\.gov/, r => { if (hold) held.push(r); else void r.continue(); });
  await b.page.addInitScript(() => { localStorage.setItem('tl-craft', 'skylark'); localStorage.setItem('tl-fly-coach', '1'); });
  await b.page.goto(base + '/explore/36.9517,-122.0368?debug&rung=4', { waitUntil: 'commit' });
  await b.page.waitForFunction(() => window.__tideline?.scene?.farField && window.__plane && window.__tideline.scene.firstViewReady, null, { timeout: 90000 });
  await b.page.evaluate(install);
  await b.page.evaluate(() => window.__tideline.setTime(new Date().setUTCHours(20, 0, 0, 0) / 1000));
  return { ...b, errors, held, release: () => { hold = false; const n = held.length; for (const r of held.splice(0)) void r.continue().catch(() => {}); return n; } };
}
const status = () => ({ loaded: window.__world.loadedCount(), refining: window.__world.refining, prog: window.__tideline.scene.shared.uTileFade.value.map(v => +v.toFixed(2)), exag: window.__tideline.scene.exag, level: window.__tideline.scene.level });
const report = { date: new Date().toISOString() };
const wants = p => !only || only.split(',').includes(p);
const save = () => writeFile(dir + '/continuity.json', JSON.stringify(report, null, 1));

if (wants('hold')) {
  const h = await open(true);
  report.version = h.version;
  await h.page.evaluate(() => {
    const s = window.__tideline.scene, [x, z] = s.farField.toLocal(-122.0368, 36.953);
    Object.assign(s.camera, { target: [x, 0, z], yaw: 0, pitch: 0.35, distance: 700 });
  });
  await h.page.waitForFunction(() => window.__world.loadedCount() === 9 && window.__tideline.scene.shared.uTileFade.value.every(v => v >= 1), null, { timeout: 90000 }).catch(() => {});
  await h.page.waitForTimeout(6000); // datum, station and exaggeration settle first
  const before = await h.page.evaluate(status);
  await h.page.screenshot({ path: dir + '/hold-0.jpg' });
  const anchorBefore = await h.page.evaluate(() => window.__anchor(36.953, -122.0368));
  await h.page.evaluate(() => { window.__w = window.__watch(36.953, -122.0368, 1500, 13, true); });
  const released = h.release();
  await h.page.waitForFunction(() => window.__world.refining === 0, null, { timeout: 90000 }).catch(() => {});
  await h.page.waitForTimeout(7000);
  const watch = await h.page.evaluate(() => window.__w.stop());
  await h.page.screenshot({ path: dir + '/hold-1.jpg' });
  report.hold = { released, before, after: await h.page.evaluate(status), ...watch, anchorBefore,
    anchor: await h.page.evaluate(() => window.__anchor(36.953, -122.0368)), seam: await h.page.evaluate(() => window.__seam()), errors: h.errors };
  console.log('hold', JSON.stringify({ released, maxLand: watch.maxLand, maxPx: watch.maxPx, maxBed: watch.maxBed, maxSeen: watch.maxSeen, standing: watch.standing, over1m: watch.over1m, ms: watch.ms, anchor: report.hold.anchor?.max, seam: report.hold.seam }));
  await save();
  await h.close();
}
if (wants('light')) {
  report.light = [];
  for (const [name, hour] of [['noon', 20], ['low sun', 23.5]]) {
    const h = await open(true);
    await h.page.evaluate((hour) => {
      const e = window.__tideline, s = e.scene, [x, z] = s.farField.toLocal(-122.0368, 36.953);
      e.setTime(new Date().setUTCHours(0, 0, 0, 0) / 1000 + hour * 3600);
      e.setSimWeather({ cloud: 0, rainMm: 0, visKm: 40, humidityPct: 40, windMs: 0 });
      Object.assign(s.camera, { target: [x, 0, z], yaw: 0, pitch: 0.5, distance: 1400 });
    }, hour);
    await h.page.waitForFunction(() => window.__world.loadedCount() === 9 && window.__tideline.scene.shared.uTileFade.value.every(v => v >= 1), null, { timeout: 90000 }).catch(() => {});
    await h.page.waitForTimeout(8000);
    await h.page.screenshot({ path: dir + '/light-' + hour + '-0.jpg', type: 'jpeg', quality: 80 });
    await h.page.evaluate(() => {
      const s = window.__tideline.scene, gl = s.renderer.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
      const px = new Uint8Array(W * H * 4), noise = new Uint8Array(W * H), frames = [], draw = s.render;
      let lum = null, learn = true, tex = null, ver = 0, last = 0;
      s.render = function (...a) {
        draw.apply(this, a);
        s.renderer.setRenderTarget(null);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const now = new Uint8Array(W * H), t = performance.now(), light = s.shared.uLight?.value ?? s.uniforms.uLight.value;
        let over = 0, n = 0, sum = 0, most = 0;
        for (let i = 0; i < now.length; i++) {
          now[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11;
          if (!lum) continue;
          const d = Math.abs(now[i] - lum[i]);
          if (learn) noise[i] = Math.max(noise[i], d);
          else if (noise[i] <= 2) { n++; sum += d; if (d > 4) over++; if (d > most) most = d; }
        }
        if (lum && !learn) frames.push({ t: Math.round(t), dt: Math.round(t - last), over: +(100 * over / Math.max(1, n)).toFixed(2), mean: +(sum / Math.max(1, n)).toFixed(2), most, n, why: [light !== tex && 'light', s.elevVer !== ver && 'heights'].filter(Boolean) });
        lum = now; tex = light; ver = s.elevVer; last = t;
      };
      window.__lum = { go() { learn = false; }, stop() { s.render = draw; return frames; } };
    });
    await h.page.waitForTimeout(3000);
    await h.page.evaluate(() => window.__lum.go());
    await h.page.waitForTimeout(1500);
    const quiet = await h.page.evaluate(() => performance.now()), released = h.release();
    await h.page.waitForFunction(() => window.__world.refining === 0, null, { timeout: 90000 }).catch(() => {});
    await h.page.waitForTimeout(8000);
    const frames = await h.page.evaluate(() => window.__lum.stop());
    await h.page.screenshot({ path: dir + '/light-' + hour + '-1.jpg', type: 'jpeg', quality: 80 });
    const after = frames.filter(f => f.t >= quiet), ms = after.map(f => f.dt).sort((a, b) => a - b);
    // Percent of still pixels that changed by more than 4 of 255 in one frame, before and after the release.
    const r = { name, released, frames: after.length, still: frames[0]?.n, quietMax: Math.max(0, ...frames.filter(f => f.t < quiet).map(f => f.over)), worst: after.slice().sort((a, b) => b.over - a.over).slice(0, 8), swaps: after.filter(f => f.why.length), ms: [.5, .95, 1].map(q => ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]), errors: h.errors };
    report.light.push(r);
    console.log('light', JSON.stringify(r));
    await save();
    await h.close();
  }
}
for (const [name, lat0, lon0, yaw, distance, watchLat] of [['cross', 36.9517, -122.0368, 0.2, 900, 37.0], ['back', 36.985, -122.05, 0.2 + Math.PI, 2500, 36.975]]) {
  if (!wants(name)) continue;
  const c = await open(false);
  if (name === 'back') {
    await c.page.evaluate(([lat, lon, yaw, distance]) => {
      const s = window.__tideline.scene, [x, z] = s.farField.toLocal(lon, lat);
      Object.assign(s.camera, { target: [x, 0, z], yaw, pitch: 0.3, distance });
    }, [lat0, lon0, yaw, distance]);
    await c.page.waitForTimeout(3000); // the window follows
  }
  await c.page.waitForFunction(() => window.__world.loadedCount() === 9 && !window.__world.refining, null, { timeout: 60000 }).catch(() => {});
  await c.page.waitForTimeout(5000); // the ring around the window prefetches
  const extent = await c.page.evaluate(() => window.__tideline.scene.extent);
  await c.page.evaluate(([lat0, lon0, yaw, distance, watchLat]) => {
    window.__w = window.__watch(watchLat, -122.045, 6000, 25);
    const s = window.__tideline.scene, t0 = performance.now(), secs = 40;
    window.__glide = new Promise(done => {
      const step = () => {
        const u = Math.min(1, (performance.now() - t0) / 1000 / secs);
        const [x, z] = s.farField.toLocal(lon0 - 0.02 * u, lat0 + 0.07 * u);
        Object.assign(s.camera, { yaw, pitch: 0.3, distance });
        s.camera.target[0] = x; s.camera.target[2] = z;
        if (u < 1) requestAnimationFrame(step); else done();
      };
      step();
    });
  }, [lat0, lon0, yaw, distance, watchLat]);
  await c.page.evaluate(() => window.__glide);
  await c.page.waitForTimeout(3000);
  report[name] = { extent, ...(await c.page.evaluate(() => window.__w.stop())), end: await c.page.evaluate(status), seam: await c.page.evaluate(() => window.__seam()), errors: c.errors };
  await c.page.screenshot({ path: dir + '/' + name + '.jpg' });
  const { steps, ...sum } = report[name];
  console.log(name, JSON.stringify(sum));
  await save();
  await c.close();
}
if (wants('route')) {
  const r = await open(false);
  report.route = [];
  await r.page.evaluate(() => { window.__w = window.__watch(36.9517, -122.0368); });
  await r.page.waitForTimeout(6000);
  report.route.push({ name: 'explore', ...(await r.page.evaluate(() => window.__w.stop())), end: await r.page.evaluate(status) });
  await r.page.getByRole('button', { name: /Fly/ }).click({ timeout: 30000 });
  await r.page.waitForFunction(() => window.__plane.active);
  for (const [name, lat, lon, height, bearing, speed] of route) {
    await r.page.evaluate(([lat, lon, h, bearing, speed]) => {
      const a = window.__plane, s = window.__tideline.scene;
      a.place({ lat, lon, y: h * s.exag, heading: -bearing * Math.PI / 180 });
      a.fm.speed = a.fm.speedT = speed;
    }, [lat, lon, height, bearing, speed]);
    await r.page.waitForTimeout(300); // the jump itself: ground out here was never on screen
    await r.page.evaluate(([lat, lon]) => { window.__w = window.__watch(lat, lon); }, [lat, lon]);
    await r.page.waitForTimeout(5700);
    const s = { name, ...(await r.page.evaluate(() => window.__w.stop())), end: await r.page.evaluate(status),
      anchor: await r.page.evaluate(([lat, lon]) => window.__anchor(lat, lon), [lat, lon]), seam: await r.page.evaluate(() => window.__seam()) };
    report.route.push(s);
    console.log(name, JSON.stringify({ maxLand: s.maxLand, maxPx: s.maxPx, maxSeen: s.maxSeen, over1m: s.over1m, ms: s.ms, anchor: s.anchor?.max, refining: s.end.refining, seam: s.seam.p95 }));
    await save();
  }
  report.errors = r.errors;
  await save();
  await r.close();
}
