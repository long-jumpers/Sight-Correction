"""Regression tests for Carry-Graphy core geometry, I/O, and safety fixes."""

from __future__ import annotations

import struct
import tempfile
import threading
import unittest
from pathlib import Path

import cv2
import numpy as np

from carry_graphy.core.board import BoardSpec, generate_board_image, save_board_image
from carry_graphy.core.calibration import (
    CalibrationCancelledError,
    _compute_max_in_flight,
    build_worker_config,
    resolve_calibration_worker_count,
    run_calibration,
)
from carry_graphy.core.calibration_io import (
    check_radial_monotonicity,
    evaluate_calibration_diagnostics,
    load_calibration_file,
    write_calibration_summary,
)
from carry_graphy.core.homography import (
    HomographyPointError,
    align_to_center_crop,
    align_to_reference_resolution,
    build_metadata,
    compute_homography,
    homography_bundle_path,
    save_homography,
    warp_full_image_for_preview,
)
from carry_graphy.core.settings import SettingsStore
from carry_graphy.web_ui.api_bridge import CarryGraphyApi, _derive_homography_output_dir


class TestBoardGeneration(unittest.TestCase):
    def test_png_phys_chunk_and_dimensions(self) -> None:
        spec = BoardSpec(
            squares_x=5,
            squares_y=4,
            square_length=30.0,
            marker_length=22.0,
            dictionary="DICT_4X4_50",
            dpi=300,
        )
        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "board_300dpi.png"
            image = save_board_image(spec, out_path)
            raw = out_path.read_bytes()
            idx = raw.find(b"pHYs")
            self.assertNotEqual(idx, -1, "PNG pHYs chunk must be present")
            ppm_x, ppm_y, unit = struct.unpack(">IIB", raw[idx + 4 : idx + 13])
            self.assertEqual(unit, 1)
            self.assertEqual(ppm_x, 11811)
            self.assertEqual(ppm_y, 11811)

            expected = generate_board_image(spec)
            self.assertEqual(image.shape, expected.shape)


