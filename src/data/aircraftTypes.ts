// What an ADS-B aircraft is, for drawing it: its model family (one of the
// GLB models from scripts/build-aircraft.py), its real length and a readable
// name, from the ICAO type designator (falling back to the ADS-B emitter
// category); and an airline's name and tail colour from the callsign prefix.

export const FAMILIES = ['narrow', 'wide', 'quad', 'regional', 'rearjet', 'turboprop', 'light', 'heli'] as const;
export type Family = (typeof FAMILIES)[number];

type T = [Family, number, string];
const TYPES: Record<string, T> = {
  // Narrow-body twins
  A318: ['narrow', 31.4, 'Airbus A318'], A319: ['narrow', 33.8, 'Airbus A319'], A320: ['narrow', 37.6, 'Airbus A320'], A321: ['narrow', 44.5, 'Airbus A321'],
  A19N: ['narrow', 33.8, 'Airbus A319neo'], A20N: ['narrow', 37.6, 'Airbus A320neo'], A21N: ['narrow', 44.5, 'Airbus A321neo'],
  B736: ['narrow', 31.2, 'Boeing 737-600'], B737: ['narrow', 33.6, 'Boeing 737-700'], B738: ['narrow', 39.5, 'Boeing 737-800'], B739: ['narrow', 42.1, 'Boeing 737-900'],
  B37M: ['narrow', 35.6, 'Boeing 737 MAX 7'], B38M: ['narrow', 39.5, 'Boeing 737 MAX 8'], B39M: ['narrow', 42.2, 'Boeing 737 MAX 9'], B3XM: ['narrow', 43.8, 'Boeing 737 MAX 10'],
  B752: ['narrow', 47.3, 'Boeing 757-200'], B753: ['narrow', 54.4, 'Boeing 757-300'], BCS1: ['narrow', 35.0, 'Airbus A220-100'], BCS3: ['narrow', 38.7, 'Airbus A220-300'],
  // Wide-body twins (and the MD-11)
  A332: ['wide', 58.8, 'Airbus A330-200'], A333: ['wide', 63.7, 'Airbus A330-300'], A338: ['wide', 58.8, 'Airbus A330-800neo'], A339: ['wide', 63.7, 'Airbus A330-900neo'],
  A359: ['wide', 66.8, 'Airbus A350-900'], A35K: ['wide', 73.8, 'Airbus A350-1000'], A306: ['wide', 54.1, 'Airbus A300-600'],
  B762: ['wide', 48.5, 'Boeing 767-200'], B763: ['wide', 54.9, 'Boeing 767-300'], B764: ['wide', 61.4, 'Boeing 767-400'],
  B772: ['wide', 63.7, 'Boeing 777-200'], B77L: ['wide', 63.7, 'Boeing 777-200LR'], B773: ['wide', 73.9, 'Boeing 777-300'], B77W: ['wide', 73.9, 'Boeing 777-300ER'], B779: ['wide', 76.7, 'Boeing 777-9'],
  B788: ['wide', 56.7, 'Boeing 787-8'], B789: ['wide', 62.8, 'Boeing 787-9'], B78X: ['wide', 68.3, 'Boeing 787-10'], MD11: ['wide', 61.6, 'McDonnell Douglas MD-11'],
  // Four engines
  B744: ['quad', 70.7, 'Boeing 747-400'], B748: ['quad', 76.3, 'Boeing 747-8'], A388: ['quad', 72.7, 'Airbus A380'], A343: ['quad', 63.7, 'Airbus A340-300'], A346: ['quad', 75.3, 'Airbus A340-600'], C17: ['quad', 53.0, 'Boeing C-17 Globemaster'],
  // Regional jets, engines under the wing
  E170: ['regional', 29.9, 'Embraer 170'], E75L: ['regional', 31.7, 'Embraer 175'], E75S: ['regional', 31.7, 'Embraer 175'], E190: ['regional', 36.2, 'Embraer 190'], E195: ['regional', 38.7, 'Embraer 195'],
  E290: ['regional', 36.2, 'Embraer E190-E2'], E295: ['regional', 41.5, 'Embraer E195-E2'],
  // Engines on the tail: CRJs, MDs, business jets
  CRJ2: ['rearjet', 26.8, 'Bombardier CRJ200'], CRJ7: ['rearjet', 32.5, 'Bombardier CRJ700'], CRJ9: ['rearjet', 36.4, 'Bombardier CRJ900'], CRJX: ['rearjet', 39.1, 'Bombardier CRJ1000'],
  MD82: ['rearjet', 45.1, 'McDonnell Douglas MD-82'], MD83: ['rearjet', 45.1, 'McDonnell Douglas MD-83'], MD88: ['rearjet', 45.1, 'McDonnell Douglas MD-88'], B712: ['rearjet', 37.8, 'Boeing 717'],
  GLF4: ['rearjet', 26.9, 'Gulfstream IV'], GLF5: ['rearjet', 29.4, 'Gulfstream V'], GLF6: ['rearjet', 30.4, 'Gulfstream G650'], GA5C: ['rearjet', 29.6, 'Gulfstream G500'], GA6C: ['rearjet', 30.4, 'Gulfstream G600'], GA7C: ['rearjet', 33.4, 'Gulfstream G700'], G280: ['rearjet', 20.4, 'Gulfstream G280'],
  GL5T: ['rearjet', 29.5, 'Bombardier Global 5000'], GLEX: ['rearjet', 30.3, 'Bombardier Global Express'], GL7T: ['rearjet', 33.8, 'Bombardier Global 7500'], CL30: ['rearjet', 20.9, 'Bombardier Challenger 300'], CL35: ['rearjet', 20.9, 'Bombardier Challenger 350'], CL60: ['rearjet', 20.9, 'Bombardier Challenger 600'],
  C25A: ['rearjet', 14.4, 'Cessna Citation CJ2'], C25B: ['rearjet', 15.6, 'Cessna Citation CJ3'], C25C: ['rearjet', 16.3, 'Cessna Citation CJ4'], C56X: ['rearjet', 15.8, 'Cessna Citation Excel'], C68A: ['rearjet', 19.4, 'Cessna Citation Latitude'], C700: ['rearjet', 22.3, 'Cessna Citation Longitude'],
  E55P: ['rearjet', 15.6, 'Embraer Phenom 300'], E545: ['rearjet', 20.7, 'Embraer Praetor 500'], E550: ['rearjet', 20.7, 'Embraer Praetor 600'], LJ45: ['rearjet', 17.7, 'Learjet 45'], LJ75: ['rearjet', 17.7, 'Learjet 75'],
  FA7X: ['rearjet', 23.2, 'Dassault Falcon 7X'], FA8X: ['rearjet', 24.5, 'Dassault Falcon 8X'], F900: ['rearjet', 20.2, 'Dassault Falcon 900'], F2TH: ['rearjet', 20.2, 'Dassault Falcon 2000'], PC24: ['rearjet', 16.9, 'Pilatus PC-24'], HDJT: ['rearjet', 13.0, 'HondaJet'], H25B: ['rearjet', 15.6, 'Hawker 800'], BE40: ['rearjet', 14.8, 'Beechjet 400'],
  // Turboprop twins
  DH8A: ['turboprop', 22.3, 'Dash 8-100'], DH8B: ['turboprop', 22.3, 'Dash 8-200'], DH8C: ['turboprop', 25.7, 'Dash 8-300'], DH8D: ['turboprop', 32.8, 'Dash 8-400'],
  AT45: ['turboprop', 22.7, 'ATR 42'], AT72: ['turboprop', 27.2, 'ATR 72'], AT76: ['turboprop', 27.2, 'ATR 72-600'], SF34: ['turboprop', 19.7, 'Saab 340'], BE20: ['turboprop', 13.3, 'Beechcraft King Air 200'], B350: ['turboprop', 14.2, 'Beechcraft King Air 350'], C130: ['turboprop', 29.8, 'Lockheed C-130 Hercules'], C30J: ['turboprop', 29.8, 'Lockheed C-130J Super Hercules'],
  // Light aircraft and single turboprops
  C150: ['light', 7.3, 'Cessna 150'], C152: ['light', 7.3, 'Cessna 152'], C172: ['light', 8.3, 'Cessna 172 Skyhawk'], C182: ['light', 8.8, 'Cessna 182 Skylane'], C206: ['light', 8.6, 'Cessna 206'], C210: ['light', 8.6, 'Cessna 210'],
  P28A: ['light', 7.3, 'Piper PA-28 Cherokee'], P28R: ['light', 7.5, 'Piper Arrow'], PA32: ['light', 8.4, 'Piper Saratoga'], P46T: ['light', 8.8, 'Piper M600'], SR20: ['light', 7.9, 'Cirrus SR20'], SR22: ['light', 7.9, 'Cirrus SR22'], S22T: ['light', 7.9, 'Cirrus SR22T'],
  BE35: ['light', 8.4, 'Beechcraft Bonanza'], BE36: ['light', 8.4, 'Beechcraft Bonanza A36'], BE58: ['light', 9.1, 'Beechcraft Baron'], M20P: ['light', 7.5, 'Mooney M20'], DA40: ['light', 8.0, 'Diamond DA40'], DA42: ['light', 8.6, 'Diamond DA42'],
  C208: ['light', 11.5, 'Cessna 208 Caravan'], PC12: ['light', 14.4, 'Pilatus PC-12'], TBM7: ['light', 10.6, 'Daher TBM 700'], TBM9: ['light', 10.7, 'Daher TBM 900'], SF50: ['light', 9.4, 'Cirrus Vision Jet'],
  // Helicopters (length with the rotor turning)
  R22: ['heli', 8.8, 'Robinson R22'], R44: ['heli', 11.7, 'Robinson R44'], R66: ['heli', 11.7, 'Robinson R66'], EC20: ['heli', 12.9, 'Eurocopter EC120'], EC30: ['heli', 12.9, 'Airbus H130'], EC35: ['heli', 12.2, 'Airbus H135'], EC45: ['heli', 13.0, 'Airbus H145'],
  AS50: ['heli', 12.9, 'Airbus AS350 Écureuil'], AS65: ['heli', 13.7, 'Airbus AS365 Dauphin'], B06: ['heli', 12.1, 'Bell 206 JetRanger'], B407: ['heli', 12.7, 'Bell 407'], B429: ['heli', 13.1, 'Bell 429'], B412: ['heli', 17.1, 'Bell 412'],
  A109: ['heli', 13.0, 'Leonardo AW109'], A139: ['heli', 16.7, 'Leonardo AW139'], S76: ['heli', 16.0, 'Sikorsky S-76'], H60: ['heli', 19.8, 'Sikorsky UH-60 Black Hawk'], MH65: ['heli', 13.7, 'MH-65 Dolphin'],
};

