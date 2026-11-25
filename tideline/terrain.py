"""Seamless land + seafloor elevation and aerial imagery for a region.

Elevation: NOAA NCEI's DEM mosaic image service, restricted to the CUDEM
1/9 arc-second (~3 m) topobathy tiles where they exist, falling back to any
NAVD88 coastal DEM for gaps. Heights are shifted from NAVD88 to MLLW so they
compare directly with tide predictions.

Imagery: USGS NAIP aerial photography (public domain), used only as a texture.
"""

from __future__ import annotations

import io
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

from .net import FetchError, get_bytes, get_json
from .regions import Region

DEM_SERVICE = "https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_all/ImageServer/exportImage"
NAIP_SERVICE = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage"
CUDEM_RULE = {"where": "Name LIKE 'ncei19%'"}
NAVD88_RULE = {"where": "VerticalDatum = 'NAVD 88'"}
NODATA_LIMIT = 1.0e5
METRES_PER_DEG_LAT = 111_132.0


def grid_shape(region: Region) -> tuple[int, int]:
    """(width, height) giving roughly square cells for the region's box."""
    west, south, east, north = region.bbox
    mid_lat = math.radians((south + north) / 2)
    width_m = (east - west) * METRES_PER_DEG_LAT * math.cos(mid_lat)
    height_m = (north - south) * METRES_PER_DEG_LAT
    width = region.grid_width
    return width, max(2, round(width * height_m / width_m))


def cell_size_m(region: Region, shape: tuple[int, int]) -> tuple[float, float]:
    west, south, east, north = region.bbox
    mid_lat = math.radians((south + north) / 2)
    width, height = shape
    return (
        (east - west) * METRES_PER_DEG_LAT * math.cos(mid_lat) / width,
        (north - south) * METRES_PER_DEG_LAT / height,
    )


def _export(service: str, region: Region, size: tuple[int, int], extra: dict) -> tuple[bytes, dict]:
    west, south, east, north = region.bbox
    params = {
        "bbox": f"{west},{south},{east},{north}",
        "bboxSR": 4326,
        "imageSR": 4326,
        "size": f"{size[0]},{size[1]}",
        "f": "json",
        **extra,
    }
    meta = get_json(service, params, timeout=90)
    if "error" in meta:
        raise FetchError(f"Image service error: {meta['error'].get('message', meta['error'])}")
    href = meta.get("href")
    if not href:
        raise FetchError("Image service returned no image")
    return get_bytes(href, timeout=180), meta


def decode_float_tiff(data: bytes) -> np.ndarray:
    """Single-band float32 GeoTIFF -> 2D float array, NaN where there is no data."""
    with Image.open(io.BytesIO(data)) as img:
        if img.mode not in ("F", "I;16", "I;16S", "I"):
            img = img.convert("F")
        arr = np.asarray(img, dtype=np.float32).copy()
    arr[~np.isfinite(arr) | (np.abs(arr) > NODATA_LIMIT)] = np.nan
    return arr


def fill_gaps(arr: np.ndarray, max_passes: int = 512) -> np.ndarray:
    """Fill NaN cells from their neighbours, growing inward until none remain."""
    out = arr.copy()
    for _ in range(max_passes):
        holes = np.isnan(out)
        if not holes.any():
            break
        padded = np.pad(out, 1, mode="edge")
        stack = np.stack([
            padded[:-2, 1:-1], padded[2:, 1:-1], padded[1:-1, :-2], padded[1:-1, 2:],
        ])
        with np.errstate(invalid="ignore"):
            counts = np.sum(~np.isnan(stack), axis=0)
            sums = np.nansum(stack, axis=0)
        fillable = holes & (counts > 0)
        out[fillable] = sums[fillable] / counts[fillable]
    if np.isnan(out).any():
        out[np.isnan(out)] = 0.0
    return out


