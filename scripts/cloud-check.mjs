// Render the real sky and forecast deck with fixed weather and no network data.
// node scripts/cloud-check.mjs /tmp/clouds.png [--volume]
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
    const checks = await page.evaluate(async volume => {
      const { CloudDeck } = await import('/src/sim/cloudDeck.ts');
      const { SKY_VS, SKY_FS } = await import('/src/sim/shaders.ts');
      const { CLEAR, skyState } = await import('/src/sim/sky.ts');
      const T = await import('/node_modules/three/build/three.module.js');
      const renderer = new T.WebGLRenderer({ preserveDrawingBuffer: true });
      renderer.setSize(960, 810);
      document.body.append(renderer.domElement);
      const layers = new T.Scene();
      const farField = { origin: new T.Vector4(), scale: new T.Vector2(100000, 100000) };
      const controller = new CloudDeck({ layers, farField, shared: {} }, () => 0);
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
      function render(i, alt, height, cover, rain = 0) {
        const s = skyState({ alt, az: 15 }, { alt: -30, az: 180 }, 0, { ...CLEAR, cloud: cover, rainMm: rain });
        camera.position.set(0, height, 0);
        camera.rotation.x = height > 1400 ? -0.59 : 0.49;
        camera.updateMatrixWorld();
        tex.image.data.set([255 * cover, 0, 0, rain * 10]);
        tex.needsUpdate = true;
        const values = {
          uEye: camera.position, uSun: s.key, uSunColor: s.keyColor, uSunDisc: s.sunDir,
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
        renderer.setViewport(x, y, 480, 270);
        renderer.setScissor(x, y, 480, 270);
        renderer.setScissorTest(true);
        function pixels(visible) {
          deck.visible = visible;
          renderer.render(layers, camera);
          const buf = new Uint8Array(480 * 270 * 4);
          gl.readPixels(x, y, 480, 270, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          return buf;
        }
        const clear = pixels(false), cloudy = pixels(true);
        frames.push(cloudy.some((v, j) => v !== clear[j]));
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
      return { frames, error: gl.getError() };
    }, process.argv.includes('--volume'));
    assert.deepEqual(errors, []);
    const volume = process.argv.includes('--volume');
    assert.deepEqual(checks, { frames: [false, !volume, true, true, true, true, true, false, volume], error: 0 });
    await page.screenshot({ path: process.argv[2] ?? '/tmp/clouds.png' });
  } finally { await browser.close(); }
} finally { await server.close(); }
