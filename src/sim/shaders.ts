// GLSL ES 3.0 for the sky, terrain, water and the cut-away walls. Three.js
// adds the #version line (RawShaderMaterial + GLSL3).

import { WAKE_GLSL } from './boats/wakes';
import { HEIGHT_EASE_GLSL } from './heightEase';
import { GDRAW_GLSL, RING_MAP_GLSL } from './groundMap';
import { CLIP_GLSL } from './clipmap';
import { NEAR_GROUND_GLSL } from './nearGround';
import { CLOSEUP_GLSL } from './closeup';
import { NOISE_N } from './noiseLattice';
//
// World space: x east (m), y up (m, vertically exaggerated), z south (m).
// Grid row 0 is the north edge, so z = v * extentY.

/** Last part of the simulation window where exposed bathymetry meets
 * the lower-resolution horizon rings. */
export const BED_EDGE_M = 600;
export const BED_GLSL = /* glsl */ `
uniform float uRise;
// Exposed sediment. Use only the measured gradient and depth, including
// on the coarse outer rings where texture detail would imply a survey.
vec3 seaBed(float depth, vec3 n, float aboveWater) {
  vec3 sand = vec3(0.70, 0.60, 0.43);
  vec3 mud = mix(vec3(0.41, 0.36, 0.28), vec3(0.25, 0.27, 0.27), smoothstep(60.0, 900.0, depth));
  vec3 sediment = mix(sand, mud, smoothstep(1.0, 35.0, depth));
  float rock = smoothstep(0.005, 0.14, 1.0 - n.y);
  vec3 bed = mix(sediment, vec3(0.32, 0.31, 0.30), rock);
  return bed * mix(vec3(0.58, 0.65, 0.68), vec3(1.0), smoothstep(0.0, 3.0, aboveWater));
}
`;

export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uElev;
uniform ivec2 uSize;
uniform vec2 uExtent;
uniform float uExag;
uniform vec3 uEye;
uniform vec3 uLightning; // world x,z and linear intensity
vec3 lightningAt(vec2 xz) {
  if (uLightning.z <= 0.0) return vec3(0.0);
  vec2 delta = (xz - uLightning.xy) / 4200.0;
  return vec3(0.68, 0.78, 1.0) * (uLightning.z * exp2(-dot(delta, delta)));
}
uniform vec3 uSun;       // key light direction (sun by day, moon by night)
uniform vec3 uSunColor;  // key light colour and strength
uniform vec3 uSunDisc;   // true sun direction, for the disc
uniform vec3 uMoonDir;
uniform float uMoonLit;
uniform vec3 uMoonNorth;  // celestial north, to orient the moon's face
uniform float uMoonSize;  // angular radius, radians (stylised ~3.5x true size)
uniform sampler2D uMoonTex; // near side, equirectangular lon/lat -90..90 (NASA LROC WAC)
uniform float uMoonTexOn;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uAmbient;
uniform float uNight;
uniform float uCloud;
uniform float uCloudHi;  // high cloud cover (forecast grid), for the dome while the cloud deck draws the low and mid
uniform float uDeckOn;
uniform float uRain;
uniform vec2 uWind;      // m/s, toward
uniform vec3 uWaterTravel; // integrated surface drift (m): world xz, distance downwind
uniform vec2 uOceanOffset;
uniform vec4 uHaze; // strength, Rayleigh share, coastal mist, Mie glow
uniform float uFogNear;
uniform float uFogFar;
uniform float uTime;
uniform vec3 uFogColor;
uniform vec3 uGlow;      // twilight glow low in the sky toward the sun (sky.ts)
uniform float uPixelAngle; // radians per screen pixel, vertically
uniform float uRelief;   // 0 gentle land .. 1 rugged mountains around the view (engine autoRelief)
uniform float uEdgeFade; // explore mode: haze over the last metres of the loaded world
uniform float uTileFade[9]; // explore mode: per window tile (row-major from the north-west), dissolves in once loaded
// Sun shadows from buildings, bridges and trees (shadows.ts): 1 lit .. 0 shadowed.
uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMat;    // world → (uv, depth)
uniform float uShadowOn;    // strength: 0 off (night, cloud, high up, low quality)
uniform float uShadowTexel; // one texel in uv
uniform float uShadowOff;   // one texel in metres
uniform highp sampler2DShadow uShadowFar;
uniform mat4 uShadowFarMat;
uniform float uShadowFarOff; // zero when the far cascade is disabled
float shadowEdge(vec3 p) {
  vec3 e = min(p, 1.0 - p);
  return smoothstep(0.0, 0.08, min(min(e.x, e.y), e.z));
}
float nearVisibility(vec3 p, float grazing) {
  float z = p.z - 0.00004;
  // Low uses only hardware filtering. Widen the five-tap kernel at grazing
  // angles where shadows stretch away from the caster.
  float v = texture(uShadowMap, vec3(p.xy, z));
  if (uShadowTexel >= 1.0 / 512.0) return v;
  float t = uShadowTexel * (1.0 + 0.35 * grazing);
  return v * 0.28
    + (texture(uShadowMap, vec3(p.xy + vec2(t, t), z)) + texture(uShadowMap, vec3(p.xy + vec2(-t, t), z))
     + texture(uShadowMap, vec3(p.xy + vec2(t, -t), z)) + texture(uShadowMap, vec3(p.xy - vec2(t, t), z))) * 0.18;
}
float sunShadow(vec3 pos, vec3 n) {
  if (uShadowOn < 0.005) return 1.0;
  float grazing = 1.0 - clamp(dot(n, uSun), 0.0, 1.0);
  vec3 bias = n * (1.0 + 2.0 * grazing);
  vec3 p = (uShadowMat * vec4(pos + bias * uShadowOff, 1.0)).xyz;
  float edge = shadowEdge(p);
  float v = edge > 0.0 ? nearVisibility(p, grazing) : 1.0;
  float outer = 1.0;
  if (edge < 1.0 && uShadowFarOff > 0.0) {
    // Far texels span ~8 m here. Limit the normal offset to
    // keep low buildings and trees attached to their shadows.
    vec3 q = (uShadowFarMat * vec4(pos + bias * (0.25 * uShadowFarOff), 1.0)).xyz;
    float fade = shadowEdge(q);
    if (fade > 0.0) outer = mix(1.0, texture(uShadowFar, vec3(q.xy, q.z - 0.00004)), fade);
  }
  return mix(1.0, mix(outer, v, edge), uShadowOn);
}
float elevAt(ivec2 p) { return texelFetch(uElev, clamp(p, ivec2(0), uSize - 1), 0).r; }
uniform bool uFloatLinear;
uniform sampler2D uElevSoft; // elevation low-passed over ~8 m for the waves
// Window boundaries are texel centres, unlike a normal image. Keep the
// four-tap path on devices without OES_texture_float_linear.
float sampleHeight(sampler2D tex, vec2 uv) {
  vec2 f = clamp(uv, 0.0, 1.0) * vec2(uSize - 1);
  if (uFloatLinear) return textureLod(tex, (f + 0.5) / vec2(uSize), 0.0).r;
  ivec2 i = ivec2(floor(f)), m = uSize - 1;
  vec2 t = fract(f);
  return mix(mix(texelFetch(tex, i, 0).r, texelFetch(tex, min(i + ivec2(1, 0), m), 0).r, t.x),
             mix(texelFetch(tex, min(i + ivec2(0, 1), m), 0).r, texelFetch(tex, min(i + ivec2(1, 1), m), 0).r, t.x), t.y);
}
float elevSmooth(vec2 uv) { return sampleHeight(uElev, uv); }
float softElev(vec2 uv) { return sampleHeight(uElevSoft, uv); }
// Near sea level, drop small height noise (lidar water returns, < ~0.5 m)
// toward the smoothed bed, keeping real features (rocks, berms) whole. The
// terrain mesh and the flat sea plane otherwise intersect along that noise
// in a braid of triangles poking through the water. lvl: the sea level now.
float shoreElev(float e, vec2 uv, float lvl) {
  float k = 1.0 - smoothstep(lvl + 1.0, lvl + 2.5, e);
  if (k <= 0.0) return e;
  float d = e - softElev(uv);
  return e - d * (1.0 - smoothstep(0.3, 0.8, abs(d))) * k;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// Screen-door dissolve: true where this pixel of a tile isn't shown yet.
bool tileHidden(vec2 uv, vec2 frag) {
  ivec2 t = clamp(ivec2(floor(uv * 3.0)), ivec2(0), ivec2(2));
  float f = uTileFade[t.y * 3 + t.x];
  return f < 0.999 && f <= hash(floor(frag)) * 0.998 + 0.001;
}
// The seafloor, curved horizon rings and flat water surface can hit
// different tiles on one ray. Test coverage where the water actually draws.
vec2 seaUV(vec3 pos, float level) {
  float t = (uEye.y - level * uExag) / max(uEye.y - pos.y, 0.001);
  return mix(uEye.xz, pos.xz, t) / uExtent;
}
// Blend detailed water at the nearest sides and corner.
// A tile beside a missing neighbour meets the same surface as the outer
// window edge. As the neighbour loads, the band disappears with its fade.
float waterTile(ivec2 t) {
  if (any(lessThan(t, ivec2(0))) || any(greaterThan(t, ivec2(2)))) return 0.0;
  return uTileFade[t.y * 3 + t.x];
}
float waterDetail(vec2 uv, float width) {
  vec2 grid = clamp(uv * 3.0, 0.0, 2.999999);
  ivec2 t = ivec2(grid);
  vec2 f = fract(grid);
  vec2 edge = min(f, 1.0 - f) * (uExtent / 3.0);
  float own = waterTile(t);
  if (min(edge.x, edge.y) >= width) return own;
  ivec2 stepTo = ivec2(step(vec2(0.5), f)) * 2 - 1;
  vec2 k = smoothstep(vec2(0.0), vec2(width), edge);
  float x = mix(waterTile(t + ivec2(stepTo.x, 0)), 1.0, k.x);
  float z = mix(waterTile(t + ivec2(0, stepTo.y)), 1.0, k.y);
  float corner = mix(waterTile(t + stepTo), 1.0, max(k.x, k.y));
  return min(min(own, corner), min(x, z));
}
// Keep the coarse surface behind the outermost 80 m of exposed water.
// The curved rings and the wave grid don't rasterize the same boundary.
bool waterCovered(vec2 uv) {
  return all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))) && waterDetail(uv, 80.0) >= 0.999;
}
// A noise cell's corner values: (0,0), (1,0), (0,1), (1,1). One fetch from a
// table (noiseLattice.ts) in the shaders that define NOISE_TEX. Those that draw
// the sea all do, so its colour matches where the water mesh, the horizon rings
// and the tiles meet. The terrain has no texture unit to spare for it.
#ifdef NOISE_TEX
uniform sampler2D uNoise;
vec4 corners(vec2 i) { return texelFetch(uNoise, ivec2(i) & ${NOISE_N - 1}, 0); }
#else
vec4 corners(vec2 i) { return vec4(hash(i), hash(i + vec2(1, 0)), hash(i + vec2(0, 1)), hash(i + vec2(1, 1))); }
#endif
float vnoise(vec2 p) {
  vec2 f = fract(p), u = f * f * (3.0 - 2.0 * f);
  vec4 c = corners(floor(p));
  return mix(mix(c.x, c.y, u.x), mix(c.z, c.w, u.x), u.y);
}
// vnoise's gradient in closed form: one cell, where differencing it takes four.
vec2 vnoiseSlope(vec2 p) {
  vec2 f = fract(p), u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  vec4 c = corners(floor(p));
  return du * vec2(mix(c.y - c.x, c.w - c.z, u.y), mix(c.z - c.x, c.w - c.y, u.x));
}
// Scales it to the strength the water's chop was tuned at (differences over 0.7).
const float CHOP = 0.62;
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
// fbm that leaves out octaves finer than a pixel (px: the pixel's footprint
// in p's units), fading each to its mean instead. Aliased value noise
// doesn't just shimmer: it shows its lattice as regular zigzags.
float fbmAA(vec2 p, float px) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    // All remaining octaves are below pixel size and contribute their mean.
    if (px >= 0.6) return s + a - 0.03125;
    s += a * mix(vnoise(p), 0.5, smoothstep(0.25, 0.6, px));
    p = p * 2.03 + 17.1; a *= 0.5; px *= 2.03;
  }
  return s;
}
// Steep faces: the aerial photo, shot from above, is smeared down them, so
// they get rock instead: streaks running down the fall line (water stains,
// joints), banded across it, lit and toned like the photo's own colour there
// (granite grey in Yosemite, sandstone red elsewhere). p: world position, n:
// the drawn normal, photo: the photo's colour, dist: from the eye. 0..1 share.
// Mountains: aerial photos carry their own shadows (black under every cliff),
// from whatever hour they were flown, and neighbouring tiles were flown at
// different hours: light and dark seams, shade on the wrong side. Lifted
// towards the photo's lit tone where it's rugged (the sim lights it instead).
vec3 liftShadows(vec3 img) {
  float L = dot(img, vec3(0.299, 0.587, 0.114));
  float w = smoothstep(0.24, 0.05, L) * uRelief;
  float T = mix(L, 0.17 + 0.45 * L, w);
  vec3 c = img * min(T / max(L, 0.01), 3.0);
  return mix(c, vec3(T) * vec3(1.03, 1.0, 0.95), 0.6 * w); // shade is blue: take that out with it
}
// Steep faces are rock, unless the photo is plainly trees (they cling to steep slopes too).
float rockShare(float slope, vec3 photo) {
  float veg = smoothstep(0.01, 0.06, photo.g - max(photo.r, photo.b) * 0.97);
  return smoothstep(0.32, 0.62, slope) * (1.0 - 0.75 * veg * smoothstep(0.78, 0.5, slope)); // sheer walls: rock whatever the photo smeared down them
}
// Blend two fixed projections. Projecting onto the local tangent moves the
// texture by metres when the normal changes slightly on a distant cliff.
float rockNoise(vec2 xz, float y, float weight, float px) {
  float a = 0.0, b = 0.0;
  if (weight < 1.0) a = fbmAA(vec2(xz.x, y), px);
  if (weight > 0.0) b = fbmAA(vec2(xz.y, y), px);
  return mix(a, b, weight);
}
vec3 rockFace(vec3 p, vec3 n, vec3 photo, float dist) {
  float share = rockShare(1.0 - n.y, photo) * 0.9;
  if (share <= 0.0) return photo;
  vec2 xz = p.xz + uOceanOffset;
  float weight = smoothstep(-0.45, 0.45, abs(n.x) - abs(n.z));
  float v = p.y / max(uExag, 1.0);             // up it (m, true scale)
  float px = dist * uPixelAngle;               // metres per pixel
  float streak = rockNoise(xz * 0.09, v * 0.012, weight, px * 0.09);
  float fine = rockNoise(xz * 1.2, v * 0.85, weight, px * 1.2);
  float stain = smoothstep(0.51, 0.79, streak);
  // Sediment layers follow height, with a little dip along the outcrop.
  float strata = fbmAA(vec2((xz.x + xz.y) * 0.08, v * 0.46 + streak), px * 0.46);
  float layer = v * 0.63 + 1.2 * streak + 0.9 * strata + 0.11 * fine;
  float joint = abs(fract(layer) - 0.5);
  float cracks = (1.0 - smoothstep(0.0, 0.055 + 0.3 * px, joint))
               * smoothstep(0.42, 0.65, fine) * (1.0 - smoothstep(0.04, 0.22, px));
  float L = max(dot(photo, vec3(0.299, 0.587, 0.114)), 0.05);
  vec3 tone = photo / L;                       // the photo's hue, without its smeared light and dark
  tone.b = min(tone.b, tone.r);                // only warm casts (sandstone, iron stains): blue is shade,
  tone.g = min(tone.g, max(tone.r, tone.b));   // green the trees smeared down it
  tone = mix(vec3(1.0), clamp(tone, 0.7, 1.4), 0.45);
  vec3 rock = vec3(0.50, 0.49, 0.46) * tone * (0.96 + 0.43 * (fine - 0.47) + 0.24 * (strata - 0.47) - 0.15 * cracks);
  return mix(photo, rock * (1.0 - (0.24 + 0.32 * uRain) * stain), share);
}
// Match the ground, streamed tiles and the photo that distant trees fade into.
float rainDarkening(float exposed) { return 1.0 - 0.22 * uRain * exposed; }
// Cloud cover over the sky dome: fbm on a plane overhead, drifting with the wind.
float cloudAt(vec3 r) {
  float cc = mix(uCloud, uCloudHi, uDeckOn);
  if (r.y <= 0.01 || cc < 0.02) return 0.0;
  vec2 p = r.xz / (r.y + 0.08) * 1.6 + uWind * uTime * 0.004;
  float n = fbm(p) * 0.75 + fbm(p * 3.1 + 7.0) * 0.25;
  float cover = mix(0.72, 0.28, cc);
  return smoothstep(cover, cover + 0.18, n) * smoothstep(0.01, 0.15, r.y);
}
// Lunar maria as dark patches in selenographic lat/lon (degrees) and radius.
float maria(vec3 q) {
  // q: unit vector on the moon, x east (right as seen), y north, z toward us
  float lat = degrees(asin(clamp(q.y, -1.0, 1.0)));
  float lon = degrees(atan(q.x, q.z));
  float d = 0.0;
  // (lat, lon, radius)
  vec3 M[12] = vec3[12](
    vec3(33.0, -17.0, 10.0), vec3(28.0, 17.5, 6.5), vec3(8.5, 31.0, 7.5), vec3(17.0, 59.0, 4.8),
    vec3(-8.0, 51.0, 6.5), vec3(-21.0, -17.0, 6.5), vec3(15.0, -55.0, 14.0), vec3(-2.0, -38.0, 9.0),
    vec3(-24.0, -39.0, 3.8), vec3(-15.0, 35.0, 3.5), vec3(13.0, 4.0, 3.2), vec3(56.0, 0.0, 5.0));
  // Irregular shores: wobble the distance with noise in lunar coordinates.
  vec2 w = vec2(vnoise(q.xy * 7.0 + 3.0), vnoise(q.xy * 7.0 + 11.0)) - 0.5;
  for (int i = 0; i < 12; i++) {
    vec2 o = vec2((lon - M[i].y) * cos(radians(lat)), lat - M[i].x) + w * M[i].z * 0.9;
    if (i == 11) o.x *= 0.25; // Mare Frigoris is long and thin
    float r = M[i].z * 1.35;
    d = max(d, (1.0 - smoothstep(r * 0.45, r * 1.25, length(o))) * (0.75 + 0.25 * vnoise(q.xy * 13.0 + float(i))));
  }
  return d;
}

