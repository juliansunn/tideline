"""GET /api/tides?region=santa-cruz: NOAA tide curve for the next days."""

import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tideline.functions import region_from, send_json  # noqa: E402
from tideline import tides  # noqa: E402
from tideline.net import FetchError  # noqa: E402


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        region = region_from(self)
        if region is None:
            return send_json(self, 404, {"error": "unknown_region"}, "no-store")
        try:
            payload = tides.tide_window(region.tide_station)
        except FetchError as err:
            return send_json(self, 502, {"error": "upstream_unavailable", "message": str(err)}, "no-store")
        # NOAA predictions change slowly: cache at the edge for 3 h, serve stale for a day.
        send_json(self, 200, payload, "public, s-maxage=10800, stale-while-revalidate=86400")
