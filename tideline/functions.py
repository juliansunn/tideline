"""Helpers for the Vercel functions in api/: region lookup and JSON responses."""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

from .regions import REGIONS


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
