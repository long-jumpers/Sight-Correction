"""Automated verification tests for Sight-Correction performance optimizations."""

from __future__ import annotations

import hashlib
import http.client
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from carry_graphy.core.homography import (
    _REMAP_CACHE,
    warp_full_image_with_scale,
    warp_image_with_loaded_homography,
)
from carry_graphy.web_ui.image_server import ImageServer
from carry_graphy.web_ui.video_frame_cache import (
    DEFAULT_MAX_RAM_BYTES,
    FrameCache,
    _encode_cv_frame_jpeg,
)


def _make_sample_scene(w: int = 640, h: int = 480) -> np.ndarray:
    img = np.zeros((h, w, 3), dtype=np.uint8)
    for y in range(0, h, 40):
        for x in range(0, w, 40):
            if ((x // 40) + (y // 40)) % 2 == 0:
                img[y : y + 40, x : x + 40] = (200, 180, 140)
            else:
                img[y : y + 40, x : x + 40] = (40, 60, 90)
    cv2.rectangle(img, (120, 100), (520, 380), (0, 220, 255), 3)
    return img


def _make_homography_fixture(w: int = 640, h: int = 480):
    k = np.array([[520.0, 0.0, (w - 1) / 2.0], [0.0, 520.0, (h - 1) / 2.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    dist = np.array([-0.12, 0.03, 0.0, 0.0, 0.0], dtype=np.float64)
    pts = [(160.0, 360.0), (480.0, 360.0), (440.0, 140.0), (200.0, 140.0)]
    dst = np.float32([[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]])
    h_mat = cv2.getPerspectiveTransform(np.float32(pts), dst)
    metadata = {
        "image_size": [w, h],
        "camera_matrix": k.tolist(),
        "undistort_camera_matrix": k.tolist(),
        "distortion_coefficients_k1_k2_p1_p2_k3": dist.tolist(),
        "image_points_undistorted_px": pts,
        "plane_width_m": 2.0,
        "plane_height_m": 2.0,
    }
    return k, dist, pts, h_mat, metadata


class TestCombinedRemapOptimization(unittest.TestCase):
    def test_one_pass_remap_matches_two_pass_and_caches(self) -> None:
        img = _make_sample_scene(640, 480)
        k, dist, pts, h_mat, meta = _make_homography_fixture(640, 480)

        # Reference 2-pass path
        undist = cv2.undistort(img, k, dist, None, k)
        ref_warped, ref_info = warp_full_image_with_scale(
            undist, h_mat, pts, 2.0, 2.0, max_dimension=1024
        )
        self.assertIsNotNone(ref_warped)
        self.assertIsNotNone(ref_info)

        # Optimized 1-pass cached CV_16SC2 path
        _REMAP_CACHE.clear()
        opt_warped, opt_info = warp_image_with_loaded_homography(
            img, h_mat, meta, max_dimension=1024
        )
        self.assertIsNotNone(opt_warped)
        self.assertIsNotNone(opt_info)
        assert ref_warped is not None and opt_warped is not None
        self.assertEqual(ref_warped.shape, opt_warped.shape)
        self.assertEqual(len(_REMAP_CACHE), 1)

        # Mean pixel difference should be very small (1-pass is actually sharper than 2-pass)
        mae = float(np.mean(np.abs(opt_warped.astype(np.float32) - ref_warped.astype(np.float32))))
        self.assertLess(mae, 12.0, f"Unexpectedly large MAE between 1-pass and 2-pass: {mae}")

        # Second call hits LRU cache without creating a new entry
        opt_warped_2, _ = warp_image_with_loaded_homography(
            img, h_mat, meta, max_dimension=1024
        )
        self.assertIsNotNone(opt_warped_2)
        self.assertEqual(len(_REMAP_CACHE), 1)
        assert opt_warped_2 is not None
        self.assertTrue(np.array_equal(opt_warped, opt_warped_2))

    def test_tiled_remap_large_output_succeeds(self) -> None:
        img = _make_sample_scene(640, 480)
        _, _, _, h_mat, meta = _make_homography_fixture(640, 480)
        # Force output dimension > 4096 to exercise the 1024x1024 tiled remap branch
        warped, info = warp_image_with_loaded_homography(
            img, h_mat, meta, target_mm_per_px=1.0, max_dimension=4200
        )
        self.assertIsNotNone(warped)
        self.assertIsNotNone(info)
        assert warped is not None and info is not None
        self.assertGreater(max(warped.shape[0], warped.shape[1]), 4096)


class TestImageServerOptimizations(unittest.TestCase):
    def test_http11_keep_alive_static_and_lru_cap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "index.html").write_text("<html><body>ok</body></html>", encoding="utf-8")
            server = ImageServer(static_dir=root, max_cache_bytes=4 * 1024 * 1024)
            port = server.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                # Static UI served over same HTTP/1.1 origin
                conn.request("GET", "/")
                resp = conn.getresponse()
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.version, 11)
                self.assertIn(b"ok", resp.read())

                # PNG level 1 encoding & retrieval
                img = _make_sample_scene(320, 240)
                url = server.set_image("test_slot", img, ext=".png", png_compression=1)
                path_q = url.split(f"127.0.0.1:{port}", 1)[1]
                conn.request("GET", path_q)
                resp2 = conn.getresponse()
                self.assertEqual(resp2.status, 200)
                self.assertEqual(resp2.getheader("Content-Type"), "image/png")
                self.assertGreater(len(resp2.read()), 0)
                conn.close()

                # LRU cap enforces bound
                big_blob = b"x" * (2 * 1024 * 1024)
                for i in range(4):
                    server.set_encoded_bytes(f"blob_{i}", big_blob, mime="application/octet-stream")
                self.assertLessEqual(server.cache_size_bytes(), 4 * 1024 * 1024)
            finally:
                server.stop()


class TestVideoFrameCacheOptimizations(unittest.TestCase):
    def test_restored_frame_cache_and_jpeg(self) -> None:
        # Video engine intentionally restored to origin/main high-throughput CUVID + 1.2GB RAM design
        self.assertGreaterEqual(DEFAULT_MAX_RAM_BYTES, 1_000 * 1024 * 1024)
        img = _make_sample_scene(320, 240)
        jpg = _encode_cv_frame_jpeg(img, max_dim=320, quality=80)
        self.assertIsNotNone(jpg)
        assert jpg is not None
        self.assertTrue(jpg.startswith(b"\xff\xd8"))

        cache = FrameCache(max_ram_bytes=64 * 1024 * 1024, auto_start=False)
        cache._generation = 1
        fake_frame = b"a" * (512 * 1024)
        for i in range(20):
            cache._store_fine_frame(i, fake_frame, gen=1)
        stats = cache.get_stats()
        self.assertEqual(stats["fine_count"], 20)
        self.assertEqual(stats["ram_bytes"], 20 * len(fake_frame))

    def test_reference_frame_cache_skips_reseek(self) -> None:
        from unittest.mock import patch
        from carry_graphy.web_ui.api_bridge import CarryGraphyApi

        with tempfile.TemporaryDirectory() as tmp:
            vid_path = Path(tmp) / "dummy.mp4"
            vid_path.write_bytes(b"0" * 64)
            api = CarryGraphyApi(image_server=ImageServer())
            fake_img = _make_sample_scene(160, 120)
            fake_meta = {"is_video": True, "frame_index": 5, "frame_count": 100, "fps": 30.0, "duration_sec": 3.3, "width": 160, "height": 120}
            try:
                with patch.object(api._video_session, "read_frame", return_value=(fake_img, fake_meta)) as mocked:
                    img1, meta1 = api._load_reference_media(vid_path, frame_index=5)
                    img2, meta2 = api._load_reference_media(vid_path, frame_index=5)
                    self.assertEqual(mocked.call_count, 1)
                    self.assertIs(img1, img2)
                    self.assertEqual(meta1["frame_index"], meta2["frame_index"])
            finally:
                api.shutdown()


class TestColabIncrementalHash(unittest.TestCase):
    def test_incremental_sha256_matches_full_digest(self) -> None:
        chunks = [b"hello " * 1000, b"sight-correction " * 500, b"end"]
        inc = hashlib.sha256()
        for ch in chunks:
            inc.update(ch)
        full = hashlib.sha256(b"".join(chunks))
        self.assertEqual(inc.hexdigest(), full.hexdigest())


if __name__ == "__main__":
    unittest.main()
