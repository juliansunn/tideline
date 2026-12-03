// Moon phase from the mean synodic month. Good to a few hours, plenty for a label and for spring/neap context.

const SYNODIC = 29.530588853;
const NEW_MOON_2000 = Date.UTC(2000, 0, 6, 18, 14) / 1000;

/** 0 = new, 0.5 = full. */
export function moonPhase(unixSeconds: number): number {
  const days = (unixSeconds - NEW_MOON_2000) / 86400;
  return (((days / SYNODIC) % 1) + 1) % 1;
}

export function moonName(phase: number): string {
  const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
  return names[Math.round(phase * 8) % 8];
}

/** Spring tides follow new and full moons; neaps follow the quarters. */
export function tideCycle(phase: number): 'spring' | 'neap' | null {
  const d = Math.min(phase % 0.5, 0.5 - (phase % 0.5)); // distance to new/full, in cycles
  if (d < 0.07) return 'spring';
  if (Math.abs(d - 0.25) < 0.07) return 'neap';
  return null;
}
