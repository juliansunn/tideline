// Wave troughs against the quadtree's flat sea (?runtime=stream): the tiles
// must stay under the wave mesh, or dark patches cover the troughs.
//   node scripts/trough-check.mjs [out-prefix] [base]
// Each view is drawn twice at one instant, with and without the tiles' sea
// able to hide the water; pixels that differ are patches.
import { chromium } from 'playwright-core';
const [out = '/tmp/trough', base = 'http://127.0.0.1:3174'] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (/Shader Error|GL_INVALID/.test(m.text())) errors.push(m.text().slice(0, 1500)); });
try {
  await page.goto(base + '/explore/36.9593,-122.0190?debug&runtime=stream', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.quadTerrain, null, { timeout: 60000 });
  await page.evaluate(() => { const e = window.__tideline; e.qualityMode = 'fixed'; e.applyQuality(0); e.setTime(Date.parse('2026-12-16T20:00Z') / 1000); });
  const views = [
    ['wharf', 520, 0.17, 0.56, -122.0178, 36.9578, null],
    ['wharf-big', 520, 0.17, 0.56, -122.0178, 36.9578, { h: 6, period: 18, from: 200 }],
    ['offshore-big', 900, 0.25, 2.6, -122.0178, 36.9540, { h: 6, period: 18, from: 200 }],
    ['beach-big', 260, 0.2, 0.1, -122.0120, 36.9625, { h: 6, period: 18, from: 200 }],
    ['above-big', 1500, 0.8, 0.56, -122.0178, 36.9578, { h: 6, period: 18, from: 200 }],
  ];
  let last = null, first = false, bad = 0;
  for (const [name, distance, pitch, yaw, lon, lat, waves] of views) {
    const fresh = !first || (waves && !last);
    first = true;
    if (waves && !last) await page.evaluate((w) => window.__tideline.setSim({ waves: w }), waves);
    last = waves;
    await page.evaluate(([distance, pitch, yaw, lon, lat]) => {
      const s = window.__tideline.scene, [x, z] = s.farField.toLocal(lon, lat);
      Object.assign(s.camera, { distance, pitch, yaw, target: [x, 0, z] });
    }, [distance, pitch, yaw, lon, lat]);
    await page.waitForTimeout(9000);
    // The waves start once every window tile is in and their fields are baked.
    await page.waitForFunction(() => window.__tideline.scene.tileProg.every((v) => v >= 1), null, { timeout: 40000 }).catch(() => errors.push('window tiles missing'));
    await page.waitForTimeout(fresh ? 16000 : 4000);
    const runs = [];
    for (let k = 0; k < 5; k++) {
    await page.waitForTimeout(1300);
    const r = await page.evaluate(() => {
      const s = window.__tideline.scene, r = s.renderer, gl = r.getContext();
      const water = s.meshes.water, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      const T = water.material, old = { blending: T.blending, transparent: T.transparent };
      // Direct to the canvas, water only differing: depth test against the drawn tiles, or none.
      const shot = () => { r.setRenderTarget(null); r.render(s.scene, s.view); const a = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, a); return a; };
      const hidden = [];
      s.scene.traverse((o) => { if (o.isMesh && o.visible && o !== water && !s.quadTerrain.group.getObjectById(o.id) && !(o.renderOrder === 50)) { hidden.push(o); o.visible = false; } });
      const a = shot();
      T.depthTest = false;
      const b = shot();
      T.depthTest = true;
      // Land in front of water also differs: only count where the tiles alone draw sea.
      const tiles = s.quadTerrain.group.children.filter((o) => o.visible);
      water.visible = false;
      const c = shot();
      water.visible = true;
      for (const o of hidden) o.visible = true;
      Object.assign(T, old);
      let covered = 0, sea = 0;
      const d = (p, q, i) => Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]);
      for (let i = 0; i < a.length; i += 4) {
        if (d(b, c, i) > 6) sea++;                       // water would show here
        if (d(a, c, i) === 0 && d(b, c, i) > 6) covered++; // but the tiles hide it
      }
      // Where the patches are, and what the tiles and the simulation think is there.
      const at = [];
      for (let n = 0, i = 0; i < a.length; i += 4) {
        if (d(a, c, i) !== 0 || d(b, c, i) <= 6 || n++ % Math.max(1, Math.floor(covered / 8))) continue;
        const px = (i / 4) % w, py = h - 1 - Math.floor(i / 4 / w), p = s.rayToPlane(px, py, s.camera.target[1]);
        if (!p) continue;
        const [lon, lat] = s.farField.lonLat(p[0], p[1]), g = s.quadTerrain.ground(lon, lat);
        at.push([px, py, g && +g.h.toFixed(2), g?.z, +(s.elevationAtWorld(p[0], p[1]) ?? NaN).toFixed(2)]);
      }
      return { level: +s.level.toFixed(2), at, tiles: tiles.length, waterPx: sea, coveredPx: covered, share: +(covered / Math.max(1, sea)).toFixed(4), swell: s.shared.uSwell.value.map((v) => +v.x.toFixed(2)), waveFade: s.waveFade, window: s.tileProg };
    });
    runs.push(r);
    }
    const r = runs.sort((x, y) => y.share - x.share)[0];
    await page.screenshot({ path: `${out}-${name}.jpg`, quality: 88 });
    console.log(name, 'shares', runs.map((x) => x.share).join(' '), JSON.stringify(r));
    bad = Math.max(bad, r.share);
  }
  console.log('worst share', bad, 'errors', JSON.stringify(errors));
} finally { await browser.close(); }
