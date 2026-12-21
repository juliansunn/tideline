// Typical routes of big ships: the charted shipping lanes and channels (the
// San Francisco Traffic Separation Scheme's approaches, the Main Ship
// Channel over the bar, the Golden Gate and the bay to Oakland's and
// Richmond's terminals; the Los Angeles/Long Beach approaches from the
// Santa Barbara Channel and the south to Angels Gate and Queens Gate; San
// Diego's channel past Point Loma to the Tenth Avenue terminal; the Strait of
// Juan de Fuca, Admiralty Inlet and Puget Sound to Seattle, Tacoma and
// Everett), drawn approximately from the NOAA chart, with a typical day's
// transits. Not live (live ships come from AIS: traffic.ts).
// scripts/build-harbour-traffic.ts checks each lane stays on the water.
// lon, lat pairs from sea to berth (inbound order).

export type ShipLane = { id: string; region: string; ll: number[]; perDay: number; type: 'container' | 'tanker'; length: [number, number] };

const BAR = [-122.7, 37.762, -122.62, 37.776, -122.55, 37.795, -122.505, 37.806, -122.478, 37.8105];
const WEST = [-123.1, 37.7, -122.85, 37.74];
const NORTH = [-122.98, 37.98, -122.85, 37.86, -122.74, 37.785];
const SOUTH = [-122.84, 37.45, -122.78, 37.62, -122.73, 37.745];
const TO_OAKLAND = [-122.45, 37.812, -122.415, 37.8115, -122.395, 37.806, -122.379, 37.797, -122.36, 37.8, -122.338, 37.806, -122.322, 37.811];
// Los Angeles / Long Beach: in from the Santa Barbara Channel or the south to the precautionary area, then a gate.
const LA_WEST = [-119.3, 34.08, -118.95, 33.88, -118.6, 33.72, -118.35, 33.655];
const LA_SOUTH = [-117.9, 33.35, -118.1, 33.55, -118.2, 33.63];
const TO_LA = [-118.24, 33.665, -118.251, 33.7, -118.256, 33.709, -118.263, 33.716, -118.265, 33.727];
const TO_LB = [-118.2, 33.665, -118.186, 33.7, -118.185, 33.72, -118.183, 33.734];
// San Diego: in past Point Loma and Ballast Point, round North Island to the Tenth Avenue Marine Terminal.
const SD = [-117.35, 32.55, -117.255, 32.64, -117.232, 32.665, -117.23, 32.683, -117.233, 32.692, -117.231, 32.703, -117.222, 32.714, -117.21, 32.719, -117.19, 32.718, -117.181, 32.71, -117.175, 32.703, -117.163, 32.698, -117.156, 32.694];
// Puget Sound: in the Strait of Juan de Fuca, down Admiralty Inlet, then to Elliott Bay, Commencement Bay or Port Gardner.
const JUAN_DE_FUCA = [-123.4, 48.25, -123.0, 48.22, -122.85, 48.2, -122.72, 48.15, -122.66, 48.11, -122.64, 48.05, -122.62, 48.0, -122.53, 47.935, -122.49, 47.9, -122.46, 47.84, -122.44, 47.8];
const TO_SEATTLE = [-122.45, 47.7, -122.46, 47.66, -122.42, 47.615, -122.37, 47.595];
const TO_TACOMA = [-122.45, 47.7, -122.44, 47.6, -122.44, 47.57, -122.42, 47.5, -122.4, 47.44, -122.36, 47.39, -122.38, 47.35, -122.43, 47.325, -122.45, 47.3, -122.435, 47.278, -122.43, 47.274];
const TO_EVERETT = [-122.34, 47.89, -122.33, 47.94, -122.29, 47.97, -122.225, 47.98];
const TO_RICHMOND = [-122.45, 37.818, -122.437, 37.826, -122.4, 37.85, -122.392, 37.885, -122.405, 37.912, -122.409, 37.918];

