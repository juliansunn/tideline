"""Bake a region into static files for the web app.

    python -m tideline.build [--region santa-cruz] [--out public/regions] [--demo]

Writes <out>/<region>/region.json, terrain.f32 and imagery.jpg. The Next.js app
serves them from /regions/<region>/; tides and waves stay live through its
/api/tides and /api/waves routes. --demo writes a synthetic coast instead of
downloading elevation, for working offline.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

from .net import FetchError
from .regions import REGIONS, get_region
from .terrain import TerrainStore


def build(region_id: str, out: Path, data_dir: Path, demo: bool = False, refresh: bool = False) -> Path:
    region = get_region(region_id)
    if demo:
        data_dir = data_dir / "demo"
    if refresh and (data_dir / region.id).exists():
        shutil.rmtree(data_dir / region.id)
    store = TerrainStore(region, data_dir)
    if demo:
        if not (data_dir / region.id / "elevation.json").exists():
            from .demo import synthetic_elevation

            grid = synthetic_elevation(region)
            store.save_grid(grid, {"sources": ["Synthetic demo coast"], "filled_fraction": 0.0, "extent": list(region.bbox)})
    else:
        store.ensure()
    target = out / region.id
    target.mkdir(parents=True, exist_ok=True)
    payload = {"region": region.public(), "terrain": store.meta(), "demo": demo}
    (target / "region.json").write_text(json.dumps(payload))
    (target / "terrain.f32").write_bytes(store.grid_bytes())
    image = None if demo else store.imagery_bytes()
    if image is not None:
        (target / "imagery.jpg").write_bytes(image)
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tideline.build", description=__doc__.splitlines()[0])
    parser.add_argument("--region", default="santa-cruz", choices=sorted(REGIONS))
    parser.add_argument("--out", default="public/regions")
    parser.add_argument("--data-dir", default=os.environ.get("TIDELINE_DATA", "data"))
    parser.add_argument("--demo", action="store_true", help="synthetic coast, no downloads")
    parser.add_argument("--refresh", action="store_true", help="re-download elevation and imagery")
    args = parser.parse_args(argv)
    try:
        target = build(args.region, Path(args.out), Path(args.data_dir), demo=args.demo, refresh=args.refresh)
    except FetchError as err:
        print(f"Could not download terrain: {err}", file=sys.stderr)
        print("Check your connection, or pass --demo to bake a synthetic coast.", file=sys.stderr)
        return 1
    print(f"Wrote {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
