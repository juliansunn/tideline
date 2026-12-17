import { chromium } from 'playwright-core';
import { writeFile } from 'node:fs/promises';
const [tag = 'base', mode = 'window', base = 'http://127.0.0.1:3174'] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1 });
const dir = 'docs/bench/stream/' + tag;
const out = { chrome: browser.version(), mode, errors: [], shots: [], checkpoints: [] };
page.on('pageerror', (e) => out.errors.push(e.message));
page.on('console', (m) => {
  if (/Shader Error|GL_INVALID/.test(m.text())) out.errors.push(m.text().slice(0, 500));
});
await page.addInitScript(() => {
  performance.setResourceTimingBufferSize(10000);
  window.framesMs = [];
  window.passes = {};
  let last;
  function tick(t) {
    if (last) framesMs.push([t, t - last]);
    last = t;
    const e = window.__tideline;
    if (e && !window.attached) {
      window.attached = performance.now();
      e.qualityMode = 'fixed';
      e.applyQuality(0);
      e.setTime(Date.parse('2026-12-16T20:00Z') / 1000);
      const s = e.scene,
        r = s.renderer,
        render = r.render;
      r.info.autoReset = false;
      r.render = function (scene, cam) {
        const b = r.info.render,
          n = b.triangles,
          c = b.calls,
          start = performance.now();
        const result = render.call(this, scene, cam);
        const key =
          cam === s.view
            ? 'main'
            : cam === s.reflection?.cam
              ? 'mirror'
              : scene === s.layers
                ? 'shadow'
                : scene === s.post?.scene
                  ? 'post'
                  : scene === s.groundMap?.scene
                    ? 'height'
                    : 'other';
        const a = (passes[key] ??= [0, 0, 0, 0]);
        a[0]++;
        a[1] += b.triangles - n;
        a[2] += b.calls - c;
        a[3] += performance.now() - start;
        return result;
      };
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
});
async function shot(name) {
  const checkpoint = await page.evaluate(() => {
    const s = window.__tideline?.scene,
      q = s?.quadTerrain;
    const first = window.__first;
    const preview = !!document.querySelector('canvas[aria-label="Explore terrain"]');
    const target = s?.camera.target;
    const point = s?.farField?.lonLat(target[0], target[2]);
    const z =
      preview && first?.submit
        ? Math.max(
            -1,
            ...Object.keys(first)
              .filter((k) => /^z/.test(k) && first[k] <= first.last)
              .map((k) => Number(k.slice(1))),
          )
        : q?.photoAt(...point, true);
    return { at: performance.now(), preview, z, detail: window.__tlStats?.detailParts?.(), pending: q?.pending };
  });
  const start = checkpoint.at;
  out.checkpoints.push({ name, ...checkpoint });
  await page.screenshot({ path: dir + '-' + name + '.jpg', quality: 87, timeout: 15000 });
  out.shots.push([name, start, await page.evaluate(() => performance.now())]);
}
async function report(name) {
  const data = await page.evaluate(() => {
    const a = framesMs
        .splice(0)
        .map((x) => x[1])
        .sort((a, b) => a - b),
      q = (p) => a[Math.floor(p * a.length)];
    const s = window.__tideline?.scene,
      draw = passes;
    window.passes = {};
    const resources = performance
      .getEntriesByType('resource')
      .map((r) => [new URL(r.name).host, r.startTime, r.duration, r.transferSize]);
    performance.clearResourceTimings();
    const coverage = {
      samples: 0,
      missing: 0,
      sharp: 0,
      tiles: s?.quadTerrain?.tileCount,
      timings: s?.quadTerrain?.timings,
      bytes: s?.quadTerrain?.usage,
      wave: s?.waveFade,
      window: s?.tileProg,
    };
    if (s?.quadTerrain)
      for (let i = -4; i <= 4; i++)
        for (let j = -3; j <= 3; j++) {
          const point = s.rayToPlane(512 + i * 112, 320 + j * 96, s.camera.target[1]);
          if (!point) continue;
          const [lon, lat] = s.farField.lonLat(point[0], point[1]);
          const z = s.quadTerrain.photoAt(lon, lat, true);
          const d = Math.hypot(...point.map((p, k) => p - s.eye()[2 * k]), s.eye()[1] - s.camera.target[1]);
          const px =
            (((40075016.686 * Math.cos((lat * Math.PI) / 180)) / 2 ** z / (z === 17 ? 512 : 256)) * 320) /
            Math.tan(Math.PI / 8) /
            d;
          if (!i && !j) Object.assign(coverage, { centerZ: z, centerPx: px });
          coverage.samples++;
          if (z < 0) coverage.missing++;
          else if (px <= 1.3 || z === 17) coverage.sharp++;
        }
    return {
      detail: window.__tlStats?.detailParts?.(),
      flying: s?.flying,
      byKind: window.byKind,
      first: window.__first,
      coverage,
      attached: window.attached,
      t: performance.now(),
      n: a.length,
      p50: q(0.5),
      p95: q(0.95),
      p99: q(0.99),
      stalls: a.filter((x) => x > 50).length,
      draw,
      heap: performance.memory.usedJSHeapSize,
      gpu: s?.renderer.info.memory,
      eye: s?.eye(),
      pending: s?.quadTerrain?.pending,
      resources,
    };
  });
  out[name] = data;
  console.log(name, JSON.stringify({ ...data, resources: data.resources.length }));
  await writeFile(dir + '.json', JSON.stringify(out));
}
try {
  const nav = async (coords) =>
    page.goto(base + '/explore/' + coords + '?debug&' + (mode === 'stream' ? 'runtime=stream' : 'terrain=' + mode), {
      waitUntil: 'commit',
    });
  const sc = '36.9593,-122.0190';
  await nav(sc);
  for (const ms of [250, 1000, 2000, 5000, 12000]) {
    await page.waitForTimeout(Math.max(0, ms - (await page.evaluate(() => performance.now()))));
    await shot(ms);
  }
  await report('cold');
  await page.waitForFunction(() => window.__tideline?.scene, null, { timeout: 30000 });
  for (const [name, distance, pitch, yaw] of [
    ['region', 240000, 0.92, 0.4],
    ['return', 520, 0.17, 0.56],
  ]) {
    await page.evaluate(
      ([distance, pitch, yaw]) => {
        const s = window.__tideline.scene,
          [x, z] = s.farField.toLocal(-122.0178, 36.9578);
        Object.assign(s.camera, { distance, pitch, yaw, target: [x, 0, z] });
      },
      [distance, pitch, yaw],
    );
    await page.waitForTimeout(name === 'region' ? 4000 : 12000);
    await shot(name);
    await report(name);
  }
  await page.evaluate(() => {
    const s = window.__tideline.scene,
      r = s.renderer,
      draw = r.renderBufferDirect;
    window.byKind = {};
    r.renderBufferDirect = function (cam, scene, g, m, o, group) {
      const key =
        (cam === s.view ? 'main' : cam === s.reflection?.cam ? 'mirror' : 'other') +
        '-' +
        (g.userData.full
          ? 'trees'
          : g.attributes.aAnchor
            ? 'structures'
            : o === s.meshes.water
              ? 'water'
              : g.attributes.aUV
                ? 'quad'
                : 'misc');
      const a = (window.byKind[key] ??= [0, 0, 0]),
        n = r.info.render.triangles,
        t = performance.now();
      draw.call(this, cam, scene, g, m, o, group);
      a[0]++;
      a[1] += r.info.render.triangles - n;
      a[2] += performance.now() - t;
    };
  });
  await page.waitForTimeout(5000);
  await report('hold');
  await nav('37.7946,-122.3999');
  await page.waitForTimeout(9000);
  await shot('sf');
  await report('sf');
  await page
    .getByRole('button', { name: /Fly/ })
    .first()
    .click({ timeout: 5000 })
    .catch((e) => out.errors.push(e.message));
  await page
    .getByRole('dialog', { name: 'Pick a ride' })
    .getByRole('button', { name: /Skylark/ })
    .click({ timeout: 6000 })
    .catch((e) => out.errors.push(e.message));
  await page.waitForTimeout(6000);
  await shot('flight');
  await report('flight');
  await nav(sc);
  await page.waitForTimeout(250);
  await shot('warm');
  await page.waitForTimeout(5000);
  await shot('revisit');
  await report('warm');
} finally {
  await browser.close();
}
