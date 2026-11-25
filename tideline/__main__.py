"""python -m tideline [--demo] [--port 8000] [--region santa-cruz] [--refresh]"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
import webbrowser
from pathlib import Path

from .net import FetchError
from .regions import REGIONS, get_region
from .server import App, serve
from .terrain import TerrainStore


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tideline", description="Coastal tide and wave simulator")
    parser.add_argument("--region", default="santa-cruz", choices=sorted(REGIONS))
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--demo", action="store_true", help="run offline on synthetic data")
    parser.add_argument("--refresh", action="store_true", help="re-download elevation and imagery")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--data-dir", default=os.environ.get("TIDELINE_DATA", "data"))
    args = parser.parse_args(argv)

    region = get_region(args.region)
    data_dir = Path(args.data_dir)
    if args.demo:
        data_dir = data_dir / "demo"
    if args.refresh and (data_dir / region.id).exists():
        shutil.rmtree(data_dir / region.id)
    store = TerrainStore(region, data_dir)

    if args.demo:
        if not (data_dir / region.id / "elevation.json").exists():
            from .demo import synthetic_elevation

            grid = synthetic_elevation(region)
            store.save_grid(grid, {"sources": ["Synthetic demo coast"], "filled_fraction": 0.0, "extent": list(region.bbox)})
    else:
        try:
            store.ensure()
        except FetchError as err:
            print(f"\nCould not download terrain: {err}", file=sys.stderr)
            print("Check your connection, or try `python -m tideline --demo` to run offline.", file=sys.stderr)
            return 1

    app = App(region, store, demo_mode=args.demo)
    httpd = serve(app, args.host, args.port)
    url = f"http://{args.host}:{httpd.server_address[1]}/"
    print(f"\nTideline · {region.name}{' (demo data)' if args.demo else ''}\n  {url}\n  Ctrl+C to stop\n")
    if not args.no_browser:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