// ADS-B emitter category → a best guess when the type isn't in the table.
const BY_CAT: Record<string, T> = {
  A1: ['light', 9, 'Light aircraft'], A2: ['rearjet', 18, 'Small aircraft'], A3: ['narrow', 38, 'Airliner'], A4: ['narrow', 47, 'Boeing 757-class airliner'],
  A5: ['wide', 65, 'Wide-body airliner'], A6: ['rearjet', 16, 'High-performance aircraft'], A7: ['heli', 12, 'Helicopter'], B1: ['light', 8, 'Glider'], B4: ['light', 7, 'Ultralight'],
};

export type AircraftKind = { family: Family; len: number; name: string; known: boolean };

export function aircraftKind(type: string, cat: string): AircraftKind {
  const t = TYPES[type.toUpperCase()];
  if (t) return { family: t[0], len: t[1], name: t[2], known: true };
  // Unknown designators: a few prefixes say enough.
  const u = type.toUpperCase();
  const guess: T | undefined = /^B7[4]/.test(u) ? ['quad', 70, ''] : /^(B7[67]|B78|A3[3-5])/.test(u) ? ['wide', 62, ''] : /^(B7[0-5]|A3[12]|A2)/.test(u) ? ['narrow', 38, ''] : /^(CRJ|GLF|GA\dC|C[56]\d|LJ|FA|F9|CL)/.test(u) ? ['rearjet', 20, ''] : /^(C1\d\d|P28|PA|SR|BE[0-9]|M20|DA)/.test(u) ? ['light', 8, ''] : /^(R\d\d|EC|AS|B[0-4]\d\d?$|H\d\d)/.test(u) ? ['heli', 12, ''] : undefined;
  const c = guess ?? BY_CAT[cat] ?? ['narrow', 35, 'Aircraft'];
  return { family: c[0], len: c[1], name: guess ? u : u || c[2], known: false };
}