def fetch_elevation(region: Region) -> tuple[np.ndarray, dict]:
    shape = grid_shape(region)
    common = {
        "format": "tiff",
        "pixelType": "F32",
        "interpolation": "RSP_BilinearInterpolation",
        "noDataInterpretation": "esriNoDataMatchAny",
    }
    sources = []
    data, meta = _export(DEM_SERVICE, region, shape, {**common, "mosaicRule": json.dumps(CUDEM_RULE)})
    grid = decode_float_tiff(data)
    sources.append("NOAA NCEI CUDEM 1/9 arc-second topobathy (NAVD88)")
    if np.isnan(grid).mean() > 0.001:
        try:
            data2, _ = _export(DEM_SERVICE, region, shape, {**common, "mosaicRule": json.dumps(NAVD88_RULE)})
            backup = decode_float_tiff(data2)
            gaps = np.isnan(grid) & ~np.isnan(backup)
            grid[gaps] = backup[gaps]
            sources.append("NOAA NCEI coastal DEMs (NAVD88) for gaps")
        except FetchError:
            pass
    missing = float(np.isnan(grid).mean())
    if missing > 0.5:
        raise FetchError("The elevation service returned mostly empty data for this area")
    grid = fill_gaps(grid)
    grid = grid + region.datums.navd88  # NAVD88 -> metres above MLLW
    extent = meta.get("extent") or {}
    return grid.astype(np.float32), {
        "sources": sources,
        "filled_fraction": missing,
        "extent": [extent.get("xmin"), extent.get("ymin"), extent.get("xmax"), extent.get("ymax")],
    }


def fetch_imagery(region: Region, width: int) -> bytes:
    w = min(width, 4000)
    h = max(2, round(w * grid_shape(region)[1] / grid_shape(region)[0]))
    data, _ = _export(NAIP_SERVICE, region, (w, h), {"format": "jpg", "compressionQuality": 85})
    with Image.open(io.BytesIO(data)) as img:
        img.verify()
    return data


class TerrainStore:
    """Fetches once, then serves from the data directory."""

    def __init__(self, region: Region, data_dir: Path):
        self.region = region
        self.dir = data_dir / region.id
        self.dir.mkdir(parents=True, exist_ok=True)

    @property
    def _grid_path(self) -> Path:
        return self.dir / "elevation_mllw.f32"

    @property
    def _meta_path(self) -> Path:
        return self.dir / "elevation.json"

    @property
    def _image_path(self) -> Path:
        return self.dir / "imagery.jpg"

    def ensure(self, log=print) -> dict:
        if not (self._grid_path.exists() and self._meta_path.exists()):
            log(f"Downloading elevation for {self.region.name} from NOAA NCEI…")
            grid, info = fetch_elevation(self.region)
            self.save_grid(grid, info)
            log(f"  {grid.shape[1]}×{grid.shape[0]} cells, {grid.min():.1f} m to {grid.max():.1f} m (MLLW)")
        if not self._image_path.exists():
            log("Downloading USGS NAIP aerial imagery…")
            try:
                self._image_path.write_bytes(fetch_imagery(self.region, self.region.grid_width * 2))
            except (FetchError, OSError) as err:
                log(f"  Imagery unavailable ({err}); the viewer will shade terrain instead.")
        return self.meta()

    def save_grid(self, grid: np.ndarray, info: dict) -> None:
        height, width = grid.shape
        grid.astype("<f4").tofile(self._grid_path)
        dx, dy = cell_size_m(self.region, (width, height))
        meta = {
            "width": width,
            "height": height,
            "cell_m": [dx, dy],
            "min": float(grid.min()),
            "max": float(grid.max()),
            "datum": "MLLW",
            **info,
        }
        self._meta_path.write_text(json.dumps(meta, indent=2))

    def meta(self) -> dict:
        meta = json.loads(self._meta_path.read_text())
        meta["imagery"] = self._image_path.exists()
        return meta

    def grid_bytes(self) -> bytes:
        return self._grid_path.read_bytes()

    def imagery_bytes(self) -> bytes | None:
        return self._image_path.read_bytes() if self._image_path.exists() else None
