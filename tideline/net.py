"""Small HTTP helper on the standard library, so Tideline needs no web framework."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request

USER_AGENT = "tideline/0.1 (coastal tide simulator; https://github.com/juliansunn/tideline)"


class FetchError(RuntimeError):
    pass


def get_bytes(url: str, params: dict | None = None, *, timeout: float = 30, retries: int = 2,
              max_bytes: int = 64 * 1024 * 1024) -> bytes:
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    last: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read(max_bytes + 1)
                if len(body) > max_bytes:
                    raise FetchError(f"Response from {urllib.parse.urlsplit(url).netloc} is too large")
                return body
        except urllib.error.HTTPError as err:
            last = err
            if 400 <= err.code < 500 and err.code != 429:
                break
        except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
            last = err
        if attempt < retries:
            time.sleep(1.5 * (attempt + 1))
    host = urllib.parse.urlsplit(url).netloc
    raise FetchError(f"Could not reach {host}: {last}")


def get_json(url: str, params: dict | None = None, **kwargs) -> dict:
    return json.loads(get_bytes(url, params, **kwargs).decode("utf-8"))


def get_text(url: str, params: dict | None = None, **kwargs) -> str:
    return get_bytes(url, params, **kwargs).decode("utf-8", errors="replace")
