"""GET /api/waves?region=santa-cruz: latest buoy reading plus the region's runup settings."""

from http.server import BaseHTTPRequestHandler

from _common import region_from, send_json
from tideline import waves
from tideline.net import FetchError


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        region = region_from(self)
        if region is None:
            return send_json(self, 404, {"error": "unknown_region"}, "no-store")
        try:
            data = waves.latest_waves(region.buoys)
        except FetchError as err:
            return send_json(self, 502, {"error": "upstream_unavailable", "message": str(err)}, "no-store")
        payload = {**data, "shelter": region.shelter, "beach_slope": region.beach_slope}
        # Buoys report every 30-60 min: cache 15 min at the edge, serve stale for 2 h.
        send_json(self, 200, payload, "public, s-maxage=900, stale-while-revalidate=7200")
