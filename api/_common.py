"""Shared helpers for the Vercel functions: region lookup and JSON responses."""

from __future__ import annotations

import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tideline.regions import REGIONS  # noqa: E402


def region_from(handler: BaseHTTPRequestHandler):
    query = parse_qs(urlsplit(handler.path).query)
    region_id = (query.get("region") or ["santa-cruz"])[0]
    return REGIONS.get(region_id)


def send_json(handler: BaseHTTPRequestHandler, status: int, value, cache: str) -> None:
    body = json.dumps(value).encode()
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", cache)
    handler.end_headers()
    handler.wfile.write(body)
