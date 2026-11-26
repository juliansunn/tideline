// GLSL ES 3.0 for the terrain and water. Three.js adds the #version line
// (RawShaderMaterial + GLSL3), so these start at the precision block.
//
// World space: x east (m), y up (m, vertically exaggerated), z south (m).
// Grid row 0 is the north edge, so z = v * extentY.

const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uElev;
uniform ivec2 uSize;
uniform vec2 uExtent;
uniform float uExag;
float elevAt(ivec2 p) { return texelFetch(uElev, clamp(p, ivec2(0), uSize - 1), 0).r; }
float elevSmooth(vec2 uv) {
  vec2 f = uv * vec2(uSize - 1);
  ivec2 i = ivec2(floor(f));
  vec2 t = fract(f);
  return mix(mix(elevAt(i), elevAt(i + ivec2(1, 0)), t.x),
             mix(elevAt(i + ivec2(0, 1)), elevAt(i + ivec2(1, 1)), t.x), t.y);
}
`;

export const TERRAIN_VS = /* glsl */ `${COMMON}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
out vec2 vUV;
out vec3 vPos;
void main() {
  float e = elevAt(ivec2(round(aUV * vec2(uSize - 1))));
  vec3 pos = vec3(aUV.x * uExtent.x, e * uExag, aUV.y * uExtent.y);
  vUV = aUV;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const TERRAIN_FS = /* glsl */ `${COMMON}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uMask;
uniform sampler2D uImagery;
uniform bool uUseImagery;
uniform bool uShowIntertidal;
uniform bool uShowSwash;
uniform float uLevel;
uniform float uRunup;
uniform float uMhhw;
uniform float uTime;
uniform float uSwashReach;
uniform vec3 uFogColor;
uniform vec3 uEye;
out highp vec4 fragColor;

float tHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(tHash(i), tHash(i + vec2(1, 0)), u.x), mix(tHash(i + vec2(0, 1)), tHash(i + vec2(1, 1)), u.x), u.y);
}

vec3 ramp(float e) {
  if (e < 0.0) return mix(vec3(0.42, 0.40, 0.33), vec3(0.18, 0.22, 0.24), clamp(-e / 15.0, 0.0, 1.0));
  if (e < 2.5) return vec3(0.80, 0.73, 0.57);
  if (e < 8.0) return mix(vec3(0.62, 0.62, 0.46), vec3(0.42, 0.50, 0.34), (e - 2.5) / 5.5);
  return mix(vec3(0.42, 0.50, 0.34), vec3(0.50, 0.47, 0.40), clamp((e - 8.0) / 60.0, 0.0, 1.0));
}

void main() {
  float e = elevSmooth(vUV);
  ivec2 i = ivec2(round(vUV * vec2(uSize - 1)));
  vec2 cell = uExtent / vec2(uSize - 1);
  float dx = (elevAt(i + ivec2(1, 0)) - elevAt(i - ivec2(1, 0))) * uExag / (2.0 * cell.x);
  float dz = (elevAt(i + ivec2(0, 1)) - elevAt(i - ivec2(0, 1))) * uExag / (2.0 * cell.y);
  vec3 n = normalize(vec3(-dx, 1.0, -dz));
  vec3 light = normalize(vec3(-0.45, 0.75, -0.5)); // afternoon sun from the south-west
  float lambert = max(dot(n, light), 0.0);

  vec3 col;
  if (uUseImagery) {
    col = texture(uImagery, vUV).rgb * (0.78 + 0.32 * lambert);
  } else {
    col = ramp(e) * (0.45 + 0.65 * lambert);
  }

  vec2 m = texture(uMask, vUV).rg;
  // Ground the sea cannot reach but that sits below the water: a pond or low lot.
  if (m.r < 0.5 && e < uLevel) col = mix(col, vec3(0.36, 0.42, 0.52), 0.45);
  // Exposed intertidal zone: dry now, but under water at mean higher high water.
  if (uShowIntertidal && m.r < 0.5 && e < uMhhw && e >= uLevel) {
    float stripe = step(0.55, fract((vPos.x - vPos.z) / 14.0));
    col = mix(col, vec3(0.96, 0.62, 0.30), 0.30 + 0.18 * stripe);
  }
  // Wave swash: foam washing up and back toward the runup limit.
  if (uShowSwash && m.g > 0.05 && uRunup > 0.0) {
    float rel = (e - uLevel) / uRunup;
    float edge = smoothstep(uSwashReach + 0.04, uSwashReach - 0.06, rel);
    vec2 lp = vPos.xz * 0.12 + vec2(uTime * 0.15, -uTime * 0.1);
    float lace = smoothstep(0.35, 0.75, 0.6 * tNoise(lp) + 0.4 * tNoise(lp * 2.7 - uTime * 0.2));
    col = mix(col, vec3(0.94, 0.97, 0.98), edge * m.g * (0.45 + 0.45 * lace));
    col = mix(col, col * 0.82, (1.0 - edge) * m.g * 0.5); // wet sand left behind
  }
  // Caustics on the seabed in shallow water.
  if (m.r > 0.5 && e < uLevel) {
    float d = uLevel - e;
    vec2 q = vPos.xz * 0.11;
    float n1 = tNoise(q + vec2(uTime * 0.31, uTime * 0.17));
    float n2 = tNoise(q * 1.37 - vec2(uTime * 0.23, -uTime * 0.29));
    float caustic = pow(1.0 - abs(n1 - n2), 10.0);
    col += vec3(0.55, 0.85, 0.80) * caustic * exp(-d / 2.0) * 0.22 * smoothstep(0.0, 0.3, d);
  }
  float dist = length(vPos - uEye);
  float fog = smoothstep(9000.0, 30000.0, dist);
  fragColor = vec4(mix(col, uFogColor, fog), 1.0);
}`;

// --- water ---------------------------------------------------------------
// Each swell partition has a baked field (phase, Kr, travel direction) and is
// drawn as two Gerstner components with slightly different wavenumbers and
// directions, so waves arrive in sets. Shoaling and depth-limited breaking are
// evaluated live against the current tide; the breaking test uses real
// heights, and only the drawn amplitude is exaggerated.

const WAVES = /* glsl */ `
uniform float uLevel;
uniform sampler2D uWave0;
uniform sampler2D uWave1;
uniform sampler2D uWave2;
uniform ivec2 uWaveSize;
uniform vec4 uSwell[3];    // H0 at the region edge (m, real), period (s), omega, on (0/1)
uniform vec2 uSwellDir[3]; // offshore travel direction
uniform float uPhase[6];   // omega_j * t mod 2pi, per component
uniform float uWaveExag;
const float GAMMA = 0.78;
const float SPREAD_K = 0.07;  // +- wavenumber offset between a partition's two components
const float SPREAD_DIR = 0.08; // +- direction offset (rad)

vec4 waveTexel(sampler2D s, vec2 uv) {
  vec2 f = clamp(uv, 0.0, 1.0) * vec2(uWaveSize - 1);
  ivec2 i = ivec2(floor(f));
  vec2 t = fract(f);
  ivec2 m = uWaveSize - 1;
  vec4 a = texelFetch(s, min(i, m), 0);
  vec4 b = texelFetch(s, min(i + ivec2(1, 0), m), 0);
  vec4 c = texelFetch(s, min(i + ivec2(0, 1), m), 0);
  vec4 d = texelFetch(s, min(i + ivec2(1, 1), m), 0);
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}

float waveK(float w, float d) {
  float k0 = w * w / 9.81;
  float x = k0 * d;
  return x / pow(tanh(pow(x, 0.75)), 2.0 / 3.0) / d;
}

// Shoaling relative to deep water.
float shoal(float w, float k, float d) {
  float kd = min(k * d, 10.0);
  float n = 0.5 * (1.0 + 2.0 * kd / sinh(2.0 * kd));
  float cg = n * w / k;
  float cg0 = 9.81 / (2.0 * w);
  return sqrt(cg0 / cg);
}

struct Surf {
  vec3 disp;   // world displacement (vertical already exaggerated)
  vec3 tx;     // d(position)/dx
  vec3 tz;     // d(position)/dz
  float crest; // -1 trough .. 1 crest, energy weighted
  float foam;  // breaking whitewater 0..1
  float surf;  // how far into the surf zone 0..1
  float steep; // wind-sea steepness for whitecaps
};

void addSwell(inout Surf s, sampler2D tex, int i, vec2 uv, vec2 xz, float depth, float nActive) {
  vec4 sw = uSwell[i];
  if (sw.w < 0.5) return;
  vec4 f = waveTexel(tex, uv);
  float kr = f.y;
  if (kr <= 0.0) return;
  vec2 u = normalize(f.zw);
  float w = sw.z;
  float d = max(depth, 0.05);
  float k = waveK(w, d);
  float hReal = sw.x * shoal(w, k, d) * kr; // shoaled, refracted height
  vec2 off = uSwellDir[i];
  vec2 perp = vec2(-off.y, off.x);
  float side = dot(xz, perp) * k;
  float th1 = f.x * (1.0 - SPREAD_K) - side * SPREAD_DIR - uPhase[i * 2];
  float th2 = f.x * (1.0 + SPREAD_K) + side * SPREAD_DIR - uPhase[i * 2 + 1];
  // Two equal components: envelope gives the set; carrier gives the crest.
  float a = hReal * 0.35355; // H / (2 sqrt 2)
  float env = 2.0 * a * cos(0.5 * (th1 - th2));
  float carrier = 0.5 * (th1 + th2) + (env < 0.0 ? 3.14159265 : 0.0);
  float envAbs = abs(env);
  // Depth-limited: this wave's height 2*env can't exceed GAMMA * d.
  float ratio = 2.0 * envAbs / (GAMMA * d);
  float capped = min(envAbs, 0.5 * GAMMA * d);
  float br = smoothstep(0.6, 0.95, ratio);
  float wx = uWaveExag;
  float av = capped * wx * uExag;            // drawn vertical amplitude
  float q = 0.35 + 0.6 * br;
  float ah = q * min(capped * wx, 0.9 / (k * nActive)); // horizontal (not vertically exaggerated)
  float lean = 0.9 * br;
  float sc = sin(carrier), cc = cos(carrier);
  float sl = sin(carrier + lean), cl = cos(carrier + lean);
  vec2 kv = u * k;
  s.disp += vec3(-u.x * ah * sl, av * cc, -u.y * ah * sl);
  s.tx += vec3(-u.x * ah * cl * kv.x, -av * sc * kv.x, -u.y * ah * cl * kv.x);
  s.tz += vec3(-u.x * ah * cl * kv.y, -av * sc * kv.y, -u.y * ah * cl * kv.y);
  float e = hReal * hReal;
  s.crest += cc * e;
  // Whitewater: on the face just ahead of the crest and trailing behind it.
  float c = fract(carrier / 6.2831853);
  float face = 1.0 - smoothstep(0.0, 0.09, c);
  float trail = smoothstep(0.5, 0.98, c);
  s.foam = max(s.foam, br * max(face, trail * trail * 0.65));
  s.surf = max(s.surf, smoothstep(0.7, 1.2, hReal / (GAMMA * d)));
  s.steep = max(s.steep, hReal * k / 6.2831853 * cc);
}

Surf waves(vec2 uv, vec2 xz, float depth) {
  Surf s = Surf(vec3(0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), 0.0, 0.0, 0.0, 0.0);
  float nActive = max(1.0, (uSwell[0].w + uSwell[1].w + uSwell[2].w) * 2.0);
  addSwell(s, uWave0, 0, uv, xz, depth, nActive);
  addSwell(s, uWave1, 1, uv, xz, depth, nActive);
  addSwell(s, uWave2, 2, uv, xz, depth, nActive);
  float etot = uSwell[0].x * uSwell[0].x * uSwell[0].w + uSwell[1].x * uSwell[1].x * uSwell[1].w + uSwell[2].x * uSwell[2].x * uSwell[2].w;
  s.crest /= max(etot, 1e-4);
  return s;
}
`;

export const WATER_VS = /* glsl */ `${COMMON}${WAVES}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec3 base = vec3(aUV.x * uExtent.x, uLevel * uExag, aUV.y * uExtent.y);
  float depth = uLevel - elevSmooth(aUV);
  vec3 pos = base;
  if (depth > 0.0) pos += waves(aUV, base.xz, depth).disp;
  vUV = aUV;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const WATER_FS = /* glsl */ `${COMMON}${WAVES}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uMask;
uniform float uTime;
uniform vec3 uEye;
uniform vec3 uFogColor;
uniform vec3 uSun;
uniform float uChop;
out highp vec4 fragColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
vec3 sky(vec3 r) {
  float y = max(r.y, 0.0);
  vec3 horizon = vec3(0.46, 0.55, 0.62);
  vec3 zenith = vec3(0.11, 0.20, 0.32);
  vec3 c = mix(horizon, zenith, pow(y, 0.55));
  float sunGlow = pow(max(dot(r, uSun), 0.0), 8.0);
  return c + vec3(1.0, 0.78, 0.55) * sunGlow * 0.35;
}

void main() {
  float wet = texture(uMask, vUV).r;
  if (wet < 0.5) discard;
  vec2 xz = vec2(vUV.x * uExtent.x, vUV.y * uExtent.y);
  float depth = max(uLevel - elevSmooth(vUV), 0.0);
  Surf s = waves(vUV, xz, depth);
  vec3 n = normalize(cross(s.tz, s.tx));

  // Small chop: two drifting noise gradients, stronger with wind sea.
  vec2 p1 = xz * 0.11 + vec2(uTime * 0.21, uTime * 0.13);
  vec2 p2 = xz * 0.29 - vec2(uTime * 0.17, -uTime * 0.27);
  float e = 0.35;
  vec2 g1 = vec2(vnoise(p1 + vec2(e, 0)) - vnoise(p1 - vec2(e, 0)), vnoise(p1 + vec2(0, e)) - vnoise(p1 - vec2(0, e)));
  vec2 g2 = vec2(vnoise(p2 + vec2(e, 0)) - vnoise(p2 - vec2(e, 0)), vnoise(p2 + vec2(0, e)) - vnoise(p2 - vec2(0, e)));
  vec3 view = uEye - vPos;
  float dist = length(view);
  vec3 V = view / dist;
  float detailFade = 1.0 - smoothstep(600.0, 4500.0, dist);
  n = normalize(n + vec3(g1.x + 0.5 * g2.x, 0.0, g1.y + 0.5 * g2.y) * (0.10 + uChop) * detailFade);

  // Water body: absorption by depth, scattering through thin crests.
  vec3 deep = vec3(0.015, 0.075, 0.13);
  vec3 shallow = vec3(0.07, 0.38, 0.40);
  vec3 body = mix(shallow, deep, smoothstep(0.5, 14.0, depth));
  float ndl = max(dot(n, uSun), 0.0);
  body *= 0.55 + 0.45 * ndl;
  float crest = clamp(s.crest * 0.5 + 0.5, 0.0, 1.0);
  body *= 0.7 + 0.6 * crest; // stylised: lit crests, dark troughs, so swell lines read from afar
  float through = pow(max(dot(-V, uSun) * 0.5 + 0.5, 0.0), 2.0);
  body += vec3(0.05, 0.42, 0.36) * pow(crest, 3.0) * (0.25 + 0.75 * through) * (0.35 + s.surf);

  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  vec3 R = reflect(-V, n);
  vec3 col = mix(body, sky(R), fres * 0.85);
  float rs = max(dot(R, uSun), 0.0);
  col += vec3(1.0, 0.86, 0.66) * (pow(rs, 700.0) * 6.0 + pow(rs, 90.0) * 0.25);

  // Foam: breaking whitewater broken up by drifting noise, surf-zone scum, shore lace.
  float nz = fbm(xz * 0.045 + vec2(uTime * 0.05, -uTime * 0.03));
  float fine = fbm(xz * 0.17 - vec2(uTime * 0.11, uTime * 0.07));
  // fbm clusters around 0.47; stretch it so thresholds bite.
  float nzN = smoothstep(0.3, 0.64, nz);
  float fineN = smoothstep(0.3, 0.64, fine);
  float whitewater = smoothstep(0.2, 0.55, s.foam * (0.5 + 0.7 * nzN) * (0.6 + 0.6 * fineN));
  float scum = s.surf * smoothstep(0.3, 0.7, 0.6 * fineN + 0.5 * nzN) * 0.85;
  float whitecap = smoothstep(0.075, 0.11, s.steep) * smoothstep(0.7, 0.95, fineN) * 0.8;
  col = mix(col, vec3(0.32, 0.58, 0.58), s.surf * 0.35); // aerated surf-zone water
  float shore = 1.0 - smoothstep(0.0, 0.15 + 0.6 * s.surf, depth);
  float lace = shore * smoothstep(0.35, 0.6, fine + 0.25 * sin(uTime * 1.3 + xz.x * 0.05));
  float foam = clamp(max(max(whitewater, scum), max(whitecap, lace)), 0.0, 1.0);
  vec3 foamCol = vec3(0.92, 0.95, 0.96) * (0.72 + 0.28 * ndl) + vec3(0.04, 0.06, 0.07) * crest;
  col = mix(col, foamCol, foam);

  float alpha = mix(0.42, 0.95, smoothstep(0.0, 4.0, depth));
  alpha = max(alpha, max(foam, fres * 0.9));
  float fog = smoothstep(9000.0, 30000.0, dist);
  fragColor = vec4(mix(col, uFogColor, fog), alpha);
}`;
