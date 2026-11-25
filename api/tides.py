"""GET /api/tides?region=santa-cruz: NOAA tide curve for the next days."""

from http.server import BaseHTTPRequestHandler

from _common import region_from, send_json
from tideline import tides
from tideline.net import FetchError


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
