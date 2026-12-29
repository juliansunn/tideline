// The ground at street level. The aerial photo is ~0.5 m a pixel: from the air
// it's sharp, standing on it it's a smear, with the shade and glare of the day
// it was flown baked in. Near a car or boat the photo only says what the ground
// is (its hue: grass, dry grass or soil, sand, paving) and its broad colour;
// the grain, and a crisp edge between one kind and the next, are made here.
// The terrain shader and the grass standing on it (groundCover.ts) share this,
// so blades match the ground at their feet.

/** Full strength to here (m), gone by there. */
const FULL = 150, GONE = 600;

/** GLSL (after COMMON): nearGround(photo colour, stable world metres, distance, metres per pixel). */
export const NEAR_GROUND_GLSL = /* glsl */ `
uniform float uNearGround; // 0 from the air .. 1 on the street
// x grass, y dry grass and soil, z sand, w paving: shares, with an edge a few cm wide where the photo's is a metre.
vec4 groundKind(vec3 c, float ragged) {
  float s = max(c.r + c.g + c.b, 0.05), L = dot(c, vec3(0.299, 0.587, 0.114));
  float green = (2.0 * c.g - c.r - c.b) / s, warm = (c.r - c.b) / s;
  float grass = smoothstep(0.038, 0.052, green + 0.018 * smoothstep(0.34, 0.2, L) + ragged * 0.05) * smoothstep(0.02, 0.05, L);
  float sand = smoothstep(0.034, 0.043, warm + ragged * 0.004) * smoothstep(0.58, 0.64, L);
  float dry = smoothstep(0.06, 0.085, warm + ragged * 0.05) * smoothstep(0.075, 0.05, (c.r - c.g) / s); // (redder than that is a roof or a brick yard)
  sand *= 1.0 - grass;
  dry *= (1.0 - grass) * (1.0 - sand);
  return vec4(grass, dry, sand, 1.0 - grass - dry - sand);
}
// Noise about 0, gone before it is finer than a pixel. f: cells per metre.
float groundGrain(vec2 p, float f, float px) {
  float k = 1.0 - smoothstep(0.22, 0.6, px * f);
  return k <= 0.0 ? 0.0 : (vnoise(p * f) - 0.5) * k;
}
vec3 nearGround(vec3 photo, vec2 p, float dist, float px) {
  float k = uNearGround * (1.0 - smoothstep(${FULL.toFixed(1)}, ${GONE.toFixed(1)}, dist));
  if (k <= 0.0) return photo;
  // Two lattices at odd angles: one alone shows its weave.
  vec2 q = mat2(0.83, 0.56, -0.56, 0.83) * p, r = mat2(0.29, -0.96, 0.96, 0.29) * p;
  float broad = groundGrain(p, 0.13, px), patchy = groundGrain(q, 0.9, px), clump = groundGrain(r, 3.7, px);
  float fine = groundGrain(q, 13.0, px), grit = groundGrain(r, 47.0, px);
  vec4 kind = groundKind(photo, patchy * 0.5 + clump * 0.7 + fine * 0.3);
  float L = max(dot(photo, vec3(0.299, 0.587, 0.114)), 0.02);
  vec3 hue = photo / L;
  // The photo's own shade and glare towards a middling tone: the sim lights it.
  float turf = clamp(mix(0.34, L, 0.45), 0.24, 0.5);
  vec3 grass = turf * mix(hue, vec3(0.98, 1.12, 0.52), 0.6);
  grass = mix(grass, grass * vec3(1.2, 1.03, 0.85), 0.8 * smoothstep(0.0, 0.5, broad + 0.7 * patchy)); // drier here and there
  grass *= 1.0 + 0.3 * patchy + 0.55 * clump + 0.7 * fine + 0.5 * grit;
  vec3 dry = clamp(mix(0.42, L, 0.6), 0.28, 0.62) * mix(hue, vec3(1.15, 0.99, 0.7), 0.4);
  dry *= 1.0 + 0.25 * patchy + 0.35 * clump + 0.4 * fine + 0.5 * grit;
  vec3 sand = (0.5 + 0.16 * smoothstep(0.5, 0.85, L)) * mix(hue, vec3(1.16, 1.0, 0.74), 0.7);
  sand *= 1.0 + 0.08 * patchy + 0.13 * clump + 0.1 * fine + 0.24 * grit;
  float slab = 0.43 + 0.13 * smoothstep(0.35, 0.85, L) - 0.07 * smoothstep(0.4, 0.15, L); // the blotches are shade and glare more than colour
  vec3 paved = slab * mix(min(hue, vec3(1.25)), vec3(1.03, 1.0, 0.95), 0.8 + 0.2 * smoothstep(0.36, 0.16, L)); // shade is blue
  paved *= 1.0 + 0.1 * broad + 0.12 * patchy + 0.12 * clump + 0.12 * fine + 0.35 * grit;
  if (px < 0.12) {
    float ridge = abs(vnoise(q * 0.31 + 4.0) + 0.17 * vnoise(q * 1.6) + 0.05 * vnoise(q * 7.0) - 0.61);
    paved *= 1.0 - 0.28 * (1.0 - smoothstep(0.003, 0.007 + px * 0.3, ridge)) * (1.0 - smoothstep(0.04, 0.12, px));
  }
  return mix(photo, max(grass * kind.x + dry * kind.y + sand * kind.z + paved * kind.w, 0.0), k);
}
`;
