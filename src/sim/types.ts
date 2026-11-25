// Shapes shared by the data API and the viewer. Heights in metres above MLLW, times in unix seconds.

export type TidePoint = { t: number; h: number };
export type TideTurn = { t: number; h: number; kind: 'H' | 'L' | '' };

export type TideWindow = {
  station: string;
  datum: 'MLLW';
  units: 'm';
  method: string;
  start: number;
  end: number;
  turns: TideTurn[];
  curve: TidePoint[];
};

export type BuoyReading = {
  buoy: string;
  observed: number;
  hs: number;
  period: number | null;
  direction: number | null;
  water_temp_c: number | null;
  wind_speed: number | null;
  wind_dir: number | null;
};

export type WavesPayload = BuoyReading & { shelter: number; beach_slope: number };

export type Datums = { mhhw: number; mhw: number; msl: number; mlw: number; navd88: number };

export type RegionInfo = {
  region: {
    id: string;
    name: string;
    bbox: [number, number, number, number];
    tide_station: string;
    tide_station_name: string;
    datums: Datums;
    datum_source: string;
    buoys: string[];
    shelter: number;
    beach_slope: number;
    time_zone: string;
    camera: { target: [number, number]; heading: number; pitch: number; distance: number };
  };
  terrain: {
    width: number;
    height: number;
    cell_m: [number, number];
    sources: string[];
    imagery: boolean;
  };
  demo: boolean;
};
