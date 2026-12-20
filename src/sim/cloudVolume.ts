// Opt-in forecast volume. A bounded front-to-back march through one weather
// layer, with a second, coarser density probe toward the sun for self-shadow.
// The regular deck stays available without allocating the 3D texture.
import * as THREE from 'three';
import { TOWER_PROFILE } from './stormTowers';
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
${TOWER_PROFILE}
// A soft radial mask keeps the column narrower than a forecast grid cell.
float towerMask(vec2 xz, float altitude, out float height) {
  float mask = 0.0;
  height = 0.0;
  for (int i = 0; i < uTowerCount; i++) {
    vec3 c = uTowers[i];
    float h = (altitude - 850.0) / (towerTop(c.z) - 850.0);
    if (h <= 0.0 || h >= 1.0) continue;
    float r = length(xz - c.xy - shear(h)) / radiusAt(h, c.z);
    float w = (1.0 - smoothstep(0.45, 1.35, r)) * smoothstep(0.0, 0.35, c.z);
    if (w > mask) { mask = w; height = h; }
  }
  return mask;
}
in vec3 vRay;
in vec2 vClipZW;
uniform mat4 projectionMatrix;
uniform vec4 uBox, uOrigin;
uniform vec2 uScale;
uniform sampler2D uField, uOpaqueDepth;
uniform bool uClipClouds;
uniform highp sampler3D uCloudNoise;
uniform float uN, uOpacity, uAltY;
out highp vec4 fragColor;

float cell(vec3 p) {
  return textureLod(uCloudNoise, p / 64.0, 0.0).r;
}
// Broken cumulus have a broad, fairly level base and narrow towards the
// anvil. Measure height above the curved base as a fraction of layer depth.
float cloudShape(vec3 p, float h, float cover, float coarse, float baseStrength) {
  // Rotate the octaves so their interpolation grids do not line up.
  const mat3 turn = mat3(0.0,0.8,0.6, -0.8,0.36,-0.48, -0.6,-0.48,0.64);
  vec3 q = turn * p;
  // A long step spans several of the smaller cells. Fade their
  // deviations from the mean for both the density and the sun probe.
  float n = 0.54 * cell(p) + 0.46 * 0.5;
  n += (0.28 - 0.14 * coarse) * (cell(q * 2.17 + 13.1) - 0.5);
  if (coarse < 1.0) n += 0.18 * (1.0 - coarse) * (cell(turn * q * 4.39 + 4.7) - 0.5);
  float profile = 0.22 * h * h + baseStrength * 0.28 * max(0.0, 1.0 - 8.0 * h);
  return n + 0.62 * (cover - 0.5) - 0.47 - profile;
}

