import { useEffect } from 'react';
import type { Aircraft } from '@/sim/aircraft';
import type { Engine } from '@/sim/engine';
import { sunPosition } from '@/sim/sky';

/** Sun height (degrees) that's bright enough to play in. */
const BRIGHT = 12;

/** The nearest bright moment: now if it's day, else when the sun is highest within half a day. */
function daylight(t: number, lat: number, lon: number) {
  const alt = (at: number) => sunPosition(at, lat, lon).alt;
  if (alt(t) >= BRIGHT) return t;
  let best = t;
  for (let h = -12; h <= 12; h += 0.5) if (alt(t + h * 3600) > alt(best)) best = t + h * 3600;
  return best;
}

/** A sunny day to play in, and afterwards the time, weather, ride and view there were. */
export function usePlayWorld(engineRef: { current: Engine | null }, plane: Aircraft, where: () => [number, number]) {
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const was = { t: engine.t, mode: engine.mode, weather: engine.sim.weather, craft: plane.craft, view: plane.view };
    engine.setTime(daylight(engine.t, ...where()));
    engine.setSimWeather({ cloud: 0.15, rainMm: 0, windMs: 3, visKm: 40 });
    plane.view = 'chase';
    return () => {
      if (engineRef.current !== engine) return; // the world has gone
      plane.setCraft(was.craft);
      plane.view = was.view;
      engine.setSim({ weather: was.weather });
      if (was.mode === 'live') engine.goLive();
      else {
        engine.setTime(was.t);
        if (was.mode === 'playing') engine.togglePlay();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
