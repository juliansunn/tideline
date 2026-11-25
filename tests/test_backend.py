import io
import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

from tideline import tides, waves
from tideline.net import FetchError
from tideline.regions import SANTA_CRUZ
from tideline.server import App, serve
from tideline.terrain import TerrainStore, decode_float_tiff, fill_gaps, grid_shape

NDBC_SAMPLE = """#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE
#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft
2026 09 30 21 10 310  6.0  8.0    MM    MM    MM  MM 1009.8  14.4  16.8  14.0   MM   MM    MM
2026 09 30 20 50 310  6.0  7.0   2.6    10   7.8 314 1010.0  14.5  16.8  14.1   MM   MM    MM
"""

NOAA_HILO = {
    "predictions": [
        {"t": "2026-10-01 10:21", "v": "1.073", "type": "H"},
        {"t": "2026-10-01 14:08", "v": "0.893", "type": "L"},
        {"t": "2026-10-01 20:39", "v": "1.727", "type": "H"},
        {"t": "2026-10-02 04:28", "v": "-0.021", "type": "L"},
    ]
}


class TideTests(unittest.TestCase):
    def test_parse_and_interpolate(self):
        rows = tides.parse_predictions(NOAA_HILO)
        self.assertEqual(rows[0]["kind"], "H")
        turns = [tides.Turn(r["t"], r["h"], r["kind"]) for r in rows]
        self.assertEqual(tides.height_between_turns(turns, turns[3].t), -0.021)
        mid = (turns[2].t + turns[3].t) / 2
        self.assertAlmostEqual(tides.height_between_turns(turns, mid), (1.727 - 0.021) / 2, places=6)
        self.assertIsNone(tides.height_between_turns(turns, turns[0].t - 1))
        curve = tides.curve_from_turns(turns)
        self.assertTrue(all(-0.03 <= p["h"] <= 1.73 for p in curve))

    def test_noaa_error_is_raised(self):
        with self.assertRaises(FetchError):
            tides.parse_predictions({"error": {"message": "No Predictions data was found."}})

    def test_subordinate_station_falls_back_to_cosine_curve(self):
        def fake(url, params, **kw):
            if params["interval"] == "6":
                return {"error": {"message": "interval not supported"}}
            return NOAA_HILO
        from datetime import datetime, timezone
        with mock.patch.object(tides, "get_json", side_effect=fake):
            win = tides.tide_window("9413745", now=datetime(2026, 10, 1, 16, tzinfo=timezone.utc), before_h=6, after_h=12)
        self.assertIn("cosine", win["method"])
        self.assertGreater(len(win["curve"]), 50)


class WaveTests(unittest.TestCase):
    def test_parse_skips_rows_without_waves(self):
        obs = waves.parse_ndbc(NDBC_SAMPLE)
        self.assertEqual(obs["hs"], 2.6)
        self.assertEqual(obs["period"], 10)
        self.assertEqual(obs["direction"], 314)

    def test_stockdon_matches_hand_calculation(self):
        # H0 1.3 m, T 10 s, slope 0.045: intermediate beach.
        r = waves.stockdon_r2(1.3, 10, 0.045)
        l0 = 9.81 * 100 / (2 * 3.141592653589793)
        hl = (1.3 * l0) ** 0.5
        expected = 1.1 * (0.35 * 0.045 * hl + ((hl * (0.563 * 0.045 ** 2 + 0.004)) ** 0.5) / 2)
        self.assertAlmostEqual(r["r2"], expected, places=9)
        self.assertTrue(0.3 < r["r2"] < 0.5)  # ~0.4 m for a 1.3 m, 10 s swell on a 1:22 beach
        self.assertEqual(waves.stockdon_r2(0, 10, 0.05)["r2"], 0.0)


class TerrainTests(unittest.TestCase):
    def test_grid_is_roughly_square_cells(self):
        w, h = grid_shape(SANTA_CRUZ)
        self.assertEqual(w, 1280)
        self.assertTrue(580 < h < 620)

    def test_float_tiff_round_trip_and_nodata(self):
        arr = np.array([[1.5, -3.4028235e38], [2.0, -10.25]], dtype=np.float32)
        buf = io.BytesIO()
        Image.fromarray(arr, mode="F").save(buf, format="TIFF", compression="tiff_lzw")
        out = decode_float_tiff(buf.getvalue())
        self.assertTrue(np.isnan(out[0, 1]))
        self.assertAlmostEqual(float(out[1, 1]), -10.25, places=4)
        filled = fill_gaps(out)
        self.assertFalse(np.isnan(filled).any())
        self.assertAlmostEqual(float(filled[0, 1]), (1.5 + -10.25) / 2, places=4)

    def test_store_shifts_nothing_it_is_given_and_reports_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TerrainStore(SANTA_CRUZ, Path(tmp))
            grid = np.zeros((4, 8), dtype=np.float32)
            grid[0, 0] = 3.0
            store.save_grid(grid, {"sources": ["test"]})
            meta = store.meta()
            self.assertEqual((meta["width"], meta["height"]), (8, 4))
            self.assertEqual(len(store.grid_bytes()), 8 * 4 * 4)


class ServerTests(unittest.TestCase):
    def test_demo_server_serves_every_route(self):
        from tideline.demo import synthetic_elevation
        with tempfile.TemporaryDirectory() as tmp:
            store = TerrainStore(SANTA_CRUZ, Path(tmp))
            store.save_grid(synthetic_elevation(SANTA_CRUZ), {"sources": ["demo"]})
            httpd = serve(App(SANTA_CRUZ, store, demo_mode=True), "127.0.0.1", 0)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                region = json.load(urllib.request.urlopen(base + "/api/region"))
                self.assertTrue(region["demo"])
                w, h = region["terrain"]["width"], region["terrain"]["height"]
                body = urllib.request.urlopen(base + "/api/terrain.f32").read()
                self.assertEqual(len(body), w * h * 4)
                t = json.load(urllib.request.urlopen(base + "/api/tides"))
                self.assertGreater(len(t["curve"]), 100)
                wv = json.load(urllib.request.urlopen(base + "/api/waves"))
                self.assertEqual(wv["shelter"], SANTA_CRUZ.shelter)
                html = urllib.request.urlopen(base + "/").read()
                self.assertIn(b"<canvas", html)
                with self.assertRaises(urllib.error.HTTPError):
                    urllib.request.urlopen(base + "/../tideline/server.py")
                with self.assertRaises(urllib.error.HTTPError) as err:
                    urllib.request.urlopen(base + "/api/imagery.jpg")
                self.assertEqual(err.exception.code, 404)
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main()
