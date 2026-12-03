"""Wave buoys and wave runup.

Observations come from NDBC realtime files, which include CDIP buoys under
their NDBC ids. Runup uses Stockdon et al. (2006): the 2% exceedance height
that waves reach above the still-water line, from deep-water wave height,
peak period and foreshore slope.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone

from .net import FetchError, get_text

NDBC_URL = "https://www.ndbc.noaa.gov/data/realtime2/{buoy}.txt"
G = 9.81


def _num(value: str) -> float | None:
    if value in ("MM", "", None):
        return None
    try:
        return float(value)
    except ValueError:
        return None


def parse_ndbc(text: str) -> dict | None:
    """Most recent row with a wave height from an NDBC realtime2 standard file."""
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if not lines or not lines[0].startswith("#"):
        raise FetchError("Unexpected NDBC file format")
    header = lines[0].lstrip("#").split()
    for line in lines:
        if line.startswith("#"):
            continue
        cells = line.split()
        if len(cells) < len(header):
            continue
        row = dict(zip(header, cells))
        hs = _num(row.get("WVHT"))
        if hs is None:
            continue
        when = datetime(int(row["YY"]), int(row["MM"]), int(row["DD"]), int(row["hh"]), int(row["mm"]),
                        tzinfo=timezone.utc)
        period = _num(row.get("DPD")) or _num(row.get("APD"))
        return {
            "observed": when.timestamp(),
            "hs": hs,
            "period": period,
            "direction": _num(row.get("MWD")),
            "water_temp_c": _num(row.get("WTMP")),
            "wind_speed": _num(row.get("WSPD")),
            "wind_dir": _num(row.get("WDIR")),
        }
    return None


def latest_waves(buoys: tuple[str, ...] | list[str]) -> dict:
    errors = []
    for buoy in buoys:
        try:
            obs = parse_ndbc(get_text(NDBC_URL.format(buoy=buoy), timeout=20))
        except FetchError as err:
            errors.append(f"{buoy}: {err}")
            continue
        if obs and obs["period"]:
            return {"buoy": buoy, **obs}
        errors.append(f"{buoy}: no recent wave reading")
    raise FetchError("; ".join(errors) or "No buoys configured")


def stockdon_r2(h0: float, period: float, slope: float) -> dict:
    """Stockdon 2006 runup. h0 in metres, period in seconds, slope as rise/run.

    Returns setup, swash and the 2% runup height, all in metres above the
    still-water level.
    """
    if h0 <= 0 or period <= 0 or slope <= 0:
        return {"setup": 0.0, "swash": 0.0, "r2": 0.0, "iribarren": None}
    l0 = G * period * period / (2 * math.pi)
    hl = math.sqrt(h0 * l0)
    iribarren = slope / math.sqrt(h0 / l0)
    if iribarren < 0.3:
        # Dissipative beaches: the slope-independent form.
        r2 = 0.043 * hl
        setup = 0.016 * hl
    else:
        setup = 0.35 * slope * hl
        # S = sqrt(H0 L0 (0.563 b^2 + 0.004)); hl is already sqrt(H0 L0).
        swash = hl * math.sqrt(0.563 * slope * slope + 0.004)
        r2 = 1.1 * (setup + swash / 2)
        setup = 1.1 * setup
    return {"setup": setup, "swash": max(r2 - setup, 0.0), "r2": r2, "iribarren": iribarren}
