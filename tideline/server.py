"""HTTP server: the viewer's static files plus a small JSON/binary API.

    GET /api/region          region, datums, terrain metadata
    GET /api/terrain.f32     elevation grid, little-endian float32, metres above MLLW
    GET /api/imagery.jpg     aerial imagery texture (404 when unavailable)
    GET /api/tides           tide curve and turning points for the next days
    GET /api/waves           latest buoy reading
"""

from __future__ import annotations

import json
import mimetypes
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from . import demo, tides, waves
from .net import FetchError
from .regions import Region
from .terrain import TerrainStore

WEB_DIR = Path(__file__).resolve().parent.parent / "web"


class TTLCache:
    def __init__(self):
        self._lock = threading.Lock()
        self._items: dict[str, tuple[float, object]] = {}

    def get(self, key: str, ttl: float, make):
        with self._lock:
            hit = self._items.get(key)
            if hit and time.time() - hit[0] < ttl:
                return hit[1]
        value = make()
        with self._lock:
            self._items[key] = (time.time(), value)
        return value

    def stale(self, key: str):
        with self._lock:
            hit = self._items.get(key)
        return hit[1] if hit else None


class App:
    def __init__(self, region: Region, store: TerrainStore, demo_mode: bool = False):
        self.region = region
        self.store = store
        self.demo = demo_mode
        self.cache = TTLCache()

    def region_payload(self) -> dict:
        return {"region": self.region.public(), "terrain": self.store.meta(), "demo": self.demo}

    def tides_payload(self) -> dict:
        if self.demo:
            return demo.synthetic_tides()
        key = f"tides:{self.region.tide_station}"
        try:
            return self.cache.get(key, 3 * 3600, lambda: tides.tide_window(self.region.tide_station))
        except FetchError:
            stale = self.cache.stale(key)
            if stale:
                return {**stale, "stale": True}
            raise

    def waves_payload(self) -> dict:
        if self.demo:
            data = demo.synthetic_waves()
        else:
            key = "waves:" + ",".join(self.region.buoys)
            try:
                data = self.cache.get(key, 15 * 60, lambda: waves.latest_waves(self.region.buoys))
            except FetchError:
                data = self.cache.stale(key)
                if not data:
                    raise
        return {
            **data,
            "shelter": self.region.shelter,
            "beach_slope": self.region.beach_slope,
        }


def make_handler(app: App):
    class Handler(BaseHTTPRequestHandler):
        server_version = "Tideline/0.1"

        def log_message(self, fmt, *args):  # quieter console
            if "/api/" in (args[0] if args else ""):
                return
            super().log_message(fmt, *args)

        def _send(self, status: int, body: bytes, ctype: str, cache: str = "no-store") -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status: int, value) -> None:
            self._send(status, json.dumps(value).encode(), "application/json")

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path = urlsplit(self.path).path
            try:
                if path == "/api/region":
                    return self._json(200, app.region_payload())
                if path == "/api/terrain.f32":
                    return self._send(200, app.store.grid_bytes(), "application/octet-stream", "max-age=3600")
                if path == "/api/imagery.jpg":
                    data = app.store.imagery_bytes()
                    if data is None:
                        return self._json(404, {"error": "no_imagery"})
                    return self._send(200, data, "image/jpeg", "max-age=3600")
                if path == "/api/tides":
                    return self._json(200, app.tides_payload())
                if path == "/api/waves":
                    return self._json(200, app.waves_payload())
                if path.startswith("/api/"):
                    return self._json(404, {"error": "not_found"})
                return self._static(path)
            except FetchError as err:
                return self._json(502, {"error": "upstream_unavailable", "message": str(err)})

        def _static(self, path: str):
            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            target = (WEB_DIR / rel).resolve()
            if WEB_DIR not in target.parents and target != WEB_DIR or not target.is_file():
                return self._json(404, {"error": "not_found"})
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if target.suffix == ".js":
                ctype = "text/javascript"
            return self._send(200, target.read_bytes(), ctype)

    return Handler


def serve(app: App, host: str, port: int) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), make_handler(app))
