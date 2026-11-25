"""Synthetic data for `--demo`: runs offline and is labelled DEMO in the viewer.

The made-up coast has the features the model needs to show: a sloping sand
beach, a rocky reef platform that dries at low tide, cliffs, a river mouth
open to the sea, and a low pond behind a berm that the sea cannot reach.
"""

from __future__ import annotations

import math
import time

import numpy as np

from .regions import Region
from .terrain import cell_size_m, grid_shape


def synthetic_elevation(region: Region) -> np.ndarray:
    width, height = grid_shape(region)
    dx, dy = cell_size_m(region, (width, height))
    x = (np.arange(width) * dx)[None, :]
    y = ((height - 1 - np.arange(height)) * dy)[:, None]  # metres north of south edge
    xw = x / (width * dx)

    # Shoreline wanders north/south; south of it is sea, north is land.
    shore = height * dy * (0.45 + 0.06 * np.sin(xw * 7.0) + 0.04 * np.sin(xw * 17.0 + 1.3))
    d = y - shore  # + inland, - offshore
    sea = -1.2 + d * 0.012 - np.clip(-d - 250, 0, None) * 0.02
    beach = np.where(d < 0, sea, np.minimum(d * 0.045, 3.0 + np.sqrt(np.clip(d - 60, 0, None)) * 0.35))

    # Cliffs on the western third and eastern edge.
    cliff_w = np.clip((0.33 - xw) / 0.05, 0, 1)
    cliff_e = np.clip((xw - 0.9) / 0.04, 0, 1)
    cliffy = np.maximum(cliff_w, cliff_e)
    terrace = 11 + 0.004 * np.clip(d, 0, None)
    land = np.where(d > 25, beach + cliffy * (terrace - beach), beach)
    land = np.where((d > 0) & (d <= 25), beach * (1 - cliffy) + cliffy * (terrace * np.clip(d / 25, 0, 1)), land)

    # Reef platform off the cliffs: flat rock around 0.2 m that dries at low tide.
    reef = (cliff_w > 0.5) & (d < 0) & (d > -140)
    land = np.where(reef, 0.15 + 0.25 * np.sin(x / 23) * np.cos(y / 31) + d * 0.002, land)

    # River channel through the beach in the middle.
    river_x = 0.6 * width * dx
    channel = np.exp(-((x - river_x) ** 2) / (2 * 28.0 ** 2))
    land = land - channel * np.clip(land + 0.9, 0, None) * (d > -40)

    # Pond behind a berm: low ground that is not connected to the sea.
    pond_x, pond_y = 0.45 * width * dx, shore + 180
    pond = np.exp(-(((x - pond_x) / 120) ** 2 + ((y - pond_y) / 45) ** 2))
    land = land - pond * np.clip(land - 0.2, 0, None) * 1.0

    rng = np.random.default_rng(7)
    land = land + rng.normal(0, 0.03, land.shape)
    return land.astype(np.float32)


CONSTITUENTS = (  # name, amplitude m, speed deg/h, phase deg
    ("M2", 0.50, 28.9841042, 160.0),
    ("S2", 0.13, 30.0, 150.0),
    ("N2", 0.11, 28.4397295, 140.0),
    ("K1", 0.37, 15.0410686, 220.0),
    ("O1", 0.23, 13.9430351, 205.0),
)


def synthetic_tides(now: float | None = None, before_h: int = 24, after_h: int = 96) -> dict:
    now = now or time.time()
    start, end = now - before_h * 3600, now + after_h * 3600

    def level(t: float) -> float:
        hours = t / 3600.0
        return 0.86 + sum(a * math.cos(math.radians(s * hours - p)) for _, a, s, p in CONSTITUENTS)

    curve = []
    t = start - 3600
    while t <= end + 3600:
        curve.append({"t": t, "h": round(level(t), 4)})
        t += 360
    turns = []
    for i in range(1, len(curve) - 1):
        a, b, c = curve[i - 1]["h"], curve[i]["h"], curve[i + 1]["h"]
        if b >= a and b > c:
            turns.append({**curve[i], "kind": "H"})
        elif b <= a and b < c:
            turns.append({**curve[i], "kind": "L"})
    return {
        "station": "DEMO",
        "datum": "MLLW",
        "units": "m",
        "method": "Synthetic tide (demo mode)",
        "start": start,
        "end": end,
        "turns": turns,
        "curve": curve,
    }


def synthetic_waves(now: float | None = None) -> dict:
    return {
        "buoy": "DEMO",
        "observed": now or time.time(),
        "hs": 2.2,
        "period": 13.0,
        "direction": 290.0,
        "water_temp_c": 15.5,
        "wind_speed": 5.0,
        "wind_dir": 300.0,
    }
