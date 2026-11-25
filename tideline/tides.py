"""NOAA CO-OPS tide predictions.

Harmonic stations publish a 6-minute curve. Subordinate stations such as
Santa Cruz only publish the high and low turning points, so Tideline joins
those with a half cosine, the standard way tide tables are read between turns.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from .net import FetchError, get_json

NOAA_URL = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
APPLICATION = "tideline"


@dataclass(frozen=True)
class Turn:
    t: float  # unix seconds
    h: float  # metres above MLLW
    kind: str  # "H" or "L"


def _parse_gmt(text: str) -> float:
    return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc).timestamp()


def parse_predictions(payload: dict) -> list[dict]:
    """NOAA JSON rows -> [{t, h, kind?}] sorted by time. Raises on NOAA errors."""
    if "error" in payload:
        message = payload["error"].get("message", "NOAA returned an error")
        raise FetchError(str(message)[:200])
    rows = payload.get("predictions")
    if not isinstance(rows, list) or len(rows) < 2:
        raise FetchError("NOAA returned no predictions")
    out = []
    for row in rows:
        item = {"t": _parse_gmt(row["t"]), "h": float(row["v"])}
        if row.get("type") in ("H", "L"):
            item["kind"] = row["type"]
        out.append(item)
    out.sort(key=lambda r: r["t"])
    return out


def fetch_predictions(station: str, start: datetime, end: datetime, interval: str) -> list[dict]:
    params = {
        "product": "predictions",
        "application": APPLICATION,
        "station": station,
        "begin_date": start.strftime("%Y%m%d"),
        "end_date": end.strftime("%Y%m%d"),
        "datum": "MLLW",
        "time_zone": "gmt",
        "units": "metric",
        "interval": interval,
        "format": "json",
    }
    return parse_predictions(get_json(NOAA_URL, params, timeout=20))


def height_between_turns(turns: list[Turn], t: float) -> float | None:
    if len(turns) < 2 or t < turns[0].t or t > turns[-1].t:
        return None
    lo, hi = 0, len(turns) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if turns[mid].t <= t:
            lo = mid
        else:
            hi = mid
    a, b = turns[lo], turns[hi]
    if t == a.t or b.t == a.t:
        return a.h
    if t == b.t:
        return b.h
    f = (t - a.t) / (b.t - a.t)
    return a.h + (b.h - a.h) * (1 - math.cos(math.pi * f)) / 2


def curve_from_turns(turns: list[Turn], step_s: int = 360) -> list[dict]:
    if len(turns) < 2:
        return []
    out = []
    t = turns[0].t
    while t <= turns[-1].t:
        out.append({"t": t, "h": round(height_between_turns(turns, t), 4)})
        t += step_s
    return out


def tide_window(station: str, now: datetime | None = None, before_h: int = 24, after_h: int = 96) -> dict:
    """Turning points plus a 6-minute curve covering [now-before, now+after]."""
    now = now or datetime.now(timezone.utc)
    start = now - timedelta(hours=before_h + 24)
    end = now + timedelta(hours=after_h + 24)
    hilo = fetch_predictions(station, start, end, "hilo")
    turns = [Turn(r["t"], r["h"], r.get("kind", "")) for r in hilo]
    try:
        curve = fetch_predictions(station, start, end, "6")
        method = "NOAA 6-minute predictions"
    except FetchError:
        curve = curve_from_turns(turns)
        method = "NOAA high/low predictions, cosine-interpolated"
    lo_t = now.timestamp() - before_h * 3600
    hi_t = now.timestamp() + after_h * 3600
    return {
        "station": station,
        "datum": "MLLW",
        "units": "m",
        "method": method,
        "start": lo_t,
        "end": hi_t,
        "turns": [{"t": x.t, "h": x.h, "kind": x.kind} for x in turns if lo_t - 86400 <= x.t <= hi_t + 86400],
        "curve": [p for p in curve if lo_t - 3600 <= p["t"] <= hi_t + 3600],
    }
