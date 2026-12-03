"""Stretches of coast Tideline can model.

Every height inside Tideline is metres above MLLW (mean lower low water) at the
region's tide station, the datum NOAA tide predictions use. Elevation models
arrive in NAVD88, so each region records how far MLLW sits above NAVD88.

Datum values come from the station's NOAA datum sheet
(https://tidesandcurrents.noaa.gov/datums.html?id=<station>). Santa Cruz
(9413745) is a subordinate station without its own sheet, so it borrows
Monterey (9413450), 25 km across the bay with a near-identical range.
"""

from __future__ import annotations

from dataclasses import dataclass, field, asdict

FT = 0.3048


@dataclass(frozen=True)
class Datums:
    """Tidal datums in metres above MLLW."""

    mhhw: float
    mhw: float
    msl: float
    mlw: float
    navd88: float  # NAVD88 zero, in metres above MLLW (negative: below)


@dataclass(frozen=True)
class Region:
    id: str
    name: str
    # west, south, east, north in degrees (WGS84)
    bbox: tuple[float, float, float, float]
    grid_width: int
    tide_station: str
    tide_station_name: str
    datums: Datums
    datum_source: str
    buoys: tuple[str, ...]
    # Share of offshore wave height that reaches these beaches (bay sheltering).
    shelter: float
    # Typical foreshore slope (rise/run) used for wave runup.
    beach_slope: float
    time_zone: str
    camera: dict = field(default_factory=dict)

    def public(self) -> dict:
        data = asdict(self)
        data["bbox"] = list(self.bbox)
        data["buoys"] = list(self.buoys)
        return data


SANTA_CRUZ = Region(
    id="santa-cruz",
    name="Santa Cruz",
    bbox=(-122.070, 36.946, -121.990, 36.976),
    grid_width=1280,
    tide_station="9413745",
    tide_station_name="Santa Cruz, Monterey Bay",
    datums=Datums(
        mhhw=5.34 * FT,
        mhw=4.64 * FT,
        msl=2.83 * FT,
        mlw=1.09 * FT,
        navd88=-0.14 * FT,
    ),
    datum_source="NOAA 9413450 Monterey (1983–2001 epoch)",
    # 46042 Monterey offshore, 46236 Monterey Canyon Outer (CDIP 156).
    buoys=("46236", "46042"),
    shelter=0.5,
    beach_slope=0.045,
    time_zone="America/Los_Angeles",
    # Looking north-west over Main Beach toward the Boardwalk and Lighthouse Point.
    camera={"target": [-122.020, 36.962], "heading": -15, "pitch": 24, "distance": 2700},
)

REGIONS = {SANTA_CRUZ.id: SANTA_CRUZ}


def get_region(region_id: str) -> Region:
    try:
        return REGIONS[region_id]
    except KeyError:
        raise KeyError(f"Unknown region {region_id!r}; known: {', '.join(REGIONS)}")