// The moon as a lit sphere: phase and the tilt of the crescent come from the
// real sun direction; earthshine faintly lights the dark side.
vec4 moonDisc(vec3 r) {
  vec3 f = uMoonDir;
  vec3 up = normalize(uMoonNorth - dot(uMoonNorth, f) * f);
  vec3 right = normalize(cross(f, up));
  float sr = sin(uMoonSize);
  vec2 p = vec2(dot(r, right), dot(r, up)) / sr;
  float rr = dot(p, p);
  if (dot(r, f) < 0.0 || rr > 1.08) return vec4(0.0);
  float z = sqrt(max(0.0, 1.0 - rr));
  vec3 n = p.x * right + p.y * up - z * f; // surface normal, facing us
  float lit = max(dot(n, uSunDisc), 0.0);
  float terminator = smoothstep(-0.03, 0.08, dot(n, uSunDisc));
  vec3 q = vec3(p.x, p.y, z);
  vec3 albedo;
  if (uMoonTexOn > 0.5) {
    vec2 ll = vec2(atan(q.x, q.z), asin(clamp(q.y, -1.0, 1.0))); // selenographic lon, lat
    float a = texture(uMoonTex, vec2(0.5 + ll.x / 3.14159265, 0.5 - ll.y / 3.14159265)).r;
    albedo = vec3(0.98, 0.96, 0.92) * pow(a, 1.15) * 2.3;
  } else {
    float dark = maria(q);
    float grain = 0.88 + 0.12 * vnoise(p * 9.0) + 0.06 * vnoise(p * 31.0);
    float tycho = smoothstep(0.06, 0.0, length(p - vec2(-0.13, -0.68)));
    albedo = mix(vec3(0.88, 0.87, 0.84), vec3(0.50, 0.50, 0.53), dark) * grain + tycho * 0.18;
  }
  albedo *= 0.8 + 0.2 * z; // limb darkening
  vec3 col = albedo * (terminator * (0.35 + 0.65 * lit)) * 1.6 + albedo * 0.035; // earthshine
  float edge = 1.0 - smoothstep(0.97, 1.03, sqrt(rr));
  return vec4(col, edge);
}