class TestCalibrationIOAndSafety(unittest.TestCase):
    def test_rational_8coeff_preserved_and_monotonicity(self) -> None:
        camera_matrix = np.array(
            [[1400.0, 0.0, 959.5], [0.0, 1400.0, 539.5], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )
        dist8 = np.array([-0.15, 0.03, 0.0005, -0.0005, 0.0, 0.05, 0.01, 0.0], dtype=np.float64)
        with tempfile.TemporaryDirectory() as tmp:
            npz_path = Path(tmp) / "calibration.npz"
            np.savez(
                npz_path,
                camera_matrix=camera_matrix,
                distortion_coefficients=dist8,
                image_size=np.array([1920, 1080], dtype=np.int32),
                reprojection_rmse=np.array([0.12], dtype=np.float64),
            )
            loaded = load_calibration_file(npz_path)
            loaded_dist = np.asarray(loaded["distortion"], dtype=np.float64)
            self.assertEqual(len(loaded_dist), 8)
            np.testing.assert_allclose(loaded_dist, dist8)

        is_mono, min_deriv, _ = check_radial_monotonicity(camera_matrix, dist8, (1920, 1080))
        self.assertTrue(is_mono)
        self.assertGreater(min_deriv, 0.0)

        bad_dist = np.array([-2.0, 0.0, 0.0, 0.0, 0.0], dtype=np.float64)
        is_mono_bad, _, _ = check_radial_monotonicity(camera_matrix, bad_dist, (1920, 1080))
        self.assertFalse(is_mono_bad)

    def test_principal_point_center_is_w_minus_1_half(self) -> None:
        camera_matrix = np.array(
            [[1400.0, 0.0, 959.5], [0.0, 1400.0, 539.5], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )
        dist = np.zeros(5, dtype=np.float64)
        diag = evaluate_calibration_diagnostics(camera_matrix, dist, 1920, 1080, rmse=0.1)
        self.assertAlmostEqual(diag["principal_point"]["dx_px"], 0.0, places=9)
        self.assertAlmostEqual(diag["principal_point"]["dy_px"], 0.0, places=9)

    def test_calibration_cancelled_error_is_base_exception(self) -> None:
        self.assertTrue(issubclass(CalibrationCancelledError, BaseException))
        self.assertFalse(issubclass(CalibrationCancelledError, Exception))

        cancel = threading.Event()
        cancel.set()
        with tempfile.TemporaryDirectory() as tmp:
            video_path = Path(tmp) / "tiny.mp4"
            writer = cv2.VideoWriter(
                str(video_path),
                cv2.VideoWriter_fourcc(*"mp4v"),
                30.0,
                (320, 240),
            )
            self.assertTrue(writer.isOpened())
            blank = np.zeros((240, 320, 3), dtype=np.uint8)
            for _ in range(3):
                writer.write(blank)
            writer.release()

            config = {
                "video": str(video_path),
                "output": str(Path(tmp)),
                "output_filename": "calibration.npz",
                "squares_x": 7,
                "squares_y": 5,
                "square_length": 30.0,
                "marker_length": 22.0,
                "dictionary": "DICT_4X4_50",
                "top_n": 30,
                "stride": 5,
                "blur_threshold": 30.0,
                "min_corners": 8,
                "max_frames": 0,
                "low_coverage": 0.4,
            }
            with self.assertRaises(CalibrationCancelledError):
                run_calibration(config, lambda _event: None, cancel_event=cancel)

    def test_build_worker_config_k3_mode(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dummy_video = Path(tmp) / "v.mp4"
            dummy_video.write_bytes(b"0")
            base = {
                "video": str(dummy_video),
                "output": tmp,
                "squares_x": "7",
                "squares_y": "5",
                "square_length": "30",
                "marker_length": "22",
                "dictionary": "DICT_4X4_50",
                "top_n": "30",
                "stride": "5",
                "blur_threshold": "30",
                "min_corners": "8",
                "max_frames": "0",
                "low_coverage": "0.40",
            }
            self.assertEqual(build_worker_config({**base, "k3_mode": "fixed"})["k3_mode"], "fixed")
            self.assertEqual(build_worker_config({**base, "k3_mode": "auto"})["k3_mode"], "auto")
            self.assertEqual(build_worker_config({**base, "k3_mode": "invalid"})["k3_mode"], "auto")

    def test_calibration_fixed_k3_produces_zero(self) -> None:
        from carry_graphy.core.calibration import _build_charuco_board, _calibration_run_solver, _CalibrationCandidate

        _, board = _build_charuco_board("DICT_4X4_50", 7, 5, 30.0, 22.0)
        obj_pts = np.asarray(
            board.getChessboardCorners() if hasattr(board, "getChessboardCorners") else board.chessboardCorners,
            dtype=np.float32,
        )
        k_true = np.array([[1000.0, 0.0, 640.0], [0.0, 1000.0, 360.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        dist_true = np.array([-0.1, 0.02, 0.0, 0.0, 0.05], dtype=np.float64)
        candidates = []
        poses = [
            (np.array([0.2, 0.1, 0.0]), np.array([-100.0, -70.0, 450.0])),
            (np.array([-0.2, 0.15, 0.1]), np.array([-80.0, -60.0, 500.0])),
            (np.array([0.1, -0.2, -0.1]), np.array([-110.0, -50.0, 420.0])),
            (np.array([0.0, 0.0, 0.25]), np.array([-90.0, -80.0, 480.0])),
        ]
        for idx, (rvec, tvec) in enumerate(poses):
            proj, _ = cv2.projectPoints(obj_pts, rvec, tvec, k_true, dist_true)
            ids = np.arange(len(obj_pts), dtype=np.int32).reshape(-1, 1)
            candidates.append(
                _CalibrationCandidate(
                    frame_index=idx * 5,
                    sharpness=100.0,
                    coverage=0.8,
                    boundary_count=len(obj_pts),
                    boundary_fraction=0.0,
                    score=1.0,
                    corners=proj.astype(np.float32),
                    ids=ids,
                )
            )
        _, _, dist_fixed, _, _ = _calibration_run_solver(candidates, board, (1280, 720), cv2.CALIB_FIX_K3)
        self.assertEqual(float(dist_fixed.ravel()[4]), 0.0)


class TestHomography(unittest.TestCase):
    def test_align_to_reference_resolution_pixel_center(self) -> None:
        k = np.array(
            [[1000.0, 0.0, 959.5], [0.0, 1000.0, 539.5], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )
        img = np.zeros((10, 10, 3), dtype=np.uint8)
        _, k_scaled, _ = align_to_reference_resolution(img, k, (3840, 2160), (1920, 1080))
        self.assertAlmostEqual(k_scaled[0, 0], 2000.0, places=9)
        self.assertAlmostEqual(k_scaled[1, 1], 2000.0, places=9)
        self.assertAlmostEqual(k_scaled[0, 2], 1919.5, places=9)
        self.assertAlmostEqual(k_scaled[1, 2], 1079.5, places=9)

    def test_compute_homography_winding_and_area(self) -> None:
        ccw = [(100.0, 500.0), (500.0, 500.0), (500.0, 100.0), (100.0, 100.0)]
        matrix, _, _ = compute_homography(ccw, 2.0, 1.5)
        self.assertEqual(matrix.shape, (3, 3))
        self.assertTrue(np.isfinite(matrix).all())

        cw = [(100.0, 500.0), (100.0, 100.0), (500.0, 100.0), (500.0, 500.0)]
        with self.assertRaises(HomographyPointError) as ctx:
            compute_homography(cw, 2.0, 1.5)
        self.assertIn("時計回り", str(ctx.exception))

        tiny = [(10.0, 13.0), (13.0, 13.0), (13.0, 10.0), (10.0, 10.0)]
        with self.assertRaises(HomographyPointError):
            compute_homography(tiny, 2.0, 1.5)

    def test_warp_preview_standard_tall_lane_and_horizon(self) -> None:
        img = np.full((1080, 1920, 3), 128, dtype=np.uint8)
        cv2.rectangle(img, (200, 300), (1700, 950), (200, 180, 120), 4)

        # 1. Standard perspective quad
        std_pts = [(300.0, 900.0), (1600.0, 900.0), (1400.0, 400.0), (500.0, 400.0)]
        warped_std = warp_full_image_for_preview(img, std_pts, 2.0, 1.5)
        self.assertIsNotNone(warped_std)
        assert warped_std is not None
        self.assertLessEqual(max(warped_std.shape[:2]), 2400)

        # 2. Tall lane (0.5m x 15m -> h_px > 20000 before scaling)
        tall_pts = [(600.0, 950.0), (1300.0, 950.0), (1100.0, 300.0), (800.0, 300.0)]
        warped_tall = warp_full_image_for_preview(img, tall_pts, 0.5, 15.0)
        self.assertIsNotNone(warped_tall)
        assert warped_tall is not None
        self.assertLessEqual(max(warped_tall.shape[:2]), 2400)

        # 3. Oblique quad where the vanishing line cuts through the top of the image
        oblique_pts = [(200.0, 1000.0), (1720.0, 1000.0), (1120.0, 560.0), (800.0, 560.0)]
        warped_oblique = warp_full_image_for_preview(img, oblique_pts, 2.0, 6.0)
        self.assertIsNotNone(warped_oblique)
        assert warped_oblique is not None
        self.assertLessEqual(max(warped_oblique.shape[:2]), 2400)
        self.assertGreater(min(warped_oblique.shape[:2]), 100)

    def test_save_homography_plain_npy_and_bundle_normalized(self) -> None:
        pts = [(100.0, 500.0), (500.0, 500.0), (500.0, 100.0), (100.0, 100.0)]
        H, src, dst = compute_homography(pts, 2.0, 1.5)
        K = np.array([[1000.0, 0.0, 320.0], [0.0, 1000.0, 240.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        P = np.array([[850.0, 0.0, 310.0], [0.0, 850.0, 235.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        dist = np.zeros(5, dtype=np.float64)
        with tempfile.TemporaryDirectory() as tmp:
            out_npy = Path(tmp) / "homography_matrix.npy"
            meta = build_metadata(
                image_size=(640, 480),
                image_path=Path(tmp) / "ref.png",
                camera_matrix=K,
                undistort_camera_matrix=P,
                calibration_camera_matrix=K,
                calibration_image_size=(640, 480),
                image_alignment={"mode": "same_resolution"},
                distortion=dist,
                source=src,
                destination=dst,
                width_m=2.0,
                height_m=1.5,
            )
            txt_path = save_homography(out_npy, H, meta)
            self.assertTrue(txt_path.is_file())

            loaded_npy = np.load(out_npy, allow_pickle=False)
            self.assertEqual(loaded_npy.shape, (3, 3))
            self.assertEqual(loaded_npy.dtype, np.float64)
            np.testing.assert_allclose(loaded_npy, H)

            with np.load(homography_bundle_path(out_npy), allow_pickle=False) as bundle:
                self.assertIn("undistort_camera_matrix", bundle.files)
                self.assertIn("homography_matrix_normalized", bundle.files)
                np.testing.assert_allclose(bundle["undistort_camera_matrix"], P)
                np.testing.assert_allclose(bundle["homography_matrix_normalized"], H @ P)

    def test_align_to_center_crop_and_sibling_output_dir(self) -> None:
        k = np.array(
            [[1000.0, 0.0, 959.5], [0.0, 1000.0, 539.5], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )
        img = np.zeros((10, 10, 3), dtype=np.uint8)
        _, k_crop, align = align_to_center_crop(img, k, (3840, 2880), (1920, 1080))
        self.assertEqual(align["mode"], "calibration_intrinsics_center_crop")
        self.assertAlmostEqual(k_crop[0, 0], 2000.0, places=9)
        self.assertAlmostEqual(k_crop[1, 1], 2000.0, places=9)
        self.assertAlmostEqual(k_crop[0, 2], 1919.5, places=9)
        self.assertAlmostEqual(k_crop[1, 2], 1439.5, places=9)

        with tempfile.TemporaryDirectory() as tmp:
            cal_dir = Path(tmp) / "calibration"
            cal_dir.mkdir()
            self.assertEqual(_derive_homography_output_dir(cal_dir, is_file=False), cal_dir.resolve())
            self.assertEqual(
                _derive_homography_output_dir(cal_dir / "calibration.npz", is_file=True),
                cal_dir.resolve(),
            )

    def test_write_calibration_summary_includes_metadata(self) -> None:
        k = np.array([[1000.0, 0.0, 320.0], [0.0, 1000.0, 240.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        dist = np.zeros(5, dtype=np.float64)
        with tempfile.TemporaryDirectory() as tmp:
            summary_path = write_calibration_summary(
                Path(tmp),
                {"camera_matrix": k, "distortion": dist, "width": 640, "height": 480, "rmse": 0.1},
                extra_metadata={
                    "timestamp": "2026-12-13T16:15:00+09:00",
                    "video_file": "sample.mp4",
                    "selected_count": 10,
                    "candidate_count": 20,
                    "selected_frame_indices": [0, 5, 10],
                    "union_coverage": 0.65,
                    "k3_fixed": False,
                    "fallback_used": False,
                    "opencv_version": "5.0.0",
                },
            )
            text = summary_path.read_text(encoding="utf-8")
            self.assertIn("実験メタデータ:", text)
            self.assertIn("sample.mp4", text)


class TestSettingsAtomicSave(unittest.TestCase):
    def test_settings_round_trip_without_temp_residue(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings_path = Path(tmp) / "settings.json"
            store = SettingsStore(settings_path)
            ok = store.save({"calibration": {"video": "test.mp4"}, "loupe_enabled": True})
            self.assertTrue(ok)
            loaded = store.load()
            self.assertEqual(loaded["calibration"]["video"], "test.mp4")
            self.assertTrue(loaded["loupe_enabled"])
            tmp_files = list(Path(tmp).glob("*.tmp"))
            self.assertEqual(tmp_files, [])


class TestCalibrationCpuAndMemory(unittest.TestCase):
    def test_resolve_worker_count_modes_and_cap(self) -> None:
        self.assertEqual(resolve_calibration_worker_count("eco", logical_cpus=8), 2)
        self.assertEqual(resolve_calibration_worker_count("standard", logical_cpus=8), 5)
        self.assertEqual(resolve_calibration_worker_count("max", logical_cpus=8), 8)

        self.assertEqual(resolve_calibration_worker_count("eco", logical_cpus=24), 6)
        self.assertEqual(resolve_calibration_worker_count("standard", logical_cpus=24), 16)
        self.assertEqual(resolve_calibration_worker_count("max", logical_cpus=24), 24)

        self.assertEqual(resolve_calibration_worker_count("max", logical_cpus=64), 32)
        self.assertEqual(resolve_calibration_worker_count("unknown", logical_cpus=8), 5)
        self.assertEqual(resolve_calibration_worker_count("eco", logical_cpus=1), 1)

    def test_compute_max_in_flight_respects_ram_budget(self) -> None:
        frame_4k_bytes = 3840 * 2160 * 3  # ~24.9 MB
        # 8 GB RAM -> 3% ~ 245 MB -> ~9 frames (capped below 24*2=48)
        cap_8gb = _compute_max_in_flight(24, frame_4k_bytes, total_ram_bytes=8 * 1024**3)
        self.assertGreaterEqual(cap_8gb, 2)
        self.assertLessEqual(cap_8gb, 12)

        # 32 GB RAM -> budget capped at 512 MB -> ~20 frames
        cap_32gb = _compute_max_in_flight(24, frame_4k_bytes, total_ram_bytes=32 * 1024**3)
        self.assertGreater(cap_32gb, cap_8gb)
        self.assertLessEqual(cap_32gb, 24)

        # 1080p frames with 8 workers -> bounded at worker_count * 2 = 16
        frame_1080p_bytes = 1920 * 1080 * 3
        cap_1080p = _compute_max_in_flight(8, frame_1080p_bytes, total_ram_bytes=16 * 1024**3)
        self.assertEqual(cap_1080p, 16)


class TestHomographyVideoReference(unittest.TestCase):
    def test_video_frame_preview_and_prepare(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_path = Path(tmp) / "ref.avi"
            writer = cv2.VideoWriter(
                str(video_path),
                cv2.VideoWriter_fourcc(*"MJPG"),
                10.0,
                (320, 240),
            )
            self.assertTrue(writer.isOpened())
            try:
                for idx in range(6):
                    frame = np.full((240, 320, 3), idx * 40, dtype=np.uint8)
                    writer.write(frame)
            finally:
                writer.release()

            api = CarryGraphyApi()
            try:
                res0 = api.preview_reference_image(str(video_path), 0)
                self.assertTrue(res0["ok"])
                self.assertTrue(res0["is_video"])
                self.assertEqual(res0["frame_index"], 0)
                self.assertEqual(res0["frame_count"], 6)

                res3 = api.preview_video_frame(str(video_path), 3)
                self.assertTrue(res3["ok"])
                self.assertEqual(res3["frame_index"], 3)

                api._calibration_data = {
                    "width": 320,
                    "height": 240,
                    "camera_matrix": [[300.0, 0.0, 159.5], [0.0, 300.0, 119.5], [0.0, 0.0, 1.0]],
                    "distortion": [0.0, 0.0, 0.0, 0.0, 0.0],
                }
                prep = api.prepare_homography_image(str(video_path), None, 3)
                self.assertTrue(prep["ok"])
                self.assertEqual(prep["width"], 320)
                self.assertEqual(prep["height"], 240)
                assert api._undistorted_image is not None
                mean_val = float(np.mean(api._undistorted_image))
                self.assertGreater(mean_val, 95.0)
                self.assertLess(mean_val, 145.0)
            finally:
                api.shutdown()


if __name__ == "__main__":
    unittest.main()
