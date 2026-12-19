/** Metres per CSS pixel at the closest canopy. Keep a height margin for
 * crowns and for peaks missed by the tile's sparse elevation probes. */
export function treeFootprint(horizontal: number, above: number, pixelAngle: number) {
  return Math.hypot(horizontal, Math.max(0, above - 40)) * pixelAngle;
}

/** The simpler model retains all three lobes or tiers. Switch when a
 * metre of crown detail is subpixel, with hysteresis for hovering. */
export function coarseTrees(footprint: number, wasCoarse: boolean) {
  return footprint > (wasCoarse ? 0.82 : 1);
}