// Light scattered around the sun (its aureole), and after sunset the
// twilight glow low in the sky on the sun's side. Shared by the sky and the
// haze, so distant ground fades into the same glow as the sky behind it.
vec3 sunWarm() { return uSunColor + vec3(0.12, 0.06, 0.0) * smoothstep(-0.05, 0.02, uSunDisc.y); }
vec3 sunGlow(vec3 r) {
  // Henyey-Greenstein phase with g=0.72, normalised to 1 at the sun.
  float mu = clamp(dot(r, uSunDisc), -1.0, 1.0);
  float p = 0.0784 / (1.5184 - 1.44 * mu);
  vec3 c = sunWarm() * (p * sqrt(p) * uHaze.w);
  if (uGlow.r == 0.0) return c; // skyState's twilight tint is zero by day
  vec2 h = uSunDisc.xz / max(length(uSunDisc.xz), 1e-4);
  float az = max(dot(r.xz / max(length(r.xz), 1e-4), h), 0.0);
  float y = max(r.y, 0.0);
  return c + uGlow * (az * az * exp(-y * 6.0) + 0.15 * exp(-y * 3.0));
}
vec3 skyLight(vec3 r) {
  return mix(uHorizon, uZenith, sqrt(max(r.y, 0.0))) + sunGlow(r);
}
vec3 skyColor(vec3 r) {
  vec3 c = skyLight(r);
  // Stars and the moon at night.
  if (uNight > 0.01 && r.y > 0.0) {
    vec2 sp = vec2(atan(r.z, r.x), asin(r.y)) * 180.0;
    float st = step(0.9975, hash(floor(sp))) * (0.5 + 0.5 * hash(floor(sp) + 3.1))
      * smoothstep(0.16, 0.04, length(fract(sp) - 0.5)); // a point, not the whole cell
    c += vec3(0.9, 0.95, 1.0) * st * uNight * (1.0 - uCloud) * smoothstep(0.0, 0.2, r.y);
    float m = max(dot(r, uMoonDir), 0.0);
    c += vec3(0.75, 0.8, 0.9) * pow(m, 60.0) * 0.1 * uMoonLit * uNight * (1.0 - 0.8 * uCloud); // glow
  }
  // The moon itself, by night and (paler) by day; low near the horizon it warms.
  if (uMoonDir.y > -0.03) {
    vec4 md = moonDisc(r);
    if (md.a > 0.0) {
      vec3 tint = mix(vec3(1.0, 0.72, 0.5), vec3(1.0), smoothstep(0.0, 0.25, uMoonDir.y));
      float vis = mix(0.45, 1.0, uNight) * (1.0 - 0.85 * uCloud) * smoothstep(-0.03, 0.02, r.y);
      c = mix(c, c * (1.0 - 0.6 * uNight) + md.rgb * tint * mix(0.55, 1.0, uNight), md.a * vis);
    }
  }
  float cl = cloudAt(r);
  if (cl > 0.0) {
    vec3 lit = mix(uHorizon * 0.9, uSunColor * 0.9 + uAmbient * 0.6, 0.55) * (1.0 - 0.45 * uRain);
    vec3 shade = uAmbient * 0.75;
    float edge = pow(max(dot(r, uSunDisc), 0.0), 4.0);
    c = mix(c, mix(shade, lit, 0.55 + 0.45 * edge) * 0.88 * (1.0 - 0.7 * uNight), cl * 0.92);
  }
  return c;
}
// Mean exponential density along a straight ray. The midpoint limit avoids
// subtracting almost equal densities when looking along the horizon.
float airDensity(float lo, float hi, float H) {
  float dy = hi - lo;
  if (abs(dy) < 1.0) return exp(-0.5 * (lo + hi) / H);
  return H * (exp(-lo / H) - exp(-hi / H)) / dy;
}
float opticalDepth(vec3 pos) {
  float d = max(length(pos - uEye) - uFogNear, 0.0);
  float y0 = max(uEye.y, 0.0), y1 = max(pos.y, 0.0);
  float density = airDensity(y0, y1, 4000.0);
  if (uHaze.z > 0.001) density += 1.8 * uHaze.z * airDensity(y0, y1, 250.0 * uExag);
  float path = d * density;
  // Thin the atmosphere past 12 km and retain 10% ridge contrast.
  return uHaze.x * (1.1 * min(path, 12000.0) + 0.3 * max(path - 12000.0, 0.0)) / uFogFar;
}
// Scalar transmittance for fading lights and cloud opacity.
float hazeAt(vec3 pos) { return (1.0 - exp(-opticalDepth(pos))) * 0.9; }
vec3 hazeColor(vec3 pos) { return skyLight(normalize(pos - uEye)); }
vec3 aerialPerspective(vec3 col, vec3 pos, float edge) {
  // No extinction or in-scatter in front of the fog, except at world edges.
  vec3 toPos = pos - uEye;
  if (edge == 0.0 && dot(toPos, toPos) <= uFogNear * uFogNear) return col;
  float tau = opticalDepth(pos);
  vec3 ray = normalize(pos - uEye);
  float mu = dot(ray, uSunDisc);
  // Approximate spectral Rayleigh extinction plus neutral aerosol extinction.
  // Clear air scatters more blue into the view. The extra tint vanishes at
  // high optical depth so distant surfaces approach the sky's own radiance.
  vec3 extinction = vec3(1.0) + uHaze.y * vec3(-0.28, 0.0, 0.54);
  vec3 trans = exp(-tau * extinction);
  float phase = 0.75 * (1.0 + mu * mu);
  vec3 scatter = skyLight(ray) + (1.0 - edge) * phase * uHaze.y * trans.g * vec3(-0.09, 0.01, 0.13);
  return mix(col, scatter, max(vec3(edge), 0.9 * (1.0 - trans)));
}
// Mean square slope of wind-roughened water (Cox & Munk), wind in m/s.
float windSlope2(vec2 wind) { return 0.003 + 0.00512 * min(length(wind), 15.0); }
uniform float uGust; // forecast gust over mean wind (1..2, sky.ts); 0 where unset
// The key light's glitter on water: a Beckmann lobe over the slopes s2 the
// normal n doesn't carry, so the far sea shows a path of light toward the
// sun that widens with the wind. Per unit key light, unclamped: the post pass
// rolls the highlights off and blooms them.
float glint(vec3 n, vec3 V, vec3 L, float s2) {
  float nl = dot(n, L);
  float rms = sqrt(s2);
  if (nl <= -rms) return 0.0;
  vec3 H = normalize(L + V);
  float nh2 = max(dot(n, H), 1e-3);
  nh2 *= nh2;
  float D = exp((nh2 - 1.0) / (nh2 * s2)) / (3.14159 * s2 * nh2 * nh2);
  float F = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  // Approximate facet masking in both directions. At low sun the bare
  // 1/N.V term clips the entire glitter path to solid white.
  // Use the sun's height over the sea for shadowing. Some facets still
  // face the sun when the mean normal slips past the terminator.
  float k = 0.35 * rms;
  float visible = smoothstep(-rms, rms, nl) * L.y / mix(L.y, 1.0, k);
  return min(D * F * visible / (4.0 * mix(max(dot(n, V), 0.0), 1.0, k)), 200.0);
}
uniform float uKeyGlint; // how much the key light glitters: 1 the sun, the moon's real share at night (sky.ts)
// Planar reflection (reflection.ts): the scene mirrored in one water plane a frame.
uniform sampler2D uRefl;
uniform mat4 uReflMat;     // world -> reflection texture (xy / w)
uniform float uReflOn;
uniform float uReflBias;
uniform float uReflLevel;  // the plane's height (m)
uniform float uReflPass;   // 1 while the reflection itself is drawn
// What water at height h (m) mirrors at pos: the scene where it's the
// reflected plane, rippled by n and smeared downward by rough water (s2);
// the sky elsewhere.
vec3 reflectionAt(vec3 pos, vec3 n, vec3 V, float s2, float h) {
  if (uReflOn < 0.5 || abs(h - uReflLevel) > 1.0) return skyColor(reflect(-V, n));
  vec4 p = uReflMat * vec4(pos, 1.0);
  // Ripples bend the image, but only where they're resolved: past a few
  // pixels' footprint they're noise, and the image would crawl.
  float calm = smoothstep(0.15, 1.5, length(uEye - pos) * uPixelAngle);
  vec2 bend = n.xz * 0.012 * (1.0 - calm);
  vec2 uv = clamp(p.xy / p.w + bend, 0.002, 0.998);
  // Rough water blurs the image: a coarser mip, a little stretched downward.
  // (textureLod: this runs under non-uniform branches, where implicit derivatives are undefined)
  float lod = clamp(log2(1.0 + sqrt(s2) * 45.0), 0.0, 4.0);
  float mip = max(0.0, lod + uReflBias);
  vec3 c = mix(textureLod(uRefl, uv, mip).rgb, textureLod(uRefl, uv - vec2(0.0, 0.004 * lod), mip).rgb, 0.5);
  return c;
}
// Water from above: its body colour under what it mirrors, plus glitter.
// Where the facets are finer than a pixel (foot, m), the glitter breaks into
// twinkling points instead of a smooth smear. h: the water's height (m).
vec3 waterShade(vec3 body, vec3 n, vec3 V, float s2, vec3 pos, float foot, float h) {
  // At grazing angles we see the facets tilted toward us. Include the
  // unresolved slope variance along the view (half the isotropic total)
  // in the RMS incidence cosine, or a flat mean normal mirrors 100% sky.
  // Rain on the water (#71): every drop dents it, so the skin goes matt:
  // the mirror blurs and the glitter spreads out and dims.
  s2 += 0.03 * uRain;
  float nv = clamp(dot(n, V), 0.0, 1.0);
  float incidence = sqrt(mix(nv * nv, 1.0, 0.5 * s2));
  float fres = 0.02 + 0.98 * pow(1.0 - incidence, 5.0);
  // In a shadow the water's body loses the sun it scatters, and the sun's glitter.
  float sh = sunShadow(pos, vec3(0.0, 1.0, 0.0));
  vec3 col = mix(body * mix(0.65, 1.0, sh), reflectionAt(pos, n, V, s2, h), fres);
  float g = glint(n, V, uSun, s2) * sh;
  // Fixed world-space facets. Dividing position by the view-dependent
  // footprint stretches glints into rays and makes them swim while zooming.
  if (g > 0.01 && foot > 0.3 && foot < 110.0) {
    vec2 q = pos.xz + uOceanOffset;
    vec2 drift = vec2(0.9, -0.7) * uTime;
    vec2 r = mat2(0.8, 0.6, -0.6, 0.8) * q;
    float broad = vnoise(mat2(0.6, 0.8, -0.8, 0.6) * r / 45.0 - drift * 0.28);
    float sp = broad;
    if (foot < 4.5) sp = mix(vnoise(r / 9.0 + drift), broad, smoothstep(1.5, 4.5, foot));
    if (foot > 8.0) sp = mix(broad, vnoise(q / 220.0 + drift * 0.06), smoothstep(8.0, 22.0, foot));
    // Coarser bands average more facets. Keep large cells from showing
    // through as bright patches in the daytime reflection.
    float contrast = mix(1.8, 0.55, smoothstep(4.0, 22.0, foot));
    g *= 1.0 + (sp - 0.5) * contrast * smoothstep(0.3, 1.5, foot) * (1.0 - smoothstep(36.0, 110.0, foot));
  }
  if (isnan(g) || isinf(g)) g = 0.0;
  g *= 1.0 - 0.8 * uRain;
  return col + uSunColor * g * uKeyGlint * (1.0 - 0.85 * uCloud);
}
// Columns along and across the wind. Calm water has no preferred heading.
mat2 windBasis(vec2 wind, float speed) {
  vec2 dir = speed > 0.001 ? wind / speed : vec2(1.0, 0.0);
  return mat2(dir, vec2(-dir.y, dir.x));
}
// One independent band of slopes. vnoiseSlope has mean squared length
// 2 axes * E[du^2] (6/5) * Var(c1-c0) (1/6) * E[u^2+(1-u)^2] (26/35).
// Normalize it so the squared amplitude is the resolved variance share.
const float UNIT_SLOPE = inversesqrt(52.0 / 175.0);
// Common to near and distant water. Apply the drift in metres before
// scaling to noise cells, so changing wavelength never multiplies speed.
vec2 chopTravel() { return uWaterTravel.xy + vec2(0.22, 0.14) * uTime; }
vec2 rippleNormal(vec2 xz, float foot, out float resolved) {
  vec3 fade = 1.0 - smoothstep(vec3(0.5, 1.4, 38.0), vec3(1.6, 4.0, 120.0), vec3(foot));
  vec3 share = vec3(0.16, 0.48, 0.006);
  resolved = dot(share, fade * fade);
  vec3 a = sqrt(share) * fade;
  vec2 g = vec2(0.0);
  vec2 drift = chopTravel();
  if (a.x > 0.0) g += a.x * vnoiseSlope((xz - drift.yx * vec2(1.0, -1.0)) * 0.29);
  if (a.y > 0.0) g += a.y * vnoiseSlope((xz - drift) * 0.11);
  if (a.z > 0.0) g += a.z * vnoiseSlope((xz + uTime * vec2(0.6, 0.36)) * 0.004);

  // Two scrolling bands between chop and swell. Each gradient takes one
  // uNoise fetch. Fade by the short axis before its cells span < 2 pixels.
  vec2 detail = 1.0 - smoothstep(vec2(3.5, 11.0), vec2(11.0, 35.0), vec2(foot));
  vec2 weights = vec2(0.14, 0.05);
  resolved += dot(weights, detail * detail);
  if (detail.y > 0.0) {
    mat2 basis = windBasis(uWind, length(uWind));
    vec2 p = (xz * basis) * vec2(0.5, 1.0);
    // The along-wind coordinate above is half scale.
    vec2 scroll = vec2(0.5 * (0.45 * uTime + uWaterTravel.z), 0.0);
    vec2 amp = sqrt(weights) * detail;
    vec2 d = amp.y * vnoiseSlope((p - 1.7 * scroll) / 72.0 + 31.7);
    if (detail.x > 0.0) d += amp.x * vnoiseSlope((p - scroll) / 23.0);
    // Transform the gradient back to world space. Compensate for the
    // stretch so the two squared axis gains still sum to two.
    g += basis * (d * vec2(0.5, 1.0) * inversesqrt(0.625));
  }
  return g * UNIT_SLOPE;
}
// --- storm sea state (#71) ---
// How far into a gale (Beaufort 8+, where the sea goes streaky white).
float galeAmount(float speed) { return smoothstep(13.0, 22.0, speed); }
// Whitecap cover, a share of the sea (Monahan & O'Muircheartaigh 1980):
// ~1% at 10 m/s, ~10% at 20, ~20% at 25.
float whitecapCover(float speed) { return min(3.84e-6 * pow(max(speed, 0.0), 3.41), 0.3); }
// Gusts: patches of stronger wind a few hundred metres across running
// downwind at about the wind's speed, so the wind and chop at a spot pulse.
// On lighter days they show as cat's paws: dark, roughened patches. xz in
// ocean coordinates (pos.xz + uOceanOffset). 0..1.
float gustAt(vec2 xz, vec2 wind) {
  float speed = length(wind);
  if (speed < 1.0) return 0.0;
  vec2 p = xz * windBasis(wind, speed) - vec2(30.0 * uWaterTravel.z, 0.0);
  float n = 0.65 * vnoise(p / vec2(420.0, 260.0)) + 0.35 * vnoise(p / vec2(140.0, 110.0) + 7.3);
  // Squalls come and go over a minute or two as well as passing by.
  n += 0.12 * sin(uTime * 0.09 + 6.0 * n);
  return smoothstep(0.52, 0.78, n);
}
// The wind here and now (m/s, toward) and its gust share.
vec2 windAt(vec2 xz, vec2 wind, out float gust) {
  float ratio = uGust > 0.0 ? uGust : 1.35;
  gust = gustAt(xz, wind);
  return wind * (1.0 + (ratio - 1.0) * gust);
}
// Gale foam streaks: bands of old foam laid down the wind. Fine streaks
// (~2.5 m across) gather loosely in broad bands (~20 m); each fades to its
// mean as it gets finer than a pixel (foot, m), so far off the sea just greys.
float galeStreaks(vec2 xz, vec2 wind, float foot) {
  float speed = length(wind);
  float gale = galeAmount(speed);
  if (gale <= 0.0 || foot > 150.0) return 0.0;
  // Old foam drifts with the surface, a few percent of the wind's speed.
  vec2 p = xz * windBasis(wind, speed) - vec2(uWaterTravel.z, 0.0);
  float fFine = 1.0 - smoothstep(0.5, 1.8, foot);
  float fBroad = 1.0 - smoothstep(2.0, 6.0, foot);
  float fine = 0.13;
  if (fFine > 0.0) {
    // Thin and broken: each streak frays into filaments along its length.
    float lines = smoothstep(0.7 - 0.08 * gale, 0.86, vnoise(p / vec2(55.0, 2.0) + 13.1));
    float fray = smoothstep(0.25, 0.75, vnoise(p / vec2(7.0, 0.9) + 3.3));
    fine = mix(0.13, lines * (0.35 + 0.65 * fray), fFine);
  }
  float broad = 0.5;
  if (fBroad > 0.0) broad = mix(0.5, smoothstep(0.3, 0.75, vnoise(p / vec2(260.0, 22.0) + 5.7)), fBroad);
  return 0.75 * gale * fine * (0.5 + broad) * (1.0 - smoothstep(40.0, 150.0, foot));
}
// Whitecaps seen from afar: short-lived white patches a few metres long,
// strewn over the sea at Monahan's cover (wind: the mean wind), each
// cell's cap flaring and fading over a few seconds. They fade to that cover
// as a uniform whitening once a pixel is wider than a cap.
float capDots(vec2 xz, vec2 wind, float foot) {
  float speed = length(wind);
  float cover = whitecapCover(speed);
  if (cover < 0.002) return 0.0;
  float far = smoothstep(1.5, 5.0, foot);
  // Far off: their share, plus the old foam they leave (about as much again).
  float mean = min(1.8 * cover, 0.45);
  if (far >= 1.0) return mean;
  const vec2 CELL = vec2(24.0, 14.0);
  vec2 p = xz * windBasis(wind, speed) / CELL;
  vec2 id = floor(p);
  vec2 c = (vec2(hash(id + 1.3), hash(id + 2.7)) - 0.5) * 0.6;
  float size = 0.4 + 1.1 * hash(id + 5.1) * hash(id + 6.2);
  vec2 m = (fract(p) - 0.5 - c) * CELL / (vec2(4.0, 1.5) * size);
  // Ragged, not round: a broken crest smeared downwind.
  float r = length(m) + 0.5 * (vnoise(m * 1.1 + id * 7.3) - 0.5) * (1.0 - smoothstep(0.3, 1.5, foot));
  float e = clamp(foot / (1.5 * size), 0.08, 1.0);
  float life = fract(uTime / 7.0 + hash(id + 8.9));
  float on = step(hash(id + 3.1), min(1.0, 7.0 * cover)) * (1.0 - life * life) * (0.7 + 0.3 * hash(id + 4.4));
  float blob = (1.0 - smoothstep(1.0 - e, 1.0 + e, r)) * on;
  return mix(blob, mean, far);
}
// Foam's colour under this light.
vec3 foamLit(float ndl) { return vec3(0.95, 0.97, 0.98) * (uAmbient * 0.95 + uSunColor * (0.5 + 0.45 * ndl)); }
// Storm dressing for water drawn without its own waves (horizon rings,
// the far window): a gust's dark patch, the whitecaps and the streaks.
vec3 stormFar(vec3 col, vec2 xz, vec2 wind, float gust, float foot) {
  float speed = length(wind);
  float paw = gust * (1.0 - smoothstep(6.0, 18.0, speed) * 0.5) * smoothstep(1.5, 4.0, speed);
  col *= 1.0 - 0.12 * paw;
  float white = 1.4 * galeStreaks(xz, uWind, foot) + capDots(xz, uWind, foot) * (0.8 + 0.4 * gust);
  return mix(col, foamLit(max(uSun.y, 0.0)), clamp(white, 0.0, 0.7));
}
// xz = pos.xz + uOceanOffset (m), foot = footAt(pos), wind = uWind (m/s).
// xyz: unit normal. w: remaining mean square slope for waterShade.
// Transfer each fading band's variance to the BRDF, including the share
// always finer than our smallest band. The sum is Cox & Munk at every LOD.
vec4 farWater(vec2 xz, float foot, vec2 wind) {
  float total = windSlope2(wind);
  float resolved;
  vec2 slope = rippleNormal(xz, foot, resolved) * sqrt(total);
  return vec4(normalize(vec3(slope.x, 1.0, slope.y)), total * (1.0 - resolved));
}
// A pixel's footprint (m) on level ground at pos.
float footAt(vec3 pos) {
  vec3 v = uEye - pos;
  float d = length(v);
  return d * uPixelAngle / max(abs(v.y) / d, 0.04);
}
// Aerial photos of the same lake can be taken on different days and
// contain baked-in glare, boats and tile seams. Shade mapped water from
// the same light and world coordinates at every terrain resolution.
vec3 inlandWater(vec3 pos, vec3 V, float h) {
  float foot = footAt(pos);
  vec2 xz = pos.xz + uOceanOffset;
  vec3 body = vec3(0.01, 0.075, 0.14) * (uAmbient * 1.1 + uSunColor * 0.4);
  float gust;
  vec2 wind = windAt(xz, uWind, gust);
  vec4 water = farWater(xz, foot, wind);
  return waterShade(body, water.xyz, V, water.w, pos, foot, h);
}
// Same deep water in the window and horizon rings. Only the window has
// bathymetry, so its caller fades shallows to zero at the boundary.
vec3 aerialOcean(vec3 pos, vec3 V, float h, float shallows) {
  float foot = footAt(pos);
  vec2 xz = pos.xz + uOceanOffset;
  vec3 body = mix(vec3(0.01, 0.075, 0.14), vec3(0.035, 0.31, 0.34), shallows);
  // Faint streaks in a light breeze. Keep the slope budget independent
  // of colour, and let the slicks disperse as wind picks up.
  float speed = length(uWind);
  float slick = smoothstep(0.0, 1.5, speed) * (1.0 - smoothstep(2.5, 5.0, speed))
    * (1.0 - smoothstep(50.0, 150.0, foot));
  if (slick > 0.0) {
    vec2 p = xz * windBasis(uWind, speed) - vec2(uWaterTravel.z, 0.0);
    body *= 1.0 + 0.08 * slick * (vnoise(p / vec2(3600.0, 320.0)) - 0.5);
  }
  body *= uAmbient * 1.1 + uSunColor * 0.48;
  float gust;
  vec2 wind = windAt(xz, uWind, gust);
  vec4 water = farWater(xz, foot, wind);
  return stormFar(waterShade(body, water.xyz, V, water.w, pos, foot, h), xz, wind, gust, foot);
}
vec3 applyFog(vec3 col, vec3 pos) {
  float f = 0.0;
  if (uEdgeFade > 0.0) {
    float e = min(min(pos.x, uExtent.x - pos.x), min(pos.z, uExtent.y - pos.z));
    f = max(f, 1.0 - smoothstep(0.0, uEdgeFade, e));
  }
  return aerialPerspective(col, pos, f);
}
`;

// --- sky -----------------------------------------------------------------
export const SKY_VS = /* glsl */ `
precision highp float;
in vec2 aUV;
uniform mat4 projectionMatrix, viewMatrix;
out vec3 vRay;
out vec2 vClipZW;
void main() {
  vec2 ndc = aUV * 2.0 - 1.0;
  // The oblique lake camera can put the far plane behind the eye.
  // Build the forward ray from the unchanged x/y rows of the perspective
  // projection. Interpolate before normalizing, including off-axis views.
  vec2 focal = vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
  vec3 viewRay = vec3((ndc + projectionMatrix[2].xy) / focal, -1.0);
  vRay = transpose(mat3(viewMatrix)) * viewRay;
  vClipZW = (projectionMatrix * vec4(viewRay, 0.0)).zw;
  // On the far plane: drawn after everything opaque, it only fills what's left (depth test).
  gl_Position = vec4(ndc, 1.0, 1.0);
}`;

export const SKY_FS = /* glsl */ `${COMMON}
in vec3 vRay;
out highp vec4 fragColor;
void main() {
  vec3 dir = normalize(vRay);
  vec3 c = skyColor(dir);
  // The sun's disc (~0.3° across, a little over true size), limb-darkened,
  // far brighter than anything else: the post pass blooms it.
  const float SUN_R = 0.0052;
  float ang = length(dir - uSunDisc);
  if (ang < SUN_R && dir.y > -0.01) {
    float x = ang / SUN_R;
    float limb = 1.0 - 0.5 * (1.0 - sqrt(max(1.0 - x * x, 0.0)));
    c += sunWarm() * 28.0 * limb * (1.0 - smoothstep(0.8, 1.0, x)) * (1.0 - uCloud) * smoothstep(-0.01, 0.005, dir.y) * (1.0 - uReflPass); // (the water's glitter is its reflection)
  }
  // Below the horizon: deep haze, so the cut-away block floats in air.
  if (dir.y < 0.0) {
    vec3 below = uFogColor * (1.0 - 0.38 * smoothstep(0.0, 0.6, -dir.y));
    c = mix(c, below, smoothstep(0.0, 0.04, -dir.y));
  }
  // Zoomed far out: the sky above the Earth's limb turns to space, with a
  // thin bright band of air along the horizon.
  float space = smoothstep(30000.0, 400000.0, uEye.y);
  if (space > 0.0) {
    float dip = -sqrt(max(2.0 * uEye.y / 6371000.0, 0.0)); // horizon below level, radians-ish
    float above = dir.y - dip;
    vec3 night = vec3(0.004, 0.008, 0.02);
    vec2 sp = vec2(atan(dir.z, dir.x), asin(clamp(dir.y, -1.0, 1.0))) * 180.0;
    night += vec3(0.8) * step(0.997, hash(floor(sp))) * smoothstep(0.16, 0.04, length(fract(sp) - 0.5)) * 0.6;
    vec3 limb = mix(night, uHorizon * 1.1, exp(-max(above, 0.0) * 40.0));
    c = mix(c, limb, space);
  }
  fragColor = vec4(c, 1.0);
}`;

// --- waves ---------------------------------------------------------------
// Each swell partition has a baked field (phase, Kr, travel direction) and is
// drawn as two components with slightly different wavenumbers and directions,
// so waves arrive in sets. Shoaling and depth-limited breaking are evaluated
// live against the current tide using real heights; only the drawn amplitude
// is exaggerated. Breaking waves lean forward until the crest overturns (a
// Gerstner loop: the plunging lip), then turn into a bore: a steep white front
// with a long sloping back that runs up the beach as swash.

export const WAVES = /* glsl */ `
uniform float uLevel;
uniform sampler2D uWave0;
uniform sampler2D uWave1;
uniform sampler2D uWave2;
uniform sampler2D uWaveP0;
uniform sampler2D uWaveP1;
uniform sampler2D uWaveP2;
uniform float uFade;      // 0: previous bake, 1: current bake
uniform vec2 uWaveOff[3];  // uv offset per slot: fields baked before an explore window shift
uniform vec2 uWavePOff[3];
uniform ivec2 uWaveSize;
uniform vec4 uSwell[3];    // H0 at the region edge (m, real), period (s), omega, on (0/1)
uniform vec2 uSwellDir[3]; // offshore travel direction
uniform float uPhase[6];   // integrated omega_j * t mod 2pi, per component
uniform float uWaveExag;
const float GAMMA = 0.78;
const float SPREAD_K = 0.07;
const float SPREAD_DIR = 0.08;
// Second component's amplitude relative to the first. Equal amplitudes cancel
// fully along straight nodal lines where crests jump half a wavelength (seen
// as diagonal seams across the swell); unequal ones keep sets but the crest
// phase only wobbles.
const float SET_RATIO = 0.6;
const float SET_A1 = 1.0 / sqrt(0.5 * (1.0 + SET_RATIO * SET_RATIO));
const float TAU = 6.2831853;
// Waves at least this many water-grid cells long are smooth enough to
// interpolate between its vertices.
const float FINE_CELLS = 8.0;
const float FINE_CELLS_SURF = 24.0;

