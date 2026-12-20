// Render the real sky and forecast deck with fixed weather and no network data.
// node scripts/cloud-check.mjs /tmp/clouds.png [--volume] [--peaks] [--msaa] [--cost] [--storms]
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import assert from 'node:assert/strict';

const server = await createServer({ configFile: false, server: { host: '127.0.0.1', port: 5189, hmr: false } });
try {
  await server.listen();
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 810 } });
    const errors = [];
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.route('**/fixture.html', route => route.fulfill({ contentType: 'text/html', body: '<body style="margin:0"><link rel="icon" href="data:,">' }));
    await page.goto(new URL('/fixture.html', server.resolvedUrls.local[0]).href);
    const checks = await page.evaluate(async ({ volume, peaks, cost, msaa, storms }) => {
      window.process = { env: { TL_BUILD: 'fixture' } };
      const { CloudDeck } = await import('/src/sim/cloudDeck.ts');
      const { SKY_VS, SKY_FS } = await import('/src/sim/shaders.ts');
      const { CLEAR, skyState } = await import('/src/sim/sky.ts');
      const T = await import('/node_modules/three/build/three.module.js');
      const renderer = new T.WebGLRenderer({ preserveDrawingBuffer: true });
      renderer.setSize(960, 810);
      document.body.append(renderer.domElement);
      const layers = new T.Scene();
      const farField = { origin: new T.Vector4(), scale: new T.Vector2(100000, 100000) };
      const shared = { uLightning: { value: new T.Vector3() } };
      const controller = new CloudDeck({ layers, farField, shared, viewRange: 1000, exag: 1, sky: { night: 1 } }, () => 0);
      controller.setVolumetric(volume);
      const deck = layers.children[0];
      const tex = new T.DataTexture(new Uint8Array(4), 1, 1);
      const quad = new T.PlaneGeometry(2, 2);
      quad.setAttribute('aUV', quad.attributes.uv);
      const sky = new T.Mesh(quad, new T.RawShaderMaterial({
        glslVersion: T.GLSL3, vertexShader: SKY_VS, fragmentShader: SKY_FS,
      }));
      sky.frustumCulled = false;
      layers.add(sky);
      const camera = new T.PerspectiveCamera(54, 480 / 270, 1, 120000);
      const gl = renderer.getContext();
      const frames = [];
      let target;
      const sheet = document.createElement('canvas');
      sheet.width = 960;
      sheet.height = 810;
      function render(i, alt, height, cover, rain = 0, pan = null) {
        const s = skyState({ alt, az: 15 }, { alt: -30, az: 180 }, 0, { ...CLEAR, cloud: cover, rainMm: rain });
        camera.position.set(0, height, 0);
        camera.rotation.x = pan === null ? (height > 1400 ? -0.59 : 0.49) : 0.06;
        if (pan !== null) camera.setViewOffset(480, 270, pan, 0, 480, 270);
        camera.updateMatrixWorld();
        tex.image.data.set([255 * cover, 0, 0, rain * 10]);
        tex.needsUpdate = true;
        const values = {
          uEye: camera.position, uExag: 1, uWind: new T.Vector2(8, 0), uSun: s.key, uSunColor: s.keyColor, uSunDisc: s.sunDir,
          uAmbient: s.ambient, uGlow: s.glow, uFogColor: s.horizon, uFogNear: s.fogNear,
          uFogFar: s.fogFar, uCloud: cover, uNight: s.night, uRain: s.rain, uDeckOn: 1,
          uZenith: s.zenith, uHorizon: s.horizon, uMoonDir: s.moonDir,
          uInvViewProj: camera.matrixWorld.clone().multiply(camera.projectionMatrixInverse),
          uBox: new T.Vector4(-0.5, -0.5, 0.5, 0.5), uField: tex, uOpacity: 1, uN: 1,
        };
        for (const mesh of [sky, deck]) {
          for (const [key, value] of Object.entries(values)) mesh.material.uniforms[key] = { value };
        }
        const x = i % 2 * 480, y = 540 - Math.floor(i / 2) * 270;
        if (target) renderer.setRenderTarget(target);
        else renderer.setViewport(x, y, 480, 270);
        if (!target) {
          renderer.setScissor(x, y, 480, 270);
          renderer.setScissorTest(true);
        }
        function pixels(visible) {
          deck.visible = visible;
          renderer.render(layers, camera);
          const buf = new Uint8Array(480 * 270 * 4);
          if (target) {
            renderer.readRenderTargetPixels(target, 0, 0, 480, 270, buf);
            const image = new ImageData(480, 270);
            for (let row = 0; row < 270; row++)
              image.data.set(buf.subarray(row * 1920, (row + 1) * 1920), (269 - row) * 1920);
            sheet.getContext('2d').putImageData(image, x, 540 - y);
          } else gl.readPixels(x, y, 480, 270, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          return buf;
        }
        if (pan !== null) return pixels(true);
        const clear = pixels(false), cloudy = pixels(true);
        frames.push(cloudy.some((v, j) => v !== clear[j]));
      }
      // Rotate warmed bursts. One readback at each boundary prevents
      // charging queued GPU work to the next mode. Exclude switches,
      // compilation, texture upload and canvas presentation.
      const timings = [];
      if (cost && !storms) {
        const pixel = new Uint8Array(4);
        const bench = new T.WebGLRenderTarget(960, 540, { samples: msaa ? 4 : 0 });
        const drain = () => renderer.readRenderTargetPixels(bench, 0, 0, 1, 1, pixel);
        const capture = deck.onBeforeRender;
        const modes = ['sky', 'layer', 'firstHit', 'volume'];
        for (const height of [50, 1950]) {
          const runs = Object.fromEntries(modes.map(mode => [mode, []]));
          for (let i = 0; i < 9; i++) for (let j = 0; j < modes.length; j++) {
            const mode = modes[(i + j) % modes.length];
            controller.setVolumetric(mode === 'volume' || mode === 'firstHit');
            deck.onBeforeRender = mode === 'firstHit' ? () => {} : capture;
            deck.material.uniforms.uClipClouds.value = false;
            renderer.setRenderTarget(null);
            render(0, 25, height, 0.58, 0, 0);
            deck.visible = mode !== 'sky';
            renderer.setScissorTest(false);
            renderer.setRenderTarget(bench);
            renderer.render(layers, camera);
            drain();
            const start = performance.now();
            for (let k = 0; k < 8; k++) renderer.render(layers, camera);
            drain();
            runs[mode].push((performance.now() - start) / 8);
          }
          for (const [mode, times] of Object.entries(runs))
            timings.push({ height, mode, medianMs: times.sort((a, b) => a - b)[4] });
        }
        renderer.setRenderTarget(null);
        bench.dispose();
        deck.onBeforeRender = capture;
        controller.setVolumetric(volume);
        camera.clearViewOffset();
      }
      // Offset the frustum by exactly one pixel. Adjacent images now
      // share rays, so differences after alignment measure shimmer without
      // confusing it with real motion of silhouettes or changing weather.
      const motion = [];
      if (volume) {
        for (const height of [50, 1390, 1950, 2750]) {
          const a = render(0, 25, height, 0.55, 0, 0);
          const b = render(0, 25, height, 0.55, 0, 1);
          let error = 0, spikes = 0, count = 0;
          for (let y = 90; y < 175; y++) for (let x = 0; x < 479; x++) {
            const k = 4 * (y * 480 + x) + 1;
            const delta = Math.abs(a[k + 4] - b[k]);
            error += delta * delta;
            if (delta > 8) spikes++;
            count++;
          }
          motion.push({ height, rms: Math.sqrt(error / count), spikes });
        }
        camera.clearViewOffset();
      }
      // A solid foreground surface ten metres away must hide even a storm.
      const wall = new T.Mesh(new T.PlaneGeometry(100, 100), new T.MeshBasicMaterial({ color: 0x384753 }));
      wall.position.set(0, 50, -10);
      layers.add(wall);
      render(0, 40, 50, 1);
      layers.remove(wall);
      // Swap both ways after the first shader has been compiled.
      controller.setVolumetric(!volume);
      render(0, 40, 1400, 0.65);
      controller.setVolumetric(volume);
      render(0, 40, 50, 0.56);
      render(1, 9, 50, 0.55);
      render(2, 17, 3400, 0.62);
      render(3, 22, 50, 0.94, 6);
      render(4, -15, 50, 0.6);
      render(5, 30, 50, 0);
      render(5, 30, 1400, 0.65);
      const occlusion = [];
      if (peaks) {
        target = new T.WebGLRenderTarget(480, 270, { samples: msaa ? 4 : 0 });
        if (volume) {
          // In dense cloud, a retreating wall must reveal progressively
          // more fog, not switch from clear to opaque at the first hit.
          layers.add(wall);
          wall.scale.setScalar(30);
          for (const distance of [10, 80, 200, 600]) {
            wall.position.set(0, 1950, -distance);
            const buf = render(0, 25, 1950, 1, 0, 0);
            occlusion.push(buf[(135 * 480 + 240) * 4 + 1]);
          }
          layers.remove(wall);
        }
        // An opaque summit crosses both boundaries of the 1.4–2.7 km deck.
        const peak = new T.Mesh(new T.ConeGeometry(3800, 3400, 12), wall.material);
        peak.position.set(0, 1700, -6000);
        // Match the canvas wall colour in the linear render target.
        peak.material.color.convertLinearToSRGB();
        layers.add(peak);
        for (const [i, height] of [500, 1300, 1500, 1900, 2600, 2800].entries())
          render(i, 25, height, 0.55, 0, 0);
        renderer.domElement.replaceWith(sheet);
      }
      if (storms) {
        const { packGrid } = await import('/src/data/weatherGrid.ts');
        const points = Array.from({ length: 25 }, (_, i) => ({
          hourly: { time: [0], precipitation: [i === 17 ? 12 : 0], weather_code: [i === 17 ? 95 : 1] },
        }));
        controller.grid = packGrid(-0.5, -0.5, points);
        controller.frame = new Float32Array(100);
        controller.storms = new Float32Array(25);
        controller.tex = new T.DataTexture(new Uint8Array(100), 5, 5);
        controller.loading = true;
        controller.update();
        const before = render(0, 30, 50, 0.28, 0, 0);
        controller.update(9);
        const low = render(1, 30, 50, 0.28, 0, 0);
        if (!before.some((v, j) => v !== low[j])) throw Error('Missing rain shafts');
        controller.update();
        // Force a branched strike for this fixture, independent of frame time.
        const lightning = controller.lightning;
        const random = Math.random;
        try {
          Math.random = () => 0.2;
          lightning.next = 0;
          lightning.update(0, controller.cells, 1400, 1);
          lightning.update(65, controller.cells, 1400, 1);
        } finally { Math.random = random; }
        shared.uLightning.value.set(0, -25000, 0.3);
        const lit = render(2, -15, 50, 0.3, 0, 0);
        shared.uLightning.value.z = 0;
        const dark = render(3, -15, 50, 0.3, 0, 0);
        if (cost) {
          const bench = new T.WebGLRenderTarget(960, 540);
          const pixel = new Uint8Array(4);
          renderer.setRenderTarget(bench);
          const drain = () => renderer.readRenderTargetPixels(bench, 0, 0, 1, 1, pixel);
          const runs = { shaftsOff: [], shaftsOn: [] };
          for (let i = 0; i < 9; i++) for (const rung of (i % 2 ? [6, 0] : [0, 6])) {
            controller.update(rung);
            lightning.mesh.visible = false;
            shared.uLightning.value.z = 0;
            renderer.render(layers, camera);
            drain();
            const start = performance.now();
            for (let k = 0; k < 8; k++) renderer.render(layers, camera);
            drain();
            runs[rung ? 'shaftsOff' : 'shaftsOn'].push((performance.now() - start) / 8);
          }
          for (const [mode, times] of Object.entries(runs))
            timings.push({ height: 50, mode, medianMs: times.sort((a, b) => a - b)[4] });
          renderer.setRenderTarget(null);
          bench.dispose();
        }
        if (!lit.some((v, j) => v > dark[j])) throw Error('Missing storm light');
      }
      return { occlusion, clipped: deck.material.uniforms.uClipClouds.value, frames, motion, timings, error: gl.getError() };
    }, { storms: process.argv.includes('--storms'), volume: process.argv.includes('--volume'), peaks: process.argv.includes('--peaks'), msaa: process.argv.includes('--msaa'), cost: process.argv.includes('--cost') });
    assert.deepEqual(errors, []);
    const volume = process.argv.includes('--volume');
    if (process.argv.includes('--peaks')) assert.equal(checks.clipped, volume);
    if (checks.occlusion.length) {
      console.log('Green through 10, 80, 200, 600 m of cloud', checks.occlusion);
      const [a, b, c, d] = checks.occlusion;
      assert.ok(a < b && b < c && c < d, 'Non-progressive cloud occlusion');
    }
    if (checks.timings.length) console.table(checks.timings);
    if (volume) {
      console.table(checks.motion);
      for (const { height, rms, spikes } of checks.motion) {
        assert.ok(rms < 2 && spikes < 400, 'Excessive horizon shimmer at ' + height + ' m');
      }
    }
    assert.deepEqual({ frames: checks.frames, error: checks.error }, { frames: [false, !volume, true, true, true, true, true, false, volume], error: 0 });
    await page.screenshot({ path: process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '/tmp/clouds.png' });
  } finally { await browser.close(); }
} finally { await server.close(); }
