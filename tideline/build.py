"""Bake a region into static files for hosting without the Python server.

    python -m tideline.build [--region santa-cruz] [--out web/regions]

Writes <out>/<region>/region.json, terrain.f32 and imagery.jpg. The hosted site
serves these in place of /api/region, /api/terrain.f32 and /api/imagery.jpg
(see vercel.json); tides and waves stay live through the functions in api/.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from .net import FetchError
from .regions import REGIONS, get_region
from .terrain import TerrainStore


def build(region_id: str, out: Path, data_dir: Path) -> Path:
    region = get_region(region_id)
    store = TerrainStore(region, data_dir)
    store.ensure()
    target = out / region.id
    target.mkdir(parents=True, exist_ok=True)
    payload = {"region": region.public(), "terrain": store.meta(), "demo": False}
    (target / "region.json").write_text(json.dumps(payload))
    (target / "terrain.f32").write_bytes(store.grid_bytes())
    image = store.imagery_bytes()
    if image is not None:
        (target / "imagery.jpg").write_bytes(image)
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tideline.build", description=__doc__.splitlines()[0])
    parser.add_argument("--region", default="santa-cruz", choices=sorted(REGIONS))
    parser.add_argument("--out", default="web/regions")
    parser.add_argument("--data-dir", default=os.environ.get("TIDELINE_DATA", "data"))
    args = parser.parse_args(argv)
    try:
        target = build(args.region, Path(args.out), Path(args.data_dir))
    except FetchError as err:
        print(f"Could not download terrain: {err}", file=sys.stderr)
        return 1
    print(f"Wrote {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