vec4 waveTexel(sampler2D s, vec2 uv, vec2 off) {
  uv += off;
  // Outside an old (shifted) field: no waves until the new bake lands.
  if (any(lessThan(uv, vec2(-1e-4))) || any(greaterThan(uv, vec2(1.0001)))) return vec4(0.0);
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

float shoal(float w, float k, float d) {
  float kd = min(k * d, 10.0);
  float n = 0.5 * (1.0 + 2.0 * kd / sinh(2.0 * kd));
  return sqrt((9.81 / (2.0 * w)) / (n * w / k));
}

// Bore profile over one cycle; f = fract(theta / 2pi), front at f = 0.
// Steep rise just ahead of the front, long decaying back. Mean ~ 0.
const float BTR = -0.55;
const float BA = 0.07;
float bore(float f) {
  if (f < BA) return mix(1.0, BTR, smoothstep(0.0, BA, f));
  return BTR + (1.0 - BTR) * pow((f - BA) / (1.0 - BA), 1.8);
}
// Its integral from 0 to x (x in [0, 1]), and over whole cycles.
const float BA0 = BA * (1.0 + (BTR - 1.0) * 0.5);
const float BCYC = BA0 + BTR * (1.0 - BA) + (1.0 - BTR) * (1.0 - BA) / 2.8;
float boreInt(float x) {
  if (x < BA) { float t = x / BA; return BA * (t + (BTR - 1.0) * (t * t * t - 0.5 * t * t * t * t)); }
  return BA0 + BTR * (x - BA) + (1.0 - BTR) * (1.0 - BA) / 2.8 * pow((x - BA) / (1.0 - BA), 2.8);
}
float boreAcc(float x) { float n = floor(x); return n * BCYC + boreInt(x - n); }
// The bore averaged over w cycles (a box filter the width of a mesh cell):
// the front is never sharper than the grid can draw, so it doesn't break up
// into a sawtooth between vertices, and the crest's corner is rounded off.
float boreBox(float f, float w) { return (boreAcc(f + 0.5 * w) - boreAcc(f - 0.5 * w)) / w; }
float boreBoxSlope(float f, float w) { return (bore(fract(f + 0.5 * w)) - bore(fract(f - 0.5 * w + 1.0))) / w; }

struct Surf {
  vec3 disp;
  vec3 tx;
  vec3 tz;
  float crest;
  float foam;
  float surf;
  float steep;
  float lip;
  float off;   // offshore wind on breaking waves (+ grooms faces, blows spray back), onshore (−) roughs them up
  float spray; // spray blown back off the lips by an offshore wind
  float fine;  // > 0 where it changes too fast to interpolate between water vertices (see WATER_FS)
};

void addSwell(inout Surf s, sampler2D tex, vec2 texOff, int i, vec2 uv, vec2 xz, float depth, vec4 grid, float wt) {
  vec4 sw = uSwell[i];
  if (sw.w < 0.5 || wt <= 0.0) return;
  vec4 f = waveTexel(tex, uv, texOff);
  float kr = f.y;
  if (kr <= 0.0) return;
  vec2 u = normalize(f.zw);
  float w = sw.z;
  float d = max(depth, 0.05);
  float k = waveK(w, d);
  // Fade waves too short for the mesh (no shimmer, no fold-over). The water
  // grid is projected from the screen, so its cells stretch away from the
  // eye at grazing angles: use the spacing along this wave's travel
  // direction, or crests alias into streaks along the grid's columns.
  float along = dot(u, grid.xy);
  float spacing = sqrt(along * along * grid.w * grid.w + (1.0 - along * along) * grid.z * grid.z);
  float L = TAU / k;
  float lod = smoothstep(2.5, 6.0, L / max(spacing, 0.01));
  // Shading (crest light, whitewater) holds on to smaller waves than the
  // geometry does, so breakers still read where the mesh can't draw them.
  float shade = smoothstep(1.0, 2.5, L / max(spacing, 0.01));
  if (shade <= 0.0) return;
  if (L < spacing * FINE_CELLS) s.fine = 1.0;
  float hReal = sw.x * shoal(w, k, d) * kr;
  vec2 off = uSwellDir[i];
  // Deep-water wavenumber, not the local one: xz is kilometres from the
  // origin, so with k(depth) here every few cm of depth change near the
  // shore swung the crests' phase around and the surf zone turned to a
  // braid of tiny crests. (swashPhase uses the same.)
  float side = dot(xz, vec2(-off.y, off.x)) * (w * w / 9.81);
  float th1 = f.x * (1.0 - SPREAD_K) - side * SPREAD_DIR - uPhase[i * 2];
  float th2 = f.x * (1.0 + SPREAD_K) + side * SPREAD_DIR - uPhase[i * 2 + 1];
  float a = hReal * 0.35355 * SET_A1; // same energy as two equal components
  vec2 z = a * (vec2(cos(th1), sin(th1)) + SET_RATIO * vec2(cos(th2), sin(th2)));
  float envAbs = length(z);
  // Breaking height: Miche's limit (too steep offshore, ~0.89 d in shallow
  // water), capped by the depth limit. An onshore wind tops waves off a
  // little earlier; an offshore wind holds them up.
  float onshore = clamp(dot(u, uWind) / 15.0, -0.7, 1.0);
  float hb = min(0.142 * L * tanh(k * d), GAMMA * d) * (1.0 - 0.12 * onshore);
  float ratio = 2.0 * envAbs / hb;                // this wave, now
  float capped = min(envAbs, 0.5 * hb);
  float br = smoothstep(0.62, 0.95, ratio);       // breaking now
  float sb = smoothstep(0.9, 1.5, hReal / hb);    // inside the surf zone: bore
  float plunge = br * (1.0 - sb);
  // Breaking, or about to: the whitewater's edges need more cells to carry them.
  if (L < spacing * FINE_CELLS_SURF && (ratio > 0.4 || hReal > 0.6 * hb)) s.fine = 1.0;
  float wx = uWaveExag * lod * wt;
  float av = capped * wx * uExag;
  // Cells per wavelength along the travel direction: how much shape the mesh can carry.
  float res = L / max(spacing, 0.01);
  // Horizontal motion: Gerstner bunching. Near q*k*A = 1 the crest becomes a
  // cusp and, leaning forward, reads as a pitching lip; past 1 it would fold
  // into spikes, so stay just under, and further under when the cusp would
  // be narrower than a cell (it would only show as jagged teeth).
  float qk = min(mix(0.5, 0.92, plunge), max(0.0, 1.0 - 9.0 / res));
  float ah = min(capped * wx, qk / k);
  float lean = 1.1 * plunge * smoothstep(12.0, 40.0, res);
  // Outside the breakers z already encodes cosine and sine. Only the
  // bore and lip need a phase angle, its derivatives and the foam trail.
  bool breaking = br > 0.0 || sb > 0.0;
  float c = breaking ? atan(z.y, z.x) : 0.0;
  float fr = fract(c / TAU);
  // Vertical profile: sinusoid/Gerstner offshore, bore in the surf zone,
  // both band-limited to the mesh (box filter ~3 cells wide: any steeper
  // and a front running diagonally across the grid draws as a staircase).
  float bw = clamp(3.0 / res, 0.004, 0.8);
  float sinc = sin(3.14159 * bw) / (3.14159 * bw);
  vec2 phase = z / max(envAbs, 1e-20);
  float yG = phase.x;
  float y = yG * sinc, dy = -phase.y * sinc;
  float h = -phase.y, dh = -yG;
  if (breaking) {
    y = mix(y, boreBox(fr, bw), sb);
    dy = mix(dy, boreBoxSlope(fr, bw) / TAU, sb);
    h = mix(-sin(c - lean), -0.25 * phase.y, sb);
    dh = mix(-cos(c - lean), -0.25 * yG, sb);
  }
  vec2 kv = u * k;
  s.disp += vec3(u.x * ah * h, av * y, u.y * ah * h);
  s.tx += vec3(u.x * ah * dh * kv.x, av * dy * kv.x, u.y * ah * dh * kv.x);
  s.tz += vec3(u.x * ah * dh * kv.y, av * dy * kv.y, u.y * ah * dh * kv.y);
  float e = hReal * hReal * wt * shade;
  s.crest += y * e;
  s.surf = max(s.surf, wt * shade * smoothstep(0.7, 1.2, hReal / hb));
  s.steep = max(s.steep, wt * shade * hReal * k / TAU * yG);
  float steepish = wt * shade * max(br, smoothstep(0.4, 0.9, ratio));
  s.off = abs(s.off) > abs(-onshore * steepish) ? s.off : -onshore * steepish;
  if (!breaking) return;
  // Whitewater: the plunging lip, the broken crest's face and the foam
  // trailing behind it. Bands widen with distance so a line of breakers
  // stays visible from afar.
  float widen = clamp(spacing / L, 0.0, 0.25);
  float face = 1.0 - smoothstep(0.02, 0.14 + widen, fr);
  float trail = smoothstep(0.5 - widen, 0.995, fr);
  float lip = plunge * smoothstep(0.7, 1.0, cos(c + 0.25));
  s.lip = max(s.lip, lip * wt * lod);
  // Wind against the waves: where they're steep or breaking, offshore wind
  // smooths the faces and tears a veil of spray off the back of the lip.
  float back = smoothstep(0.78, 0.97, fr) * (1.0 - smoothstep(0.985, 1.0, fr));
  s.spray = max(s.spray, wt * shade * br * back * smoothstep(0.05, 0.4, -onshore) * smoothstep(2.0, 6.0, length(uWind)));
  float white = max(br * max(face, trail * trail * 0.5), sb * max(face, trail * trail * 0.8));
  s.foam = max(s.foam, wt * shade * max(white, lip));
}

// grid: (direction away from the eye, spacing across it, spacing along it), metres.
Surf waves(vec2 uv, vec2 xz, float depth, vec4 grid) {
  Surf s = Surf(vec3(0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  float cur = uFade;
  // Shoaling and breaking see the seabed smoothed over ~8 m: in the surf
  // zone a wave's height is capped by the depth under it, so lidar noise and
  // single-cell rocks on the bed would otherwise stand up as spikes along
  // every crest.
  float ds = max(uLevel - softElev(uv), 0.0);
  addSwell(s, uWave0, uWaveOff[0], 0, uv, xz, ds, grid, cur);
  addSwell(s, uWave1, uWaveOff[1], 1, uv, xz, ds, grid, cur);
  addSwell(s, uWave2, uWaveOff[2], 2, uv, xz, ds, grid, cur);
  if (cur < 1.0) {
    addSwell(s, uWaveP0, uWavePOff[0], 0, uv, xz, ds, grid, 1.0 - cur);
    addSwell(s, uWaveP1, uWavePOff[1], 1, uv, xz, ds, grid, 1.0 - cur);
    addSwell(s, uWaveP2, uWavePOff[2], 2, uv, xz, ds, grid, 1.0 - cur);
  }
  float etot = 1e-4;
  for (int i = 0; i < 3; i++) etot += uSwell[i].x * uSwell[i].x * uSwell[i].w;
  s.crest /= etot;
  // Where swells cross or refraction focuses them (off points and rocks),
  // their horizontal bunching can add up past folding: triangles flip and
  // the sea turns to shards. Ease the horizontal motion back there so the
  // surface's horizontal Jacobian stays above J_MIN.
  const float J_MIN = 0.25;
  float dxx = s.tx.x - 1.0, dzz = s.tz.z - 1.0;
  float J = s.tx.x * s.tz.z - s.tx.z * s.tz.x;
  if (J < J_MIN) {
    float pull = -(dxx + dzz);
    float sc = clamp((1.0 - J_MIN) / max(pull, 1e-3), 0.0, 1.0);
    s.disp.xz *= sc;
    s.tx.xz = vec2(1.0 + dxx * sc, s.tx.z * sc);
    s.tz.xz = vec2(s.tz.x * sc, 1.0 + dzz * sc);
  }
  // Settle the surface over the last metre of depth. The mesh carries on
  // over dry land flat at sea level, so a raised crest on the last wet
  // vertex made a slanted triangle sticking up over the beach: a row of
  // teeth along the waterline. The swash on the sand takes over from here.
  float settle = smoothstep(0.1, 1.5, depth);
  s.disp *= settle;
  s.tx = mix(vec3(1.0, 0.0, 0.0), s.tx, settle);
  s.tz = mix(vec3(0.0, 0.0, 1.0), s.tz, settle);
  return s;
}

// Projected water grid footprint at a point (see waves()).
uniform float uGridAngle;  // vertical angle between grid rows (rad)
uniform float uGridAspect; // columns are this much wider
vec4 gridAt(vec3 pos) {
  vec3 v = pos - uEye;
  float dist = max(length(v), 1.0);
  float graze = max(abs(v.y) / dist, 0.03);
  vec2 away = length(v.xz) > 1e-3 ? normalize(v.xz) : vec2(0.0, 1.0);
  float s = dist * uGridAngle;
  return vec4(away, s * uGridAspect, s / graze);
}

// For swash on the beach: the dominant partition's bore timing and set size.
// Phase is extended a little inland by the bake, so it is the shoreline's phase.
vec2 swashPhase(vec2 uv) {
  vec4 sw = uSwell[0];
  if (sw.w < 0.5) return vec2(0.5, 0.0);
  vec4 f = waveTexel(uWave0, uv, uWaveOff[0]);
  vec2 off = uSwellDir[0];
  vec2 xz = uv * uExtent;
  float side = dot(xz, vec2(-off.y, off.x)) * (sw.z * sw.z / 9.81);
  float th1 = f.x * (1.0 - SPREAD_K) - side * SPREAD_DIR - uPhase[0];
  float th2 = f.x * (1.0 + SPREAD_K) + side * SPREAD_DIR - uPhase[1];
  vec2 z = vec2(cos(th1), sin(th1)) + SET_RATIO * vec2(cos(th2), sin(th2));
  float envN = length(z) / (1.0 + SET_RATIO);
  float carrier = atan(z.y, z.x);
  return vec2(fract(carrier / TAU), envN);
}
`;

// --- terrain -------------------------------------------------------------
// Explore mode: a window tile that just loaded grows out of the horizon rings
// under it (as drawn, from the rings-only ground map) as it dissolves in,
// rather than jumping to its sharper heights.
const TERRAIN_MORPH = /* glsl */ `${GDRAW_GLSL}${RING_MAP_GLSL}
// What the rings draw here (the rings-only ground map), else no morph.
float underElev(vec2 xz, float own) { return mapRings(xz, own); }
float tileFadeAt(vec2 uv) {
  ivec2 t = clamp(ivec2(floor(uv * 3.0)), ivec2(0), ivec2(2));
  return uTileFade[t.y * 3 + t.x];
}
`;

// The ground's haze per vertex (#54): applyFog(col, pos) is col * vFogT + vFogA
// for a given pos, and varies slowly across the ground's small triangles, so
// the fragment shader only does a multiply-add. Per pixel it cost about a
// seventh of a Retina frame over a town.
const FOG_VARYING_VS = /* glsl */ `
out vec3 vFogA;
out vec3 vFogT;
void fogTerms(vec3 pos) {
  float f = 0.0;
  if (uEdgeFade > 0.0) {
    float e = min(min(pos.x, uExtent.x - pos.x), min(pos.z, uExtent.y - pos.z));
    f = 1.0 - smoothstep(0.0, uEdgeFade, e);
  }
  vFogA = aerialPerspective(vec3(0.0), pos, f);
  vFogT = aerialPerspective(vec3(1.0), pos, f) - vFogA;
}
`;

// clip: one level of the explore-mode LOD (see clipmap.ts) instead of the full grid.
const terrainVS = (height: boolean, clip = false) => /* glsl */ `${COMMON}${TERRAIN_MORPH}${clip ? CLIP_GLSL : ''}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uLevel;
uniform float uRise;
uniform float uWaterEdge;
out vec2 vUV;
out vec3 vPos;
out float vH;
${height ? '' : FOG_VARYING_VS}
void main() {
  ${clip
    ? 'vec2 t = lodPoint(aUV); float e = lodVertexHeight(uLod, t); vec2 uvT = t / vec2(uSize - 1);'
    : 'float e = elevAt(ivec2(round(aUV * vec2(uSize - 1)))); vec2 uvT = aUV;'}
  e = shoreElev(e, clamp(uvT, 0.0, 1.0), uLevel);
  vec2 xz = uvT * uExtent;
  float k = smoothstep(0.0, 1.0, tileFadeAt(clamp(uvT, 0.0, 1.0)));
  if (uRise < 0.0 && uWaterEdge > 0.0 && e < 1.5) {
    vec2 edge = min(xz, uExtent - xz);
    k *= smoothstep(0.0, ${BED_EDGE_M.toFixed(1)}, min(edge.x, edge.y));
  }
  if (k < 1.0) e = mix(underElev(xz, e), e, k);
  vec3 pos = vec3(xz.x, e * uExag, xz.y);
  vUV = uvT;
  vPos = pos;
  vH = e;
  ${height ? 'gl_Position = mapClip(xz);' : 'gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);\n  fogTerms(pos);'}
}`;
export const TERRAIN_VS = terrainVS(false);
/** Ground-map pass for the window: its drawn height where its tile is in at all. */
export const TERRAIN_HEIGHT_VS = terrainVS(true);
export const TERRAIN_HEIGHT_FS = /* glsl */ `${COMMON}${TERRAIN_MORPH}
in vec2 vUV;
in float vH;
out highp vec4 fragColor;
void main() {
  if (tileFadeAt(vUV) <= 0.0) discard;
  fragColor = vec4(vH, 0.0, 0.0, 1.0);
}`;

// Explore-mode LOD levels: outside the window, or where a finer level draws, nothing.
const CLIP_SKIP = /* glsl */ `
bool clipSkip(vec2 uv) {
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return true;
  return lodSkip(uv * vec2(uSize - 1));
}
`;
const withClip = (fs: string) => fs.replace(/void main\(\) \{\n/, () => `${CLIP_GLSL}${CLIP_SKIP}void main() {\n  if (clipSkip(vUV)) discard;\n`);
export const TERRAIN_CLIP_VS = terrainVS(false, true);
export const TERRAIN_CLIP_HEIGHT_VS = terrainVS(true, true);
export const TERRAIN_CLIP_HEIGHT_FS = withClip(TERRAIN_HEIGHT_FS);

export const TERRAIN_FS = /* glsl */ `${COMMON}${WAVES}${CLOSEUP_GLSL}${NEAR_GROUND_GLSL}
in vec2 vUV;
in vec3 vPos;
in float vH;
in vec3 vFogA; // the haze, per vertex (FOG_VARYING_VS)
in vec3 vFogT;
uniform sampler2D uMask;
uniform sampler2D uImagery;
uniform sampler2D uLight; // r: sun visibility (soft shadow), g: ambient occlusion
uniform bool uUseImagery;
uniform bool uShowSwash;
uniform float uRunup;
uniform float uMhhw;
uniform float uBedDatum;
${BED_GLSL}
uniform sampler2D uLand; // the water map's code per grid cell (flood.ts MAP_*): 3 inland water
uniform float uHasLand;
uniform float uWaterEdge;
uniform float uSeaHide; // deeper than this (m) the bed can't be seen through the water mesh; 0: it can
uniform sampler2D uElevGrad; // ELEV_GRAD_FS, when uGradOn
uniform float uGradOn;
out highp vec4 fragColor;
const bool LAKES = true;
const bool SHORE = true;

float inlandCell(ivec2 p) { return abs(texelFetch(uLand, clamp(p, ivec2(0), uSize - 1), 0).r * 255.0 - 3.0) < 0.5 ? 1.0 : 0.0; }
// 0..1: how much of the ground here the map has as a lake or river.
float inlandAt(vec2 uv) {
  if (uHasLand < 0.5) return 0.0;
  vec2 f = clamp(uv, 0.0, 1.0) * vec2(uSize - 1);
  ivec2 i = ivec2(floor(f));
  vec2 t = fract(f);
  return mix(mix(inlandCell(i), inlandCell(i + ivec2(1, 0)), t.x), mix(inlandCell(i + ivec2(0, 1)), inlandCell(i + ivec2(1, 1)), t.x), t.y);
}

vec3 ramp(float e) {
  if (e < 0.0) return mix(vec3(0.42, 0.40, 0.33), vec3(0.18, 0.22, 0.24), clamp(-e / 15.0, 0.0, 1.0));
  if (e < 2.5) return vec3(0.80, 0.73, 0.57);
  if (e < 8.0) return mix(vec3(0.62, 0.62, 0.46), vec3(0.42, 0.50, 0.34), (e - 2.5) / 5.5);
  return mix(vec3(0.42, 0.50, 0.34), vec3(0.50, 0.47, 0.40), clamp((e - 8.0) / 60.0, 0.0, 1.0));
}

void main() {
  if (tileHidden(vUV, gl_FragCoord.xy)) discard;
  // Seabed under opaque water: never seen, so not shaded.
  if (SHORE && uSeaHide > 0.0 && vH < uLevel - uSeaHide && softElev(vUV) < uLevel - uSeaHide && texture(uMask, vUV).r > 0.99) {
    if (uWaterEdge > 0.0 && uEye.y > uLevel * uExag && !waterCovered(seaUV(vPos, uLevel))) discard;
    fragColor = vec4(0.01, 0.06, 0.1, 1.0);
    return;
  }
  float e = shoreElev(elevSmooth(vUV), vUV, uLevel);
  vec2 cell = uExtent / vec2(uSize - 1);
  vec2 g = vUV * vec2(uSize - 1);
  vec2 d;
  if (uGradOn > 0.5) d = textureLod(uElevGrad, (clamp(g, vec2(0.0), vec2(uSize - 1)) + 0.5) / vec2(uSize), 0.0).rg;
  else d = vec2(elevSmooth((g + vec2(1.0, 0.0)) / vec2(uSize - 1)) - elevSmooth((g - vec2(1.0, 0.0)) / vec2(uSize - 1)),
                elevSmooth((g + vec2(0.0, 1.0)) / vec2(uSize - 1)) - elevSmooth((g - vec2(0.0, 1.0)) / vec2(uSize - 1)));
  float dx = d.x * uExag / (2.0 * cell.x);
  float dz = d.y * uExag / (2.0 * cell.y);
  vec3 n = normalize(vec3(-dx, 1.0, -dz));
  vec2 lt = texture(uLight, vUV).rg;
  float sunVis = lt.r * sunShadow(vPos, n);
  float ao = lt.g;
  float lambert = max(dot(n, uSun), 0.0) * sunVis;
  float sky = 0.5 + 0.5 * n.y;
  float slope = 1.0 - n.y;

  vec3 albedo;
  vec3 photo = vec3(0.0);
  if (uUseImagery) {
    // The photo covers the cells' full width, the mesh their centres.
    photo = closeUp(vPos.xz, uImagery, (vUV * vec2(uSize - 1) + 0.5) / vec2(uSize));
    vec3 img = liftShadows(photo);
    if (uNearGround > 0.0 && e > uLevel) img = nearGround(img, vPos.xz + uOceanOffset, length(uEye - vPos), footAt(vPos));
    // Steep faces: imagery is smeared there, so rock instead (rockFace).
    albedo = rockFace(vPos, n, img, length(uEye - vPos));
    // Outside the aerial photo's coverage (offshore rocks) the image is black.
    albedo = mix(ramp(e), albedo, smoothstep(0.015, 0.05, max(img.r, max(img.g, img.b))));
  } else {
    albedo = ramp(e);
  }
  if (uRise < 0.0 && e < uBedDatum + 1.5) {
    float code = uHasLand > 0.5 ? texelFetch(uLand, ivec2(round(g)), 0).r * 255.0 : 0.0;
    // Avoid recolouring leveed land, inland lakes and below-sea-level basins.
    if (abs(code - 2.0) < 0.5 || (code < 0.5 && e < uBedDatum)) {
      // Colour the same blended bed as the vertices, easing from the
      // rings' ambient term to the detailed window's baked occlusion.
      vec2 edge = min(vPos.xz, uExtent - vPos.xz);
      float k = uWaterEdge > 0.0 ? smoothstep(0.0, ${BED_EDGE_M.toFixed(1)}, min(edge.x, edge.y)) : 1.0;
      float h = mix(vH, e, k);
      albedo = seaBed(uBedDatum * k - h, n, h - uLevel);
      ao = mix(0.55556, ao, k);
    }
  }
  // Wet shore. Sand the swash has just run over is soaked: dark and glossy.
  // Up to the last high tide's reach (plus a little spray) it stays damp:
  // a shade darker. Above that, dry. Heights, not the mask's cells, set the
  // edges, so the bands follow the beach's contours; a little noise keeps
  // them from looking ruled. Only shore the sea reaches (the mask), so low
  // ground behind a dune doesn't darken.
  vec2 m = SHORE ? texture(uMask, vUV).rg : vec2(0.0);
  // No photographic sea through the translucent water while the window
  // grows out of the rings. Restore the detailed bed as waves take over.
  if (uWaterEdge > 0.0 && m.r >= 0.6 && e < uLevel) {
    albedo = mix(vec3(0.01, 0.075, 0.14), albedo, waterDetail(vUV, uWaterEdge));
  }
  float rel = e - uLevel;
  float runLoc = uShowSwash ? uRunup * max(m.g * 1.8, 0.3) : 0.0;
  float shoreK = max(smoothstep(0.15, 0.35, m.r), smoothstep(0.0, 0.06, m.g));
  vec2 beach = vPos.xz + uOceanOffset;
  float ragged = 0.0;
  if (shoreK > 0.0) {
    float foot = footAt(vPos);
    ragged = (vnoise(beach * 0.3) - 0.5) * 0.3 * (1.0 - smoothstep(0.8, 2.0, foot));
    if (foot < 0.35) ragged += (vnoise(beach * 1.7) - 0.5) * 0.08 * (1.0 - smoothstep(0.14, 0.35, foot));
  }
  float hiTide = max(uMhhw - uLevel, 0.0);
  float soaked = smoothstep(runLoc * 0.85 + 0.12, runLoc * 0.3, rel + ragged) * shoreK;
  float damp = smoothstep(hiTide + runLoc * 0.5 + 0.35, hiTide * 0.4, rel + ragged * 1.5) * shoreK;
  float flatK = smoothstep(0.55, 0.2, slope); // cliffs dry quicker than they look wet
  soaked *= mix(0.6, 1.0, flatK);
  albedo *= mix(vec3(1.0), vec3(0.78, 0.8, 0.84), damp * 0.8);
  albedo *= mix(vec3(1.0), vec3(0.55, 0.57, 0.6), soaked);
  // Sky light (shadowed by valleys) plus the key light (shadowed by terrain).
  vec3 light = uAmbient * (0.55 + 0.45 * ao) * (0.65 + 0.45 * sky) + uSunColor * lambert * 0.95;
  vec3 col = albedo * light * 1.1;
  // Rain darkens the ground.
  col *= rainDarkening(step(uLevel, e));
  // Night: a faint warm glow where the imagery looks built-up (the lamps
  // themselves are real ones along the roads: detail.ts).
  if (uNight > 0.05 && uUseImagery && e > 1.0) {
    vec3 img = photo;
    float sat = max(img.r, max(img.g, img.b)) - min(img.r, min(img.g, img.b));
    float built = smoothstep(0.12, 0.05, sat) * smoothstep(0.25, 0.5, dot(img, vec3(0.33)));
    float flat_ = smoothstep(0.25, 0.05, slope);
    col += vec3(1.0, 0.7, 0.38) * 0.035 * built * flat_ * uNight;
  }

  // m.r: 1 sea now, ~0.38 intertidal (dry now, reached by the sea at MHHW), 0 never reached.
  if (m.r < 0.2 && e < uLevel) col = mix(col, vec3(0.36, 0.42, 0.52), 0.45);
  // Keep the shoreline and the flood simulation's sea mask.
  if (LAKES && m.r < 0.5 && slope < 0.3) {
    float inland = (1.0 - smoothstep(0.2, 0.5, m.r)) * (1.0 - smoothstep(0.12, 0.3, slope)) * inlandAt(vUV);
    if (inland > 0.3) col = mix(col, inlandWater(vPos, normalize(uEye - vPos), e), smoothstep(0.3, 0.7, inland));
  }
  // A film of water on soaked sand mirrors the sky and catches the sun.
  if (soaked > 0.01 && rel > -0.05 && flatK > 0.0) {
    vec3 Vw = normalize(uEye - vPos);
    vec3 nw = mix(n, vec3(0.0, 1.0, 0.0), 0.7);
    // Tiny ridges break up the reflection where the film is thin.
    float foot = footAt(vPos);
    if (foot < 0.16) {
      float detail = 1.0 - smoothstep(0.055, 0.16, foot);
      nw.xz += vnoiseSlope(beach * 3.6) * (0.04 - 0.026 * soaked) * detail;
    }
    nw = normalize(nw);
    float fw = 0.04 + 0.96 * pow(1.0 - clamp(dot(nw, Vw), 0.0, 1.0), 5.0);
    vec3 Rw = reflect(-Vw, nw);
    float sw = max(dot(Rw, uSun), 0.0);
    col = mix(col, skyColor(Rw), fw * soaked * 0.7 * flatK);
    col += uSunColor * pow(sw, 180.0) * 1.5 * soaked * flatK * sunVis * (1.0 - 0.85 * uCloud);
  }
  // Swash: each bore runs up the beach after it reaches the shore, then
  // drains. m.g is the local runup multiplier / 1.8 (exposed shore > 1),
  // so each stretch of beach gets its own reach.
  if (uShowSwash && m.g > 0.02 && uRunup > 0.0 && m.r < 0.6) {
    float runup = uRunup * max(m.g * 1.8, 0.3);
    float pres = smoothstep(0.02, 0.12, m.g);
    vec2 sp = swashPhase(vUV);
    float t = sp.x; // cycles since this wave's bore reached the shoreline
    // Fast uprush, slower backwash.
    float r = t < 0.3 ? sin(t / 0.3 * 1.5708) : cos((t - 0.3) / 0.7 * 1.5708);
    float reach = runup * r * (0.5 + 0.65 * sp.y);
    float above = step(0.0, rel);
    // Soft-edged sheet: the edge is a few cm of height, so on a gentle beach
    // it fades over metres instead of cutting a hard line.
    float sheet = smoothstep(reach + 0.05, reach - 0.08, rel) * above;
    float fw = max(0.05, runup * 0.08);
    float uprush = smoothstep(0.36, 0.26, t);
    // Leading edge: a bright, broken foam line on the way up, thinning as it
    // drains; behind it a web of bubbles (foam is a net of thin lines, not
    // blobs) that fades with distance behind the front.
    float front = exp(-pow((reach - rel) / fw, 2.0)) * mix(0.35, 0.9, uprush);
    vec2 lp = vPos.xz * 0.35 + vec2(uTime * 0.15, -uTime * 0.1);
    float web = pow(1.0 - abs(vnoise(lp) - vnoise(lp * 1.9 + 5.3 - uTime * 0.2)), 6.0);
    // Lines thinner than a pixel sparkle: average them out with distance.
    web = mix(web, 0.4, smoothstep(0.15, 0.6, length(fwidth(lp))));
    float breakUp = smoothstep(0.25, 0.7, vnoise(vPos.xz * 0.12 + vec2(uTime * 0.05, 0.0)));
    float behind = clamp((reach - rel) / max(runup * 0.6, 0.1), 0.0, 1.0);
    float bubbles = sheet * web * (1.0 - behind) * mix(0.45, 0.25, 1.0 - uprush);
    vec3 skyR = skyColor(reflect(normalize(vPos - uEye), vec3(0.0, 1.0, 0.0)));
    vec3 sheetCol = mix(col * 0.75 + vec3(0.02, 0.06, 0.07), skyR, 0.3);
    col = mix(col, sheetCol, sheet * pres * 0.6);
    vec3 foamC = vec3(0.93, 0.95, 0.96) * (uAmbient * 0.9 + uSunColor * 0.55);
    col = mix(col, foamC, clamp(front * (0.45 + 0.55 * max(web, breakUp)) + bubbles, 0.0, 1.0) * pres);
  }
  // Caustics on the seabed in shallow water.
  if (m.r > 0.6 && e < uLevel) {
    float d = uLevel - e;
    vec2 q = vPos.xz * 0.11;
    float n1 = vnoise(q + vec2(uTime * 0.31, uTime * 0.17));
    float n2 = vnoise(q * 1.37 - vec2(uTime * 0.23, -uTime * 0.29));
    float caustic = pow(1.0 - abs(n1 - n2), 10.0);
    // The lines are a few cm wide: once a pixel spans them they only sparkle.
    caustic = mix(caustic, 0.08, smoothstep(0.03, 0.15, length(fwidth(q))));
    col += vec3(0.55, 0.85, 0.80) * uSunColor * caustic * exp(-d / 2.0) * 0.22 * smoothstep(0.0, 0.3, d) * sunVis;
  }
  col += 0.23 * lightningAt(vPos.xz);
  fragColor = vec4(col * vFogT + vFogA, 1.0);
}`;

// --- water ---------------------------------------------------------------
// A projected grid: vertices are spread evenly over the screen and cast onto
// the water plane, so detail goes where the camera looks (crests and lips up
// close, cheap far away). Fragments outside the region are discarded.
// Match the surrounding ocean at the edge of loaded tiles (no edge on spot pages).
export const WATER_EDGE = /* glsl */ `
uniform float uWaterEdge;
uniform float uAerial;
float windowEdgeK(vec2 xz) {
  if (uWaterEdge <= 0.0) return 1.0;
  return waterDetail(xz / uExtent, uWaterEdge);
}
`;
export const WATER_VS = /* glsl */ `${COMMON}${WAVES}${WATER_EDGE}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 uInvViewProj;
uniform float uGridBottom; // how far down the screen the grid starts (Scene.gridBottom)
out vec2 vUV;
out vec3 vPos;
// The surface here, for the pixels between (WATER_FS).
out vec4 vTx; // tx, crest
out vec4 vTz; // tz, steep
out vec4 vSurf; // foam, surf, spray, lip
out vec2 vFine; // fine, off
void main() {
  vSurf = vec4(0.0);
  vTx = vec4(1.0, 0.0, 0.0, 0.0);
  vTz = vec4(0.0, 0.0, 1.0, 0.0);
  vFine = vec2(1.0, 0.0);
  vec2 ndc = vec2((aUV.x * 2.0 - 1.0) * 1.12, mix(-uGridBottom, 1.12, aUV.y));
  vec4 a = uInvViewProj * vec4(ndc, -1.0, 1.0);
  vec4 b = uInvViewProj * vec4(ndc, 1.0, 1.0);
  a.xyz /= a.w;
  b.xyz /= b.w;
  vec3 dir = b.xyz - a.xyz;
  float H = uLevel * uExag;
  vec3 pos;
  float t = dir.y < -1e-6 ? (H - a.y) / dir.y : -1.0;
  if (t > 0.0) pos = a.xyz + dir * t;
  else pos = vec3(a.x, H, a.z) + normalize(vec3(dir.x, 0.0, dir.z)) * 60000.0;
  vec2 d2 = pos.xz - uEye.xz;
  if (length(d2) > 60000.0) pos.xz = uEye.xz + normalize(d2) * 60000.0;
  pos.y = H;
  vec2 uv = pos.xz / uExtent;
  bool inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
  if (inside && uAerial < 1.0) {
    // The smoothed bed (see waves()): raw lidar at the waterline is speckled
    // with water-surface returns, and every depth-driven fade picked that up.
    float depth = uLevel - softElev(uv);
    if (depth > 0.0) {
      Surf s = waves(uv, pos.xz, depth, gridAt(pos));
      pos += s.disp * windowEdgeK(pos.xz);
      vTx = vec4(s.tx, s.crest);
      vTz = vec4(s.tz, s.steep);
      vSurf = vec4(s.foam, s.surf, s.spray, s.lip);
      vFine = vec2(depth < 0.5 ? 1.0 : s.fine, s.off);
    }
  }
  vUV = uv;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const WATER_FS = /* glsl */ `#define NOISE_TEX
${COMMON}${WAVES}${WATER_EDGE}
in vec2 vUV;
in vec3 vPos;
in vec4 vTx;
in vec4 vTz;
in vec4 vSurf;
in vec2 vFine;
uniform sampler2D uMask;
uniform sampler2D uLand;
uniform float uHasLand;
uniform float uChop;
uniform float uRise;
${WAKE_GLSL}
out highp vec4 fragColor;

// Mean square slope of the chop's normal tilt (vnoiseSlope * CHOP), per unit
// amplitude: E|vnoiseSlope|^2 ~ 0.30 for uniform lattice values, times CHOP^2.
const float CHOP_S2 = 0.114;
void main() {
  if (any(lessThan(vUV, vec2(0.0))) || any(greaterThan(vUV, vec2(1.0)))) discard;
  if (tileHidden(vUV, gl_FragCoord.xy)) discard;
  // While the asynchronous flood fill catches up, never draw its old
  // footprint across newly exposed terrain.
  if (uRise < 0.0 && elevSmooth(vUV) >= uLevel) discard;
  float wet = texture(uMask, vUV).r;
  if (wet < 0.6) {
    // Shifting the window clears the incoming strip of the flood mask.
    // Draw mapped, submerged ocean at the tide until the worker catches up.
    if (uRise < 0.0 || uWaterEdge <= 0.0 || uHasLand < 0.5) discard;
    ivec2 cell = ivec2(round(vUV * vec2(uSize - 1)));
    float code = texelFetch(uLand, cell, 0).r * 255.0;
    if (abs(code - 2.0) > 0.5 || elevAt(cell) >= uLevel) discard;
  }
  vec2 xz = vUV * uExtent;
  float depth = max(uLevel - softElev(vUV), 0.0);
  vec3 view = uEye - vPos;
  float dist = length(view);
  vec3 V = view / dist;
  float ek = windowEdgeK(xz);
  float aerial = max(uAerial, depth > 0.5 ? 1.0 - ek : 0.0);
  vec3 distant = vec3(0.0);
  float opacity = 1.0;
  if (aerial > 0.0) {
    float shelf = (1.0 - smoothstep(0.0, 14.0, depth)) * ek;
    distant = aerialOcean(vPos, V, uLevel, shelf);
    opacity = mix(1.0, smoothstep(0.0, 0.9, depth) * mix(0.45, 1.0, smoothstep(0.0, 4.0, depth)), ek);
    if (aerial >= 1.0) {
      fragColor = vec4(applyFog(distant + 0.17 * lightningAt(vPos.xz), vPos), opacity);
      return;
    }
  }
  // The surface is band-limited to the grid (see addSwell), so the vertices'
  // is interpolated: working it out again per pixel was the biggest cost of
  // the frame. The waterline and waves only a few cells long still are.
  Surf s;
  if (vFine.x > 0.0) {
    // Same spacing as the vertices, so shading matches the geometry.
    s = waves(vUV, xz, depth, gridAt(vec3(xz.x, uLevel * uExag, xz.y)));
  } else {
    s = Surf(vec3(0.0), vTx.xyz, vTz.xyz, vTx.w, vSurf.x, vSurf.y, vTz.w, vSurf.w, vFine.y, vSurf.z, 0.0);
  }
  vec3 n = normalize(cross(s.tz, s.tx));
  // Underside of an overturning lip: face the viewer. (Not gl_FrontFacing: the
  // screen-projected grid's winding makes every triangle back-facing, which
  // flipped all normals and, where they're flattened toward +y far off, drew
  // a sharp ring on the sea.)
  // Only the lip really shows its underside. Elsewhere a normal facing away
  // is a wave's back seen at a grazing angle, where the per-pixel slope is
  // steeper than the mesh: flipping it there turned whole strips into
  // fresnel-white sparkle. Bend it just past edge-on instead.
  float nv = dot(n, V);
  if (nv < 0.0) n = s.lip > 0.3 ? -n : normalize(n + V * (0.08 - nv));

  vec2 drift = chopTravel();
  // Fade chop once a pixel spans metres. At grazing angles a pixel's
  // footprint is long in the view direction; noise finer than that aliases
  // into streaks pointing at the eye.
  float foot = dist * uPixelAngle / max(abs(V.y), 0.04);
  // Raindrop rings (below) still go with the finest chop.
  float detailFade = 1.0 - smoothstep(0.6, 2.5, foot);
  // Each octave of chop fades by its own wavelength (~9 m and ~3.4 m) against
  // the footprint, rather than both at once: with one shared fade the ripples
  // all ended a few hundred metres out, along a line (#49). What they stop
  // drawing moves into the roughness (chopS2), so the glitter and blur carry on.
  float chop1 = 1.0 - smoothstep(1.4, 5.5, foot);
  float chop2 = 1.0 - smoothstep(0.5, 2.1, foot);
  // Offshore wind leaves the breaking faces glassy; onshore wind chops them up.
  float chopAmp = (0.08 + uChop) * (1.0 - 0.75 * clamp(s.off, 0.0, 1.0) + 1.2 * clamp(-s.off, 0.0, 1.0));
  vec2 ocean = xz + uOceanOffset;
  // Gusts pulse the wind across the water (#71): rougher chop where one runs.
  float gust;
  vec2 wind = windAt(ocean, uWind, gust);
  float speed = length(wind);
  float gale = galeAmount(speed);
  chopAmp *= 1.0 + 0.5 * gust * smoothstep(3.0, 12.0, length(uWind));
  vec2 chop = vec2(0.0);
  if (chop1 > 0.0) {
    vec2 p1 = (ocean - drift) * 0.11;
    vec2 g = vnoiseSlope(p1) * CHOP * chop1;
    if (chop2 > 0.0) {
      vec2 p2 = (ocean - drift.yx * vec2(1.0, -1.0)) * 0.29;
      g += 0.5 * vnoiseSlope(p2) * CHOP * chop2;
    }
    chop = g * chopAmp;
  }
  float chopS2 = CHOP_S2 * chopAmp * chopAmp * ((1.0 - chop1 * chop1) + 0.25 * (1.0 - chop2 * chop2));
  // Hand the chop to the shared wind spectrum as its small octaves fade.
  // Its roughness already accounts for facets facing the eye at grazing
  // angles (waterShade). Leaning the normal toward the eye too made a dark
  // band at sunset. The much longer swell can still ride underneath.
  float s2 = 0.001 + chopS2;
  if (foot > 0.5) {
    vec4 water = farWater(ocean, foot, wind);
    float k = smoothstep(0.5, 5.5, foot);
    chop = mix(chop, water.xz / water.y, k);
    s2 = mix(s2, water.w, k);
    n = mix(n, vec3(0.0, 1.0, 0.0), smoothstep(6.0, 40.0, foot));
  }
  n = normalize(n + vec3(chop.x, 0.0, chop.y));
  // Raindrop rings.
  if (uRain > 0.02 && detailFade > 0.0) {
    vec2 rc = xz / 1.6;
    vec2 id = floor(rc);
    float ph = fract(uTime * 1.2 + hash(id));
    vec2 rel = fract(rc) - 0.5 - (vec2(hash(id + 1.7), hash(id + 4.2)) - 0.5) * 0.4;
    float rr = length(rel);
    float ring = sin((rr - ph * 0.5) * 40.0) * smoothstep(0.08, 0.0, abs(rr - ph * 0.5)) * (1.0 - ph);
    n = normalize(n + vec3(rel / max(rr, 1e-3), 0.0).xzy * ring * 0.5 * uRain * detailFade * step(hash(id + 9.0), uRain));
  }

  vec3 deep = vec3(0.01, 0.075, 0.14);
  vec3 shallow = vec3(0.04, 0.42, 0.42);
  vec3 body = mix(shallow, deep, smoothstep(0.5, 14.0, depth));
  float ndl = max(dot(n, uSun), 0.0);
  body *= uAmbient * 1.1 + uSunColor * (0.35 + 0.55 * ndl);
  float crest = clamp(s.crest * 0.5 + 0.5, 0.0, 1.0);
  // Strong crest tint helps read the surf, but paints parallel stripes
  // across open water from above. Let slope and glitter carry distant swell.
  float tint = 1.0 - smoothstep(80.0, 650.0, dist) * smoothstep(8.0, 20.0, depth);
  body *= 1.0 + tint * 0.8 * (crest - 0.5);
  body += vec3(0.03, 0.08, 0.12) * uNight * (0.4 + 1.2 * crest); // keep the swell readable at night
  float through = pow(max(dot(-V, uSun) * 0.5 + 0.5, 0.0), 2.0);
  // Light through thin water: crests and the curling lip glow green-blue.
  body += vec3(0.05, 0.45, 0.38) * (uSunColor + uAmbient * 0.5) * (tint * pow(crest, 3.0) * (0.25 + 0.75 * through) * (0.3 + s.surf) + s.lip * 0.6);

  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
  vec3 col = waterShade(body, n, V, s2, vPos, foot, uLevel);
  // Cat's paws: a gust's patch reads darker than the water around it.
  col *= 1.0 - 0.12 * gust * (1.0 - 0.5 * smoothstep(6.0, 18.0, speed)) * smoothstep(1.5, 4.0, speed);

  // Skip procedural foam only when every source is zero. With no surf
  // the shoreline lace reaches 15 cm and whitecaps start at steepness 0.075.
  float foam = 0.0, veil = 0.0;
  float windCaps = smoothstep(6.0, 15.0, speed);
  if (s.foam > 0.0 || s.surf > 0.0 || s.spray > 0.0 || s.steep > 0.075 ||
      depth < 0.15 || gale > 0.0 || (windCaps > 0.0 && crest > 0.3)) {
    float nz = fbmAA(xz * 0.045 + vec2(uTime * 0.05, -uTime * 0.03), foot * 0.045);
    float fine = fbmAA(xz * 0.17 - vec2(uTime * 0.11, uTime * 0.07), foot * 0.17);
    float nzN = smoothstep(0.3, 0.64, nz);
    float fineN = mix(0.5, smoothstep(0.3, 0.64, fine), 1.0 - smoothstep(1.5, 5.0, foot));
    // Broken water: solid white on the bore and lip, torn into streaks as it
    // trails off; between bores the surf zone keeps a lacework of old foam.
    float tex = 0.6 * fineN + 0.4 * nzN;
    // Foam is a net of thin bubble lines: a ridged pattern (where two drifting
    // noises cross) rather than thresholded blobs. Far off, where a pixel
    // spans the net, it averages to a uniform grey-white.
    vec2 fq = (xz - drift) * 0.22;
    float web = 0.45; // its lines are ~0.3 m: gone before they alias
    if (foot < 1.0) web = mix(pow(1.0 - abs(vnoise(fq) - vnoise(fq * 1.7 + vec2(4.1, 1.3) - drift.yx * 0.16)), 5.0), web, smoothstep(0.2, 1.0, foot));
    float body_ = smoothstep(0.2, 0.65, s.foam * (0.55 + 0.6 * tex));
    float solid = smoothstep(0.55, 0.95, s.foam);
    float whitewater = body_ * mix(0.25 + 0.75 * web, 1.0, solid);
    float scum = s.surf * web * smoothstep(0.3, 0.7, 0.6 * fine + 0.4 * nz) * 0.6;
    // Wind whitecaps: small streaks drawn out downwind on the crests (a few
    // percent of the sea in a strong breeze), not blotches; far off, a faint whitening.
    vec2 wd = speed > 0.1 ? wind / speed : vec2(1.0, 0.0);
    vec2 wq = vec2(dot(xz, wd), dot(xz, vec2(-wd.y, wd.x)));
    float capN = 0.5;
    if (windCaps > 0.0 && foot < 4.0) capN = mix(0.6 * vnoise(wq * vec2(0.22, 0.65) - vec2(uTime * 0.5, 0.0)) + 0.4 * vnoise(wq * vec2(0.55, 1.5) + vec2(3.1, 7.7)), 0.5, smoothstep(1.0, 4.0, foot));
    // In a gale they're more and bigger, breaking further down the crests.
    float windCap = windCaps * smoothstep(0.3 - 0.2 * gale, 0.9 - 0.3 * gale, crest) * smoothstep(0.8 - 0.08 * windCaps - 0.06 * gale, 0.92 - 0.03 * gale, capN) * (1.0 - smoothstep(1.0, 4.0, foot));
    // Further off, scattered caps at the wind's cover (they flare in gusts).
    windCap = max(windCap, capDots(ocean, uWind, foot) * (0.8 + 0.4 * gust) * smoothstep(0.7, 2.0, foot));
    // Gale streaks: bands of old foam laid down the wind, all over the sea.
    float streaks = galeStreaks(ocean, uWind, foot) * (0.75 + 0.25 * web / 0.45);
    float whitecap = max(smoothstep(0.075, 0.11, s.steep) * smoothstep(0.7, 0.95, fineN), windCap) * 0.85;
    float shore = 1.0 - smoothstep(0.0, 0.15 + 0.6 * s.surf, depth);
    float lace = shore * smoothstep(0.35, 0.6, fine + 0.25 * sin(uTime * 1.3 + xz.x * 0.05));
    col = mix(col, col * 0.8 + vec3(0.06, 0.14, 0.14), s.surf * 0.5); // aerated, churned water
    foam = clamp(max(max(whitewater, scum), max(max(whitecap, streaks), lace)), 0.0, 1.0);
    vec3 foamCol = vec3(0.95, 0.97, 0.98) * (uAmbient * 0.95 + uSunColor * (0.5 + 0.45 * ndl)) + vec3(0.04, 0.06, 0.07) * crest;
    col = mix(col, foamCol, foam);
    // Offshore spray: a thin, streaky veil trailing the lips downwind.
    if (s.spray > 0.0) veil = s.spray * smoothstep(0.25, 0.75, 0.6 * fine + 0.5 * vnoise(xz * 0.6 + uWind * uTime * 0.25)) * 0.7;
    // Spindrift: spray torn off the crests in a gale, racing downwind.
    if (gale > 0.0 && foot < 30.0) {
      vec2 sq = vec2(dot(ocean, wd), dot(ocean, vec2(-wd.y, wd.x))) - vec2(20.0 * uWaterTravel.z, 0.0);
      float drift_ = mix(vnoise(sq / vec2(9.0, 0.9)), 0.5, smoothstep(0.4, 1.5, foot));
      float drift2 = vnoise(sq / vec2(30.0, 6.0) + 2.3);
      float sd = gale * smoothstep(0.45 - 0.15 * gust, 0.85, crest) * smoothstep(0.35, 0.75, 0.55 * drift_ + 0.45 * drift2);
      veil = max(veil, sd * (0.55 + 0.25 * gust) * (1.0 - smoothstep(10.0, 30.0, foot)));
    }
    col = mix(col, foamCol * 1.05, veil);
  }

  if (uWakeCount > 0) {
    float wake = vesselFoam(vPos.xz, foot);
    col = mix(col, vec3(0.87, 0.96, 0.98) * (uAmbient + 0.9 * uSunColor), wake);
    foam = max(foam, wake);
  }
  float alpha = mix(0.45, 1.0, smoothstep(0.0, 4.0, depth));
  alpha = max(alpha, max(max(foam, veil), fres * 0.9));
  // Feather the waterline: where the surface (wave included) is only a film
  // over the ground, fade out instead of ending in a hard, z-fighting edge
  // (speckle and a sawtooth along rocks). The fade is wide because the
  // terrain mesh is coarser than these heights out at a distance: where the
  // flat sea plane meets its triangles, that line is a sawtooth too.
  // The swash on the terrain carries on from here.
  float film = vPos.y / uExag - softElev(vUV);
  alpha *= smoothstep(0.0, 0.9, film);
  col = mix(col, distant, aerial);
  alpha = mix(alpha, opacity, aerial);
  fragColor = vec4(applyFog(col + 0.17 * lightningAt(vPos.xz), vPos), alpha);
}`;

// --- smoothed elevation (for the waves) ------------------------------------
// One pass into a float target the size of the elevation grid whenever the
// heights change: a 7x7 tent over ~±8 m. Land is clamped to just above the
// sea first so a cliff doesn't make the water at its foot read shallow.
export const SOFT_ELEV_VS = /* glsl */ `
precision highp float;
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;
/** The elevation's central differences per texel (x, z), for the ground's
 *  normals: bilinear samples of them equal the differences of bilinear height
 *  samples one texel either side, in one texture read instead of four (#54). */
export const ELEV_GRAD_FS = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uElev;
uniform ivec2 uSize;
out highp vec4 fragColor;
${HEIGHT_EASE_GLSL}
float h(ivec2 p) { return texelFetch(uElev, clamp(p, ivec2(0), uSize - 1), 0).r + easeAt(p); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  fragColor = vec4(h(p + ivec2(1, 0)) - h(p - ivec2(1, 0)), h(p + ivec2(0, 1)) - h(p - ivec2(0, 1)), 0.0, 1.0);
}`;
export const SOFT_ELEV_FS = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uElev;
uniform ivec2 uSize;
uniform vec2 uExtent;
uniform float uLevel;
uniform int uTapStep; // 1: all 7×7 taps; 2: every other one (while the heights ease)
out highp vec4 fragColor;
${HEIGHT_EASE_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 cell = uExtent / vec2(uSize - 1);
  vec2 st = max(vec2(1.0), 2.7 / cell); // tap spacing in cells (~2.7 m)
  float s = 0.0, w = 0.0;
  for (int j = -3; j <= 3; j += uTapStep)
    for (int i = -3; i <= 3; i += uTapStep) {
      ivec2 q = clamp(p + ivec2(round(vec2(i, j) * st)), ivec2(0), uSize - 1);
      float k = (4.0 - abs(float(i))) * (4.0 - abs(float(j)));
      s += min(texelFetch(uElev, q, 0).r + easeAt(q), uLevel + 1.5) * k;
      w += k;
    }
  fragColor = vec4(s / w, 0.0, 0.0, 1.0);
}`;

// --- cut-away walls --------------------------------------------------------
// The region is drawn as a block: earth walls on all four sides, and a
// see-through water wall wherever the sea meets the edge, showing the depth.
const WALL_VS_HEAD = /* glsl */ `
in vec2 aUV;      // position along the region boundary
in float aBottom; // 0 top vertex, 1 bottom vertex
in vec3 aNormal;  // outward
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uBase;
out vec3 vPos;
out vec3 vNormal;
out float vTop;
out float vElev;
`;

export const EARTH_VS = /* glsl */ `${COMMON}${WALL_VS_HEAD}
void main() {
  float e = elevSmooth(aUV);
  float top = e * uExag;
  vec3 pos = vec3(aUV.x * uExtent.x, mix(top, uBase, aBottom), aUV.y * uExtent.y);
  vPos = pos;
  vNormal = aNormal;
  vTop = top;
  vElev = e;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const EARTH_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vNormal;
in float vTop;
in float vElev;
out highp vec4 fragColor;
void main() {
  float below = (vTop - vPos.y) / uExag; // metres below the surface
  float n = vnoise(vec2(vPos.x + vPos.z, vPos.y * 3.0) * 0.08);
  float band = 0.5 + 0.5 * sin(vPos.y / uExag * 0.9 + n * 2.5);
  vec3 rock = mix(vec3(0.30, 0.25, 0.20), vec3(0.42, 0.36, 0.29), band);
  vec3 sand = vec3(0.62, 0.55, 0.42);
  vec3 col = mix(rock, sand, smoothstep(-1.0, 3.0, -abs(vElev) + 3.0) * smoothstep(6.0, 0.0, below) * 0.6);
  col = mix(vec3(0.20, 0.17, 0.12), col, smoothstep(0.0, 1.2, below)); // topsoil lip
  col *= mix(1.0, 0.55, smoothstep(0.0, 60.0, below));                 // darker with depth
  vec3 l = uAmbient * 0.9 + uSunColor * 0.7 * max(dot(vNormal, uSun), 0.0);
  fragColor = vec4(applyFog(col * l * 1.2, vPos), 1.0);
}`;

export const SEA_WALL_VS = /* glsl */ `${COMMON}${WAVES}${WALL_VS_HEAD}
void main() {
  float e = elevSmooth(aUV);
  float floorY = e * uExag;
  float surf = uLevel * uExag;
  if (uLevel > e && aBottom < 0.5) surf += waves(aUV, aUV * uExtent, uLevel - e, vec4(0.0, 1.0, 4.0, 4.0)).disp.y;
  float top = max(surf, floorY);
  vec3 pos = vec3(aUV.x * uExtent.x, aBottom > 0.5 ? floorY : top, aUV.y * uExtent.y);
  vPos = pos;
  vNormal = aNormal;
  vTop = top;
  vElev = e;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const SEA_WALL_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vNormal;
in float vTop;
in float vElev;
uniform float uLevel;
out highp vec4 fragColor;
void main() {
  if (vTop - vPos.y < 0.01 && vElev >= uLevel) discard;
  float below = (vTop - vPos.y) / uExag;
  vec3 col = mix(vec3(0.10, 0.46, 0.50), vec3(0.01, 0.06, 0.12), smoothstep(0.0, 18.0, below));
  float rays = vnoise(vec2((vPos.x + vPos.z) * 0.02 + uTime * 0.05, 0.0)) * smoothstep(25.0, 0.0, below);
  col += vec3(0.08, 0.20, 0.20) * rays * 0.6;
  col = mix(col, vec3(0.85, 0.95, 0.97), smoothstep(0.6, 0.0, below) * 0.5); // bright surface line
  col *= uAmbient * 1.2 + uSunColor * 0.5;
  fragColor = vec4(applyFog(col, vPos), 0.82);
}`;

// --- rain -------------------------------------------------------------------
// Screen-space streaks, slanted by the wind, over everything.
export const RAIN_VS = /* glsl */ `
precision highp float;
in vec2 aUV;
out vec2 vUV;
void main() {
  vUV = aUV;
  gl_Position = vec4(aUV * 2.0 - 1.0, 0.0, 1.0);
}`;

export const RAIN_FS = /* glsl */ `
precision highp float;
in vec2 vUV;
uniform float uRain;
uniform float uTime;
uniform vec2 uWindScreen; // slant
uniform vec2 uResolution;
uniform vec3 uAmbient;
out highp vec4 fragColor;
float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  if (uRain < 0.01) discard;
  vec2 px = vUV * uResolution;
  float a = 0.0;
  for (int layer = 0; layer < 3; layer++) {
    float s = 1.0 + float(layer) * 0.7;
    vec2 p = px / vec2(6.0 * s, 70.0 * s);
    p.x += p.y * uWindScreen.x * 0.15;
    p.y += uTime * (9.0 - float(layer) * 2.0);
    vec2 id = floor(p);
    float r = h(id + float(layer) * 13.0);
    vec2 f = fract(p);
    float streak = smoothstep(0.08, 0.0, abs(f.x - 0.5)) * smoothstep(0.0, 0.25, f.y) * smoothstep(1.0, 0.6, f.y);
    a += streak * step(1.0 - uRain * 0.5, r) * (0.5 - float(layer) * 0.12);
  }
  fragColor = vec4(mix(vec3(0.75, 0.8, 0.85), uAmbient * 2.0, 0.4), clamp(a, 0.0, 0.5) * uRain);
}`;

// Wave focus: glowing dots along the waterline, coloured by breaking height
// on the same scale as the national surf map.
export const FOCUS_VS = /* glsl */ `${COMMON}
in vec2 aUV;
in float aH;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uLevel;
out float vH;
out vec3 vPos;
void main() {
  float e = elevSmooth(aUV);
  vec3 pos = vec3(aUV.x * uExtent.x, (max(e, uLevel) + 0.8) * uExag, aUV.y * uExtent.y);
  vPos = pos;
  vH = aH;
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(12.0 / (-mv.z * uPixelAngle), 2.0, 10.0);
}`;

export const FOCUS_FS = /* glsl */ `${COMMON}
in float vH;
in vec3 vPos;
out vec4 outColor;
vec3 ramp(float ft) {
  vec3 c = mix(vec3(0.18, 0.44, 0.56), vec3(0.18, 0.65, 0.63), smoothstep(1.0, 2.0, ft));
  c = mix(c, vec3(0.48, 0.83, 0.54), smoothstep(2.0, 4.0, ft));
  c = mix(c, vec3(0.95, 0.84, 0.29), smoothstep(4.0, 6.0, ft));
  c = mix(c, vec3(0.95, 0.57, 0.22), smoothstep(6.0, 10.0, ft));
  c = mix(c, vec3(0.89, 0.28, 0.25), smoothstep(10.0, 15.0, ft));
  return mix(c, vec3(0.75, 0.25, 0.75), smoothstep(15.0, 25.0, ft));
}
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = dot(p, p);
  if (r > 1.0) discard;
  vec3 col = ramp(vH / 0.3048) * (1.15 + 0.35 * uNight);
  float a = smoothstep(1.0, 0.25, r) * 0.9;
  outColor = vec4(applyFog(col, vPos), a);
}`;

export const TERRAIN_CLIP_FS = withClip(TERRAIN_FS);
/** For blocks with no lake or river (lakeCells.ts): that code costs every pixel, used or not. */
export const TERRAIN_CLIP_DRY_FS = TERRAIN_CLIP_FS.replace('const bool LAKES = true;', 'const bool LAKES = false;');

/** Both flood channels are zero throughout the filtered block. Keep
 * elevation-dependent effects, including low ground behind a berm. */
export const TERRAIN_CLIP_UPLAND_FS = TERRAIN_CLIP_DRY_FS.replace('const bool SHORE = true;', 'const bool SHORE = false;');