void main() {
  float invLength = inversesqrt(dot(vRay, vRay));
  vec3 ray = vRay * invLength;
  // At distance d along the ray, clip.zw = zw * d + (bias, 0).
  // This includes the tilted near plane in the reflection projection.
  vec2 zw = vClipZW * invLength;
  float bias = projectionMatrix[3][2];
  float scale = uAltY / 1400.0;
  float depth = 1300.0 * scale;
  const float range = 42000.0;
  // Bound the curvature correction by its value at maximum range.
  float rise = abs(ray.y) < 1e-5 ? 1e-5 : ray.y;
  vec2 bounds = uAltY + vec2(-140.0, depth);
  if (uTowerCount > 0) bounds = vec2(850.0 * scale - 140.0, 12000.0 * scale);
  vec2 t = (bounds - uEye.y) / rise;
  float start = max(0.0, min(t.x, t.y));
  float entry = start;
  float stop = min(range, max(t.x, t.y));
  if (uReflPass > 0.5) {
    // The mirrored eye is underwater. Only integrate past the lake surface.
    if (zw.x + zw.y <= 0.0) discard;
    entry = max(start, -bias / (zw.x + zw.y));
  }
  if (entry >= stop) discard;

  // Keep the unclipped step sequence so terrain cannot shift the noise
  // in front of it. Shorten only the interval straddling the surface.
  float limit = stop;
  if (uClipClouds) {
    float z = texelFetch(uOpaqueDepth, ivec2(gl_FragCoord.xy), 0).r;
    if (z < 1.0) {
      // Subtract before normalizing to preserve precision for distant terrain.
      float denom = (2.0 * z - 1.0) * vClipZW.y - vClipZW.x;
      limit = min(stop, bias / (denom * invLength));
      if (limit <= entry) discard;
    }
  }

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
  // For steep rays, concentrate samples within the deck. Near the
  // horizon even a small tilt moves the entry and exit by kilometres.
  // Anchor those steps to the eye to avoid sweeping stripes across clouds.
  int count = uReflPass > 0.5 ? 10 : 24;
  // Keep a small, evenly distributed offset to hide steps. Moving a
  // whole ray by most of a cell made distant clouds sparkle during pans.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float phase = 0.5 + (jitter - 0.5) * 0.045 * smoothstep(1200.0, 8500.0, (stop - start) / scale);
  float grazing = 1.0 - smoothstep(0.28, 0.95, abs(ray.y));
  // Well outside the deck (including most water reflections), start
  // at entry so a thin distant layer still gets enough samples.
  float outside = max(uAltY - uEye.y, uEye.y - uAltY - depth);
  float anchor = start * smoothstep(450.0, 1250.0, outside / scale);
  float prev = mix(start, anchor, grazing);
  for (int i = 0; i < 24; i++) {
    if (prev >= limit || i >= count || transmission < 0.015) break;
    float k = float(i + 1) / float(count);
    float local = mix(start, stop, k * (0.17 + 0.83 * k));
    float fixedT = anchor + k * (1650.0 + k * (7200.0 + k * k * (range - 8850.0)));
    // A distant tower needs samples along its full height. The ordinary
    // quartic horizon spacing can skip its entire stem between steps.
    if (uTowerCount > 0) fixedT = anchor + k * (range - anchor) * (0.52 + 0.48 * k);
    float nextT = mix(local, fixedT, grazing);
    float begin = max(prev, entry);
    float end = min(nextT, limit);
    float stepLength = (nextT - prev) / scale;
    prev = nextT;
    if (end <= begin) continue;
    float d = mix(begin, end, phase);
    vec3 pos = uEye + ray * d;
    float h = (pos.y - uAltY + d*d * (1.0 - ray.y*ray.y) / 12742000.0) / depth;
    float towerH = 0.0;
    float tower = 0.0;
    if (uTowerCount > 0) tower = towerMask(pos.xz, 1400.0 + 1300.0 * h, towerH);
    if ((h <= 0.0 || h >= 1.0) && tower <= 0.0) continue;
    vec2 uv = uv0 + d * duv;
    vec2 e = min(uv, 1.0 - uv);
    float edge = smoothstep(0.0, 0.12, min(e.x, e.y)) * (1.0 - smoothstep(27000.0, range, d));
    if (edge <= 0.0 && tower <= 0.0) continue;
    vec4 f = textureLod(uField, (0.5 + uv * (uN - 1.0)) / uN, 0.0);
    float cover = max(f.r, f.g * 0.85);
    if (tower > 0.0) {
      // Preserve the flat deck through the outer edge of the stem.
      if (h <= 0.0 || h >= 1.0) cover = 0.0;
      cover = max(cover, tower);
    }
    if (cover < 0.03) continue;
    vec3 p = vec3((pos.xz + offset) / 1550.0, 0.83 * h + 7.2);
    float coarse = smoothstep(140.0, 950.0, stepLength);
    // A long interval can cross the entire base taper in one sample.
    // Filter the sharp underside over the vertical footprint of the step.
    float baseWidth = clamp(abs(ray.y) * stepLength / 1300.0, 0.06, 0.38);
    float shape = cloudShape(p, h, cover, coarse, 1.0 - smoothstep(0.06, 0.20, baseWidth));
    if (tower > 0.0) {
      float core = 1.55 * cloudShape(p, towerH, tower, coarse, 0.0)
                 + tower * (0.12 - 0.08 * towerH + 0.19 * towerH * towerH);
      if (h <= 0.0 || h >= 1.0 || core > shape) {
        shape = core;
        h = towerH;
        baseWidth *= 0.15;
      }
    }
    if (shape < -0.14) continue;
    if (stepLength < 400.0) {
      shape += (0.11 * (cell(p * 10.3) - 0.5) + 0.065 * (cell(p * 23.5) - 0.5))
             * (1.0 - smoothstep(100.0, 400.0, stepLength));
    }
    // At the horizon a step can be over a kilometre. Soften unresolved
    // transitions and limit the optical weight of any one distant sample.
    float density = smoothstep(-0.045 - coarse * 0.06, 0.18 + coarse * 0.1, shape) * smoothstep(0.0, baseWidth, h)
                  * (1.0 - smoothstep(mix(0.78, 0.96, tower), 1.0, h)) * max(edge, tower * (1.0 - smoothstep(27000.0, range, d)));
    if (density < 0.001) continue;
    float rain = smoothstep(0.3, 6.0, f.a * 25.5);
    float sh = h + 0.32 * sunUp;
    float shade = cloudShape(p + vec3(0.27 * uSun.xz, 0.266 * sunUp), sh, cover, coarse, 1.0);
    float shadow = smoothstep(-0.07, 0.17, shade) * (1.0 - smoothstep(0.75, 1.0, sh));
    float direct = (1.0 - 0.87 * shadow) * (1.0 - 0.44 * density);
    vec3 scatter = uAmbient * (0.63 + 0.46 * h) * (1.0 - 0.46 * rain)
                 + uSunColor * (0.075 + direct * (0.56 + 0.74 * forward));
    scatter *= 1.0 - 0.46 * tower * (1.0 - h) - 0.25 * tower * (1.0 - density);
    scatter += lightningAt(pos.xz);
    // A partially visible interval gets its fraction of the optical cap.
    float opticalStep = (end - begin) / scale * min(1.0, 380.0 / stepLength);
    float absorbed = transmission * (1.0 - exp(-density * opticalStep * 0.006));
    light += scatter * absorbed;
    weightedDistance += d * absorbed;
    transmission -= absorbed;
    if (absorbed > 0.001) hit = min(hit, d);
  }
  float alpha = 1.0 - transmission;
  if (alpha < 0.005) discard;
  // First-hit depth also handles the direct canvas fallback.
  gl_FragDepth = clamp(0.5 + 0.5 * (zw.x + bias / hit) / zw.y, 0.0, 1.0);
  // Fade distant detail into the horizon continuously, independently of
  // the first sample used for the depth test.
  vec3 centre = uEye + ray * (weightedDistance / alpha);
  float fog = mix(hazeAt(centre), 1.0, smoothstep(16000.0, range, weightedDistance / alpha));
  fragColor = vec4(mix(light / alpha, hazeColor(centre), fog), alpha * uOpacity);
}`;
