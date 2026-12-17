// Opt-in forecast volume. A bounded front-to-back march through one weather
// layer, with a second, coarser density probe toward the sun for self-shadow.
// The regular deck stays available without allocating the 3D texture.
import * as THREE from 'three';
import { COMMON } from './shaders';

/** Repeatable, tileable value noise. Hardware does the eight-corner interpolation. */
export function cloudNoise() {
  const size = 64;
  const data = new Uint8Array(size ** 3);
  let seed = 137;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RedFormat;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export const VOLUME_FS = /* glsl */ `${COMMON}
in vec2 vNdc;
uniform mat4 uInvViewProj, projectionMatrix, viewMatrix;
uniform vec4 uBox, uOrigin;
uniform vec2 uScale;
uniform sampler2D uField;
uniform highp sampler3D uCloudNoise;
uniform float uN, uOpacity, uAltY;
out highp vec4 fragColor;

float cell(vec3 p) {
  return textureLod(uCloudNoise, p / 64.0, 0.0).r;
}
// Broken cumulus have a broad, fairly level base and narrow towards the
// anvil. Measure height above the curved base as a fraction of layer depth.
float cloudShape(vec3 p, float h, float cover) {
  // Rotate the octaves so their interpolation grids do not line up.
  const mat3 turn = mat3(0.0,0.8,0.6, -0.8,0.36,-0.48, -0.6,-0.48,0.64);
  vec3 q = turn * p;
  float n = 0.54 * cell(p) + 0.28 * cell(q * 2.17 + 13.1)
          + 0.18 * cell(turn * q * 4.39 + 4.7);
  float profile = 0.22 * h * h + 0.28 * max(0.0, 1.0 - 8.0 * h);
  return n + 0.62 * (cover - 0.5) - 0.47 - profile;
}

void main() {
  // A point on the view ray, also valid for the oblique reflection camera.
  vec4 point = uInvViewProj * vec4(vNdc, 0.0, 1.0);
  vec3 ray = normalize(point.xyz - uEye * point.w);
  float scale = uAltY / 1400.0;
  float depth = 1300.0 * scale;
  const float range = 42000.0;
  // Bound the curvature correction by its value at maximum range.
  float rise = abs(ray.y) < 1e-5 ? 1e-5 : ray.y;
  vec2 t = (uAltY + vec2(-140.0, depth) - uEye.y) / rise;
  float start = max(0.0, min(t.x, t.y));
  float stop = min(range, max(t.x, t.y));
  if (start >= stop) discard;

  vec2 uv0 = (uOrigin.xy + (uEye.xz - uOrigin.zw) * vec2(1.0,-1.0) / uScale - uBox.xy) / (uBox.zw - uBox.xy);
  vec2 duv = ray.xz * vec2(1.0,-1.0) / (uScale * (uBox.zw - uBox.xy));
  vec2 offset = uOceanOffset - uWind * (2.0 * uTime);
  float mu = max(dot(ray, uSunDisc), 0.0);
  float forward = pow(mu, 12.0) * smoothstep(-0.04, 0.08, uSunDisc.y);
  float sunUp = max(uSun.y, 0.0);
  float transmission = 1.0;
  vec3 light = vec3(0.0);
  float hit = stop;
  float weightedDistance = 0.0;
  // Quadratic spacing concentrates samples near the aircraft when inside.
  int count = uReflPass > 0.5 ? 10 : 24;
  // Screen-space noise breaks up horizon bands without a moving
  // seed (a stationary view must not sparkle). Use less at steep angles.
  float jitter = hash(gl_FragCoord.xy);
  float phase = mix(0.5, jitter, 0.68 * smoothstep(1200.0, 8500.0, (stop - start) / scale));
  float prev = start;
  for (int i = 0; i < 24; i++) {
    if (i >= count || transmission < 0.015) break;
    float k = float(i + 1) / float(count);
    float nextT = mix(start, stop, k * (0.17 + 0.83 * k));
    float d = mix(prev, nextT, phase);
    float stepM = nextT - prev;
    prev = nextT;
    vec3 pos = uEye + ray * d;
    float h = (pos.y - uAltY + d*d * (1.0 - ray.y*ray.y) / 12742000.0) / depth;
    if (h <= 0.0 || h >= 1.0) continue;
    vec2 uv = uv0 + d * duv;
    vec2 e = min(uv, 1.0 - uv);
    float edge = smoothstep(0.0, 0.12, min(e.x, e.y)) * (1.0 - smoothstep(27000.0, range, d));
    if (edge <= 0.0) continue;
    vec4 f = textureLod(uField, (0.5 + uv * (uN - 1.0)) / uN, 0.0);
    float cover = max(f.r, f.g * 0.85);
    if (cover < 0.03) continue;
    vec3 p = vec3((pos.xz + offset) / 1550.0, 0.83 * h + 7.2);
    float shape = cloudShape(p, h, cover);
    if (shape < -0.14) continue;
    shape += (0.11 * (cell(p * 10.3) - 0.5) + 0.065 * (cell(p * 23.5) - 0.5))
           * (1.0 - smoothstep(100.0, 400.0, stepM / scale));
    // At the horizon a step can be over a kilometre. Soften unresolved
    // transitions and limit the optical weight of any one distant sample.
    float coarse = smoothstep(140.0, 950.0, stepM / scale);
    float density = smoothstep(-0.045 - coarse * 0.06, 0.18 + coarse * 0.1, shape) * smoothstep(0.0, 0.06, h)
                  * (1.0 - smoothstep(0.78, 1.0, h)) * edge;
    if (density < 0.001) continue;
    float rain = smoothstep(0.3, 6.0, f.a * 25.5);
    float sh = h + 0.32 * sunUp;
    float shade = cloudShape(p + vec3(0.27 * uSun.xz, 0.266 * sunUp), sh, cover);
    float shadow = smoothstep(-0.07, 0.17, shade) * (1.0 - smoothstep(0.75, 1.0, sh));
    float direct = (1.0 - 0.87 * shadow) * (1.0 - 0.44 * density);
    vec3 scatter = uAmbient * (0.63 + 0.46 * h) * (1.0 - 0.46 * rain)
                 + uSunColor * (0.075 + direct * (0.56 + 0.74 * forward));
    float opticalStep = min(stepM / scale, 380.0);
    float absorbed = transmission * (1.0 - exp(-density * opticalStep * 0.006));
    light += scatter * absorbed;
    weightedDistance += d * absorbed;
    transmission -= absorbed;
    if (absorbed > 0.001) hit = min(hit, d);
  }
  float alpha = 1.0 - transmission;
  if (alpha < 0.005) discard;
  // One representative depth for the integrated layer. Opaque foreground
  // occludes clouds without writing cloud depth over subsequent transparencies.
  vec3 front = uEye + ray * hit;
  vec4 clip = projectionMatrix * viewMatrix * vec4(front, 1.0);
  gl_FragDepth = clamp(0.5 + 0.5 * clip.z / clip.w, 0.0, 1.0);
  // Fade distant detail into the horizon continuously, independently of
  // the first sample used for the depth test.
  vec3 centre = uEye + ray * (weightedDistance / alpha);
  float fog = mix(hazeAt(centre), 1.0, smoothstep(16000.0, range, weightedDistance / alpha));
  fragColor = vec4(mix(light / alpha, hazeColor(centre), fog), alpha * uOpacity);
}`;
