// Fixed camera. Compare the same Wharf view with and without the detail layer.
import { mkdir, writeFile } from 'node:fs/promises';
import { openBenchPage } from './bench-browser.mjs';

const [dir, base = 'http://127.0.0.1:3287'] = process.argv.slice(2);
if (!dir || process.env.CDP) throw Error('Use local Chrome, OUT [BASE]');
await mkdir(dir, { recursive: true });
const { page, version, close } = await openBenchPage({ width: 680, height: 480 }, 1);
const report = { version, samples: [], errors: [] };
page.on('pageerror', e => report.errors.push(e.message));
try {
  await page.goto(base + '/explore/36.9517,-122.0368?debug&rung=4', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene.firstViewReady && window.__detail);
  await page.evaluate(() => window.__tideline.setTime(new Date().setUTCHours(20, 0, 0, 0) / 1000));
  for (const label of ['west', 'settled', 'wharf', 'on', 'off', 'on-again']) {
    const sample = await page.evaluate(async label => {
      const e = window.__tideline, s = e.scene, far = s.farField;
      const west = ['west', 'settled'].includes(label);
      const [lon, lat] = west ? [-122.0368, 36.9517] : [-122.017, 36.9556];
      const [x, z] = far.toLocal(lon, lat);
      Object.assign(s.camera, { target: [x, 0, z], yaw: west ? 0 : 0.24, pitch: 0.45, distance: 220 });
      window.__detail.enabled = label !== 'off';
      const frame = () => new Promise(requestAnimationFrame);
      const near = window.__closeup.levels;
      const step = (l) => {
        const tx = Math.floor((lon + 180) / 360 * 2 ** l.z);
        const ty = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** l.z);
        const i = l.slot.indexOf(tx + '/' + ty);
        return { z: l.z, ready: l.ready.filter(Boolean).length, fade: l.fade[i] ?? 0 };
      };
      let prev, jump = 0, land, landJump = 0, t = await frame();
      const begin = t, info = s.renderer.info, auto = info.autoReset;
      const ms = [], cpu = [], tris = [], transitions = [];
      info.autoReset = false;
      try {
        do {
          info.reset();
          const next = await frame();
          ms.push(next - t);
          cpu.push(e.cpuMs);
          tris.push(info.render.triangles);
          t = next;
          const ground = s.groundWithSource(...far.toLocal(lon, lat));
          if (ground && prev) jump = Math.max(jump, Math.abs(ground.h - prev.h));
          if (ground?.src !== prev?.src) transitions.push([Math.round(t - begin), ground]);
          prev = ground;
          if (west) {
            const nextLand = s.groundWithSource(...far.toLocal(lon, 36.953));
            if (land && nextLand) landJump = Math.max(landJump, Math.abs(land.h - nextLand.h));
            land = nextLand;
          }
          if (s.renderer.getContext().isContextLost()) throw Error('context lost');
        } while (t - begin < 6000);
      } finally { info.autoReset = auto; }
      const p = (a, f) => +a.sort((x, y) => x - y)[Math.ceil(a.length * f) - 1].toFixed(2);
      return { label, n: ms.length, ms: [p(ms, .5), p(ms, .95), p(ms, .99)], cpu95: p(cpu, .95),
        tris: p(tris, .5), jump, land, landJump, transitions, photos: near.map(step), refining: window.__world.refining,
        detail: window.__detail.tiles.size, pose: s.camera.target };
    }, label);
    console.log(sample);
    report.samples.push(sample);
    await page.screenshot({ path: dir + '/' + label + '.jpg' });
    await writeFile(dir + '/hold.json', JSON.stringify(report, null, 2));
  }
  if (report.errors.length) process.exitCode = 1;
} finally { await close(); }
