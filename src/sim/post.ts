// The frame is drawn in HDR (a half-float target) and finished here: the
// brightest light (the sun's disc, its glitter on the water) blooms, and
// everything is rolled off into the screen's range instead of clipping to
// flat white. Below the knee colours pass through unchanged, so the scene
// keeps the look it was tuned for. Without float render targets the frame
// goes straight to the screen as before.

import * as THREE from 'three';

const VS = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUV;
void main() {
  vUV = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// Dual-filter (Kawase) down / up samples: cheap, wide and stable.
const DOWN_FS = /* glsl */ `
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexel;     // the source's texel
uniform float uThreshold; // first pass only: keep the light above this
in vec2 vUV;
out highp vec4 fragColor;
vec3 tap(vec2 uv) {
  vec3 c = texture(uSrc, uv).rgb;
  if (uThreshold > 0.0) { float m = max(c.r, max(c.g, c.b)); c *= max(m - uThreshold, 0.0) / max(m, 1e-4); }
  return min(c, vec3(64.0)); // a stray huge sample would flash the whole bloom
}
void main() {
  vec2 h = uTexel;
  vec3 s = tap(vUV) * 4.0 + tap(vUV - h) + tap(vUV + h) + tap(vUV + vec2(h.x, -h.y)) + tap(vUV - vec2(h.x, -h.y));
  fragColor = vec4(s / 8.0, 1.0);
}`;

const UP_FS = /* glsl */ `
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexel;
in vec2 vUV;
out highp vec4 fragColor;
void main() {
  vec2 h = uTexel;
  vec3 s = texture(uSrc, vUV + vec2(-h.x * 2.0, 0.0)).rgb + texture(uSrc, vUV + vec2(h.x * 2.0, 0.0)).rgb
    + texture(uSrc, vUV + vec2(0.0, -h.y * 2.0)).rgb + texture(uSrc, vUV + vec2(0.0, h.y * 2.0)).rgb
    + (texture(uSrc, vUV + vec2(-h.x, h.y)).rgb + texture(uSrc, vUV + vec2(h.x, h.y)).rgb
      + texture(uSrc, vUV + vec2(-h.x, -h.y)).rgb + texture(uSrc, vUV + vec2(h.x, -h.y)).rgb) * 2.0;
  fragColor = vec4(s / 12.0, 1.0);
}`;

const FINAL_FS = /* glsl */ `
precision highp float;
uniform sampler2D uHdr;
uniform sampler2D uBloom;
uniform float uBloomK;
in vec2 vUV;
out highp vec4 fragColor;
const float KNEE = 0.8;
vec3 shoulder(vec3 x) { return mix(x, KNEE + (1.0 - KNEE) * (1.0 - exp(-(x - KNEE) / (1.0 - KNEE))), step(KNEE, x)); }
float shoulder1(float x) { return x < KNEE ? x : KNEE + (1.0 - KNEE) * (1.0 - exp(-(x - KNEE) / (1.0 - KNEE))); }
void main() {
  vec3 c = texture(uHdr, vUV).rgb + texture(uBloom, vUV).rgb * uBloomK;
  // A stray NaN or overflow would print as a black pixel.
  c = clamp(any(isnan(c)) ? vec3(0.0) : c, 0.0, 1e4);
  // Just over the knee, keep the hue (a low orange sun's light stays
  // orange); far over it, wash out toward white per channel, as film and
  // eyes do (the sun's disc, the brightest glitter).
  float m = max(c.r, max(c.g, c.b));
  vec3 hue = m > 0.0 ? c * (shoulder1(m) / m) : c;
  c = mix(hue, shoulder(c), mix(0.3, 1.0, smoothstep(1.0, 6.0, m)));
  // Dither: the sky's long gradients otherwise band in 8 bits.
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  fragColor = vec4(c + (n - 0.5) / 255.0, 1.0);
}`;

const LEVELS = 5;

export class Post {
  static readonly BLOOM = 0.12;
  /** Bloom strength; 0 turns the bloom passes off. */
  bloom = Post.BLOOM;
  private hdr: THREE.WebGLRenderTarget;
  private chain: THREE.WebGLRenderTarget[] = [];
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private quad: THREE.Mesh;
  private down: THREE.RawShaderMaterial;
  private up: THREE.RawShaderMaterial;
  private final: THREE.RawShaderMaterial;
  private size = new THREE.Vector2();

  constructor(private r: THREE.WebGLRenderer, samples: number) {
    const opts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false };
    this.hdr = new THREE.WebGLRenderTarget(1, 1, { ...opts, depthBuffer: true, samples });
    // Nothing reads the frame's depth after it is drawn: resolve only the colour (#54).
    this.hdr.resolveDepthBuffer = false;
    for (let i = 0; i < LEVELS; i++) this.chain.push(new THREE.WebGLRenderTarget(1, 1, opts));
    const mat = (fs: string, extra: Partial<THREE.ShaderMaterialParameters> = {}) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, depthTest: false, depthWrite: false, ...extra,
      uniforms: { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0 }, uHdr: { value: null }, uBloom: { value: null }, uBloomK: { value: 0 } },
    });
    this.down = mat(DOWN_FS);
    this.up = mat(UP_FS, { blending: THREE.AdditiveBlending, transparent: true });
    this.final = mat(FINAL_FS);
    this.quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)), this.final);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  warm() {
    for (const material of [this.down, this.up, this.final]) {
      const mesh = new THREE.Mesh(this.quad.geometry, material);
      void this.r.compileAsync(mesh, this.cam, this.scene).catch(() => undefined);
    }
  }

  /** Multisampling of the HDR target (antialiasing); 0 = none. */
  get samples() { return this.hdr.samples; }
  set samples(n: number) {
    if (n === this.hdr.samples) return;
    this.hdr.samples = n;
    this.hdr.dispose(); // reallocated at the new sample count on next use
  }

  /** Point rendering at the HDR target, sized to the canvas. */
  begin() {
    const s = this.r.getDrawingBufferSize(this.size);
    const w = Math.max(1, s.x), h = Math.max(1, s.y);
    if (this.hdr.width !== w || this.hdr.height !== h) {
      this.hdr.setSize(w, h);
      let cw = w, ch = h;
      for (const t of this.chain) { cw = Math.max(1, cw >> 1); ch = Math.max(1, ch >> 1); t.setSize(cw, ch); }
    }
    this.r.setRenderTarget(this.hdr);
  }

  private pass(m: THREE.RawShaderMaterial, to: THREE.WebGLRenderTarget | null, clear: boolean) {
    this.quad.material = m;
    this.r.setRenderTarget(to);
    const ac = this.r.autoClear;
    this.r.autoClear = clear;
    this.r.render(this.scene, this.cam);
    this.r.autoClear = ac;
  }

  /** Bloom, tone map and draw to the screen. */
  end() {
    const u = (m: THREE.RawShaderMaterial) => m.uniforms;
    if (this.bloom > 0) {
      let src: THREE.WebGLRenderTarget = this.hdr;
      this.chain.forEach((t, i) => {
        u(this.down).uSrc.value = src.texture;
        (u(this.down).uTexel.value as THREE.Vector2).set(1 / src.width, 1 / src.height);
        u(this.down).uThreshold.value = i === 0 ? 1.0 : 0;
        this.pass(this.down, t, true);
        src = t;
      });
      for (let i = LEVELS - 1; i > 0; i--) {
        const from = this.chain[i];
        u(this.up).uSrc.value = from.texture;
        (u(this.up).uTexel.value as THREE.Vector2).set(0.5 / from.width, 0.5 / from.height);
        this.pass(this.up, this.chain[i - 1], false); // added onto the level above
      }
    }
    u(this.final).uHdr.value = this.hdr.texture;
    u(this.final).uBloom.value = this.chain[0].texture;
    u(this.final).uBloomK.value = this.bloom;
    this.pass(this.final, null, false);
  }

  dispose() {
    this.hdr.dispose();
    for (const t of this.chain) t.dispose();
    this.quad.geometry.dispose();
    this.down.dispose();
    this.up.dispose();
    this.final.dispose();
  }
}