export const SHIP_LANES: ShipLane[] = [
  { id: 'sf-west-oakland', region: 'sfbay', ll: [...WEST, ...BAR, ...TO_OAKLAND], perDay: 4, type: 'container', length: [200, 340] },
  { id: 'sf-north-oakland', region: 'sfbay', ll: [...NORTH, ...BAR, ...TO_OAKLAND], perDay: 1.5, type: 'container', length: [180, 300] },
  { id: 'sf-south-oakland', region: 'sfbay', ll: [...SOUTH, ...BAR, ...TO_OAKLAND], perDay: 1.5, type: 'container', length: [180, 300] },
  { id: 'sf-west-richmond', region: 'sfbay', ll: [...WEST, ...BAR, ...TO_RICHMOND], perDay: 1.2, type: 'tanker', length: [180, 250] },
  { id: 'sf-north-richmond', region: 'sfbay', ll: [...NORTH, ...BAR, ...TO_RICHMOND], perDay: 0.8, type: 'tanker', length: [150, 230] },
  { id: 'la-west-la', region: 'lalb', ll: [...LA_WEST, ...TO_LA], perDay: 3, type: 'container', length: [200, 400] },
  { id: 'la-south-la', region: 'lalb', ll: [...LA_SOUTH, ...TO_LA], perDay: 2, type: 'container', length: [200, 400] },
  { id: 'la-west-lb', region: 'lalb', ll: [...LA_WEST, ...TO_LB], perDay: 3, type: 'container', length: [200, 400] },
  { id: 'la-south-lb', region: 'lalb', ll: [...LA_SOUTH, ...TO_LB], perDay: 1.5, type: 'tanker', length: [180, 250] },
  { id: 'sd-tenth-ave', region: 'sandiego', ll: SD, perDay: 1, type: 'container', length: [150, 230] },
  { id: 'ps-seattle', region: 'puget', ll: [...JUAN_DE_FUCA, ...TO_SEATTLE], perDay: 3, type: 'container', length: [200, 370] },
  { id: 'ps-tacoma', region: 'puget', ll: [...JUAN_DE_FUCA, ...TO_TACOMA], perDay: 3, type: 'container', length: [200, 370] },
  { id: 'ps-tacoma-tanker', region: 'puget', ll: [...JUAN_DE_FUCA, ...TO_TACOMA], perDay: 0.6, type: 'tanker', length: [150, 230] },
  { id: 'ps-everett', region: 'puget', ll: [...JUAN_DE_FUCA, ...TO_EVERETT], perDay: 0.5, type: 'container', length: [150, 230] },
];

const r01 = (a: number, b: number, c: number) => {
  let x = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d);
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};

export type Transit = { id: number; lane: string; t0: number; inbound: boolean; speed: number; type: 'container' | 'tanker'; length: number };

/** A day's transits in a region (and the day before's still under way):
 *  t0 in local seconds of day dayN (negative: started yesterday). Each lane's
 *  ships come in and go out at hashed times, spread over the day. */
export function shipTransits(region: string, dayN: number): Transit[] {
  const out: Transit[] = [];
  SHIP_LANES.forEach((l, li) => {
    if (l.region !== region) return;
    for (const dd of [-1, 0]) {
      const n = dayN + dd;
      for (const inbound of [true, false]) {
        const want = l.perDay / 2, count = Math.floor(want) + (r01(li, n, inbound ? 1 : 2) < want % 1 ? 1 : 0);
        for (let i = 0; i < count; i++) {
          const u = (k: number) => r01(li * 64 + i * 2 + (inbound ? 0 : 1), n, k);
          out.push({
            id: 2e9 + ((li * 100 + i * 2 + (inbound ? 0 : 1)) * 7 + (((n % 7) + 7) % 7)),
            lane: l.id, t0: dd * 86400 + u(3) * 86400, inbound,
            // About 12 knots: slower in the bay is folded into the mean.
            speed: 5.5 + 1.5 * u(4), type: l.type, length: l.length[0] + (l.length[1] - l.length[0]) * u(5),
          });
        }
      }
    }
  });
  return out;
}