// Airline by ICAO callsign prefix: name and tail colour.
const AIRLINES: Record<string, [string, string]> = {
  UAL: ['United Airlines', '#2b4c9c'], AAL: ['American Airlines', '#3a6fb0'], DAL: ['Delta Air Lines', '#b0243a'], SWA: ['Southwest Airlines', '#304cb2'],
  ASA: ['Alaska Airlines', '#0a3a5f'], QXE: ['Horizon Air', '#0a3a5f'], JBU: ['JetBlue', '#1d3f7a'], SKW: ['SkyWest Airlines', '#2b4c9c'], ENY: ['Envoy Air', '#3a6fb0'],
  RPA: ['Republic Airways', '#3a6fb0'], EDV: ['Endeavor Air', '#b0243a'], HAL: ['Hawaiian Airlines', '#5b2a86'], FFT: ['Frontier Airlines', '#1f7a4c'], NKS: ['Spirit Airlines', '#e8d200'],
  AAY: ['Allegiant Air', '#f29f05'], SCX: ['Sun Country Airlines', '#e07a1f'], MXY: ['Breeze Airways', '#2a7bc0'], FDX: ['FedEx Express', '#4d148c'], UPS: ['UPS Airlines', '#5a3a1e'],
  GTI: ['Atlas Air', '#1d3c78'], ABX: ['ABX Air', '#2b4c9c'], ACA: ['Air Canada', '#d22630'], ROU: ['Air Canada Rouge', '#b3243a'], JZA: ['Air Canada Jazz', '#d22630'], WJA: ['WestJet', '#1fa3a0'],
  BAW: ['British Airways', '#1d3c78'], VIR: ['Virgin Atlantic', '#c8102e'], AFR: ['Air France', '#0b2b6b'], DLH: ['Lufthansa', '#0a1d3d'], KLM: ['KLM', '#00a1de'], SWR: ['Swiss', '#d52b1e'],
  JAL: ['Japan Airlines', '#c8102e'], ANA: ['All Nippon Airways', '#13448f'], CPA: ['Cathay Pacific', '#006564'], SIA: ['Singapore Airlines', '#13325f'], UAE: ['Emirates', '#c8102e'],
  QTR: ['Qatar Airways', '#5c0632'], QFA: ['Qantas', '#e0001b'], ANZ: ['Air New Zealand', '#111111'], KAL: ['Korean Air', '#69b3e7'], AAR: ['Asiana Airlines', '#8a7a5c'],
  EVA: ['EVA Air', '#00703c'], CAL: ['China Airlines', '#d16ba5'], CES: ['China Eastern', '#1d3c78'], CCA: ['Air China', '#c8102e'], CSN: ['China Southern', '#1f6fb5'],
  AMX: ['Aeroméxico', '#0b2340'], VOI: ['Volaris', '#5c2d91'], VIV: ['Viva Aerobus', '#00a650'], AVA: ['Avianca', '#d52b1e'], CMP: ['Copa Airlines', '#1d3c78'], PAL: ['Philippine Airlines', '#1d3c78'],
  THY: ['Turkish Airlines', '#c8102e'], IBE: ['Iberia', '#d52b1e'], FIN: ['Finnair', '#0b1560'], EIN: ['Aer Lingus', '#008272'], ICE: ['Icelandair', '#1d3c78'], ETD: ['Etihad', '#8a6d3b'],
  EJA: ['NetJets', '#5d6b7a'], LXJ: ['Flexjet', '#2f3a46'], XOJ: ['XO', '#2f3a46'], CJT: ['Cargojet', '#c8102e'], CKS: ['Kalitta Air', '#b0243a'], PCM: ['PEMEX', '#2f3a46'],
};
// Fuselage colours (upper body, belly) where the livery isn't the usual white over grey.
const LIVERIES: Record<string, [string, string]> = {
  UAL: ['#f2f3f5', '#1d4a9a'], DAL: ['#f4f5f7', '#0b2a5a'], SWA: ['#304cb2', '#c8202e'], AAL: ['#c9ced5', '#b9bfc7'],
  JBU: ['#f4f5f7', '#1d3f7a'], NKS: ['#f2d500', '#e8c800'], FFT: ['#f4f5f7', '#1f7a4c'], HAL: ['#f4f5f7', '#5b2a86'],
  FDX: ['#4d148c', '#f2f3f5'], UPS: ['#5a3a1e', '#d9d6cf'], KLM: ['#00a1de', '#f2f3f5'], ACA: ['#f4f5f7', '#1a1a1a'],
  ROU: ['#f4f5f7', '#1a1a1a'], JZA: ['#f4f5f7', '#1a1a1a'], ANZ: ['#f4f5f7', '#1a1a1a'], VOI: ['#f4f5f7', '#5c2d91'],
  VIV: ['#f4f5f7', '#00a650'], AAY: ['#f4f5f7', '#1d3c78'], SCX: ['#f4f5f7', '#1d3c78'], MXY: ['#f4f5f7', '#0f2a4a'],
  BAW: ['#f4f5f7', '#1d3c78'], AFR: ['#f4f5f7', '#c9ced5'], CPA: ['#f4f5f7', '#c9ced5'], KAL: ['#a7d3ee', '#a7d3ee'],
  WJA: ['#f4f5f7', '#1fa3a0'], QXE: ['#f4f5f7', '#c9ced5'], CKS: ['#f4f5f7', '#b0243a'], GTI: ['#f4f5f7', '#c9ced5'],
};
const PALETTE = ['#3d5a80', '#6b4f8a', '#2f6f6a', '#8a4a3a', '#4a6b2f', '#7a6a3a', '#3a4f6b', '#6b3a4f'];

export type Airline = { name: string; colour: string; icao: string; body?: string; belly?: string } | null;

/** The airline flying a callsign (ICAO three-letter prefix and a number), or null for a registration. */
export function airlineOf(call: string): Airline {
  const m = /^([A-Z]{3})\d/.exec(call.trim().toUpperCase());
  if (!m) return null;
  const a = AIRLINES[m[1]];
  const l = LIVERIES[m[1]];
  return a ? { name: a[0], colour: a[1], icao: m[1], body: l?.[0], belly: l?.[1] } : { name: '', colour: PALETTE[m[1].charCodeAt(0) % PALETTE.length], icao: m[1] };
}

/** A tail colour for a plane with no airline: steady per aircraft. */
export function privateColour(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
