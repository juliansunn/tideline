// Streets up close: the real buildings, roads and traffic (detail.ts, cars.ts)
// on live map tiles, over flat ground, without the rest of the viewer.
// node scripts/street-check.mjs out-dir [lat,lon] [name:x:height:z:yaw:pitch:sunAlt[:rain] ...]
//   name:car:n:metres:turn:height:sunAlt looks at the n-th car near the point, from turn degrees off its nose.
//   x, z: metres east and south of the point; yaw: degrees clockwise from north.
// CHROME=/path/to/chrome picks a browser other than the installed Chrome.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const [dir = 'check-out/street', at = '36.9741,-122.0308', ...views] = process.argv.slice(2);
const [lat, lon] = at.split(',').map(Number);
if (!views.length) views.push('street:0:1.7:0:20:-2:40', 'corner:0:6:0:110:-12:40', 'above:0:35:0:20:-35:40', 'dusk:0:1.7:0:20:-2:-8');
await mkdir(dir, { recursive: true });
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-street',
  // (In the page and its workers.)
  plugins: [{ name: 'process-env', transform: (code, id) => (id.includes('/src/') && code.includes('process.env') ? `const process = { env: { NODE_ENV: 'test', TL_BUILD: 'street-check' } };${code}` : undefined) }],
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5193), strictPort: true, hmr: false },
});
try {
  await server.listen();
  const proxy = process.env.HTTPS_PROXY;
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
    args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
    ...(proxy ? { proxy: { server: proxy, bypass: '127.0.0.1' } } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1280), height: Number(process.env.H ?? 720) } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Shader Error|GL_INVALID|VALIDATE_STATUS|program/i.test(m.text())) errors.push(m.text().slice(0, 1500)); });
    await page.route('**/fixture.html', (r) => r.fulfill({ contentType: 'text/html', body: '<body style="margin:0"><link rel="icon" href="data:,">' }));
    await page.goto(new URL('/fixture.html', server.resolvedUrls.local[0]).href);
    await page.evaluate(async ({ lat, lon }) => {
      const T = await import('/node_modules/three/build/three.module.js').catch(() => null) ?? await import('three');
      const { Detail } = await import('/src/sim/detail.ts');
      const { Cars } = await import('/src/sim/cars.ts');
      const { SunShadow } = await import('/src/sim/shadows.ts');
      const { SKY_VS, SKY_FS } = await import('/src/sim/shaders.ts');
      const { CLEAR, skyState } = await import('/src/sim/sky.ts');
      const { tilesUrl } = await import('/src/sim/labels.ts');
      const r = new T.WebGLRenderer({ preserveDrawingBuffer: true, antialias: true });
      r.setSize(innerWidth, innerHeight);
      r.outputColorSpace = T.LinearSRGBColorSpace; // the shaders write display colours, as in the viewer
      document.body.append(r.domElement);
      const cam = new T.PerspectiveCamera(50, innerWidth / innerHeight, 0.2, 9000);
      const none = new T.DepthTexture(1, 1);
      none.compareFunction = T.LessEqualCompare; none.needsUpdate = true;
      const V3 = () => new T.Vector3();
      const u = Object.fromEntries(Object.entries({
        uEye: V3(), uSun: V3(), uSunColor: V3(), uSunDisc: V3(), uAmbient: V3(), uGlow: V3(), uFogColor: V3(), uZenith: V3(), uHorizon: V3(), uMoonDir: V3(),
        uLightning: V3(), uHaze: new T.Vector4(1, 0, 0, 0.75), uFogNear: 5000, uFogFar: 32000, uCloud: 0.1, uNight: 0, uRain: 0, uLit: 0.5, uExag: 1, uDeckOn: 1,
        uPixelAngle: (2 * Math.tan((25 * Math.PI) / 180)) / innerHeight, uInvViewProj: new T.Matrix4(), uReflPass: 0, uThinD: 900, uLevel: 0, uRise: 0,
        uShadowMap: none, uShadowMat: new T.Matrix4(), uShadowOn: 0, uShadowTexel: 1 / 2048, uShadowOff: 1, uShadowFar: none, uShadowFarMat: new T.Matrix4(), uShadowFarOff: 0,
        uMoonTex: null, uMoonTexOn: 0, uTime: 0,
      }).map(([k, value]) => [k, { value }]));
      const scene = new T.Scene(), layers = new T.Group();
      scene.add(layers);
      const sky = new T.Mesh(new T.PlaneGeometry(2, 2), new T.RawShaderMaterial({ glslVersion: T.GLSL3, vertexShader: SKY_VS, fragmentShader: SKY_FS, uniforms: u, depthWrite: false }));
      sky.geometry.setAttribute('aUV', sky.geometry.attributes.uv);
      sky.frustumCulled = false; sky.renderOrder = 50;
      scene.add(sky);
      const { COMMON } = await import('/src/sim/shaders.ts');
      const ground = new T.Mesh(new T.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2).translate(0, 5, 0), new T.RawShaderMaterial({ glslVersion: T.GLSL3, uniforms: u,
        vertexShader: COMMON + 'in vec3 position; uniform mat4 projectionMatrix, viewMatrix; out vec3 vPos; void main() { vPos = position; vec2 d = vPos.xz - uEye.xz; vPos.y -= dot(d, d) / 12742000.0; gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0); }',
        fragmentShader: COMMON + 'in vec3 vPos; out highp vec4 c; void main() { float n = vnoise(vPos.xz * 0.2) + vnoise(vPos.xz * 1.7) * 0.5; vec3 g = mix(vec3(0.33, 0.37, 0.24), vec3(0.45, 0.42, 0.34), n * 0.6); c = vec4(aerialPerspective(g * (uAmbient + uSunColor * max(uSun.y, 0.0) * sunShadow(vPos, vec3(0, 1, 0))), vPos, 0.0), 1.0); }' }));
      ground.geometry = ground.geometry.toNonIndexed(); ground.renderOrder = 60; ground.frustumCulled = false;
      scene.add(ground);
      const sx = 111320 * Math.cos((lat * Math.PI) / 180), sy = 110950;
      const stub = {
        shared: u, layers, groundMap: null, exag: 1, streaming: true, thinD: 900, canvas: r.domElement, cssW: innerWidth,
        farField: { scale: { x: sx, y: sy }, toLocal: (a, b) => [(a - lon) * sx, (lat - b) * sy], lonLat: (x, z) => [lon + x / sx, lat - z / sy] },
        // A steep camera asks for a small block of tiles; what's drawn is cam's.
        camera: { target: [0, 5, 0], distance: 60, pitch: 1.3 }, viewCamera: { fov: 50, aspect: 1.7 }, viewRange: 60,
        groundAt: () => 5, groundWithSource: () => ({ src: 'flat' }), viewPriority: () => 0, lead: () => [0, 0], eyePos: () => u.uEye.value, easeThin() {}, warm() {},
        inView: (x0, _a, z0, x1, _b, z1) => Math.hypot(Math.max(x0, 0, -x1), Math.max(z0, 0, -z1)) < 1500,
      };
      const detail = new Detail(stub, tilesUrl());
      const clock = { t: Date.UTC(2026, 5, 17, 16) / 1000, tz: 'America/Los_Angeles' };
      const cars = new Cars(stub, detail, () => clock);
      const shadow = new SunShadow(2048);
      const step = () => { detail.update(); cars.update(); };
      const pump = setInterval(step, 60);
      window.__busy = () => [...detail.tiles.values()].filter((t) => !t.lite && t.missing.filter((m) => m !== 'canopy').length === 0).length;
      window.__shot = (v) => {
        clearInterval(pump);
        let [, x, h, z, yaw, pitch, alt, rain = 0] = v.split(':').map(Number);
        const [, what, ...q] = v.split(':');
        if (what === 'car' || what === 'truck') {
          const [n, off, turn, up, sun] = q.map(Number);
          u.uEye.value.set(0, 8, 0);
          for (let i = 0; i < 60; i++) step(); // (a tile's lanes are laid out one frame at a time)
          const all = (what === 'truck' ? [cars.near.truck, cars.truckMesh] : [...Object.entries(cars.near).filter(([k]) => k !== 'truck').map(([, m]) => m), cars.carMesh])
            .flatMap((m) => Array.from({ length: m.count }, (_, i) => m.instanceMatrix.array.slice(i * 16, i * 16 + 16)));
          if (!all.length) throw new Error('nothing driving near the point');
          const M = all[n % all.length], f = Math.atan2(-M[8], M[10]) + (turn * Math.PI) / 180;
          [x, h, z, yaw, alt] = [M[12] + Math.sin(f) * off, up, M[14] - Math.cos(f) * off, (f * 180) / Math.PI + 180, sun];
          pitch = (-Math.atan2(up - 0.7, off) * 180) / Math.PI;
        }
        const a = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
        cam.position.set(x, 5 + h, z);
        cam.lookAt(x + Math.sin(a) * Math.cos(p), 5 + h + Math.sin(p), z - Math.cos(a) * Math.cos(p));
        cam.updateMatrixWorld();
        const s = skyState({ alt, az: 215 }, { alt: -30, az: 70 }, 0.35, { ...CLEAR, cloud: rain ? 0.85 : 0.1, rainMm: rain });
        const arr = { uSun: s.key, uSunColor: s.keyColor, uSunDisc: s.sunDir, uAmbient: s.ambient, uGlow: s.glow, uFogColor: s.horizon, uZenith: s.zenith, uHorizon: s.horizon, uMoonDir: s.moonDir };
        for (const [k, q] of Object.entries(arr)) u[k].value.set(...(q.toArray?.() ?? q));
        Object.assign(u.uNight, { value: s.night }); u.uRain.value = s.rain; u.uCloud.value = rain ? 0.85 : 0.1;
        u.uHaze.value.set(1, s.rayleigh, s.marine, s.mieGlow); u.uFogNear.value = s.fogNear; u.uFogFar.value = s.fogFar;
        u.uEye.value.copy(cam.position);
        u.uInvViewProj.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);
        for (let i = 0; i < 40; i++) { detail.last = performance.now() / 1000 - 0.1; cars.prev = performance.now(); step(); } // the fades, without driving on
        const day = s.night < 0.1 && alt > 2;
        u.uShadowOn.value = 0;
        if (day) {
          shadow.place(new T.Vector3(x + Math.sin(a) * 100, 5, z - Math.cos(a) * 100), u.uSun.value.clone(), 350);
          u.uShadowMap.value = none; shadow.render(r, layers, Math.random() * 1e6);
          u.uShadowMap.value = shadow.texture; u.uShadowMat.value.copy(shadow.matrix); u.uShadowOff.value = shadow.texel; u.uShadowOn.value = rain ? 0.3 : 1;
        }
        r.info.reset();
        r.render(scene, cam);
        window.__cars = { ...cars.counts, triangles: r.info.render.triangles, calls: r.info.render.calls, glError: r.getContext().getError() };
        return r.domElement.toDataURL().split(',')[1];
      };
    }, { lat, lon });
    // The nine tiles round the point, with their photos if those come in time.
    await page.waitForFunction((n) => window.__busy() >= n, 5, { timeout: Number(process.env.WAIT ?? 25000), polling: 500 }).catch(() => {});
    for (const v of views) {
      const png = await page.evaluate((q) => window.__shot(q), v), info = await page.evaluate(() => window.__cars);
      await writeFile(`${dir}/${v.split(':')[0]}.png`, Buffer.from(png, 'base64'));
      console.log(v, info);
      assert.equal(info.glError, 0);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
} finally { await server.close(); }
