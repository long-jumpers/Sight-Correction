"""ChArUco video calibration engine.

The engine runs in a separate process (``integrated_app.py --calibration-worker``)
so that the GUI stays responsive. Progress is reported on stderr as
``PROGRESS {json}`` lines and the final summary is printed on stdout.
"""

from __future__ import annotations

import ctypes
import json
import math
import os
import sys
import threading
import time
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import cv2
import numpy as np

from ..paths import APP_DIR, DEFAULT_RESULTS_DIR, ENTRY_SCRIPT
from .calibration_io import check_radial_monotonicity

WORKER_FLAG = "--calibration-worker"
WORKER_DAEMON_FLAG = "--calibration-worker-daemon"
ARUCO_DICTIONARIES = (
    "DICT_4X4_50", "DICT_4X4_100", "DICT_5X5_50", "DICT_5X5_100",
    "DICT_6X6_50", "DICT_6X6_100", "DICT_7X7_50", "DICT_7X7_100",
)
VIDEO_EXTENSIONS = (".mp4", ".avi", ".mov", ".mkv", ".m4v")
CPU_MODES = ("eco", "standard", "max")
_MAX_WORKER_CAP = 32


def resolve_calibration_worker_count(
    cpu_mode: str = "standard",
    logical_cpus: int | None = None,
) -> int:
    """Resolve worker thread count for the given CPU mode ('eco', 'standard', 'max')."""
    total = max(1, int(logical_cpus) if logical_cpus is not None else (os.cpu_count() or 1))
    mode = str(cpu_mode or "standard").strip().lower()
    if mode == "eco":
        count = round(total * 0.25)
    elif mode == "max":
        count = total
    else:
        count = round(total * 0.65)
    return min(max(1, int(count)), _MAX_WORKER_CAP)


def _get_total_ram_bytes() -> int | None:
    """Return total physical RAM in bytes using OS standard APIs, or None if unavailable."""
    try:
        if sys.platform == "win32":
            class _MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = _MemoryStatusEx()
            stat.dwLength = ctypes.sizeof(_MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return int(stat.ullTotalPhys)
        elif hasattr(os, "sysconf"):
            page_size = os.sysconf("SC_PAGE_SIZE")
            phys_pages = os.sysconf("SC_PHYS_PAGES")
            if page_size > 0 and phys_pages > 0:
                return int(page_size) * int(phys_pages)
    except Exception:
        return None
    return None


def _compute_max_in_flight(
    worker_count: int,
    frame_nbytes: int,
    total_ram_bytes: int | None = None,
) -> int:
    """Bound concurrent decoded/in-flight frames based on RAM budget and frame byte size."""
    min_cap = 2
    max_cap = max(min_cap, worker_count * 2)
    if total_ram_bytes is None or total_ram_bytes <= 0:
        budget = 256 * 1024 * 1024
    else:
        budget = min(512 * 1024 * 1024, max(128 * 1024 * 1024, int(total_ram_bytes * 0.03)))
    frame_bytes = max(1, int(frame_nbytes))
    by_ram = max(1, budget // frame_bytes)
    return max(min_cap, min(max_cap, by_ram))


class CalibrationCancelledError(BaseException):
    """Raised when calibration is cancelled via cancel_event (never caught by except Exception)."""


@dataclass
class _CalibrationCandidate:
    frame_index: int
    sharpness: float
    coverage: float
    boundary_count: int
    boundary_fraction: float
    score: float
    corners: np.ndarray
    ids: np.ndarray
    thumb_jpeg: bytes | None = None


def _encode_thumb_jpeg(frame_bgr: np.ndarray, max_dim: int = 480) -> bytes | None:
    try:
        h, w = frame_bgr.shape[:2]
        longest = max(h, w)
        if longest > max_dim and max_dim > 0:
            scale = float(max_dim) / float(longest)
            thumb = cv2.resize(
                frame_bgr,
                (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                interpolation=cv2.INTER_AREA,
            )
        else:
            thumb = frame_bgr
        ok, buf = cv2.imencode(".jpg", thumb, [cv2.IMWRITE_JPEG_QUALITY, 82])
        return buf.tobytes() if ok else None
    except Exception:
        return None


CalibrationProgressCallback = Callable[[dict[str, object]], None]


def _emit_calibration_progress(
    callback: CalibrationProgressCallback | None,
    stage: str,
    overall: float | None,
    detail: str,
    *,
    indeterminate: bool = False,
    phase: float | None = None,
) -> None:
    if callback is None:
        return
    callback({
        "stage": stage,
        "overall": max(0.0, min(100.0, overall)) if overall is not None else None,
        "phase": phase,
        "detail": detail,
        "indeterminate": indeterminate,
    })


def _enable_opencl_safe() -> None:
    try:
        if hasattr(cv2, "ocl") and cv2.ocl.haveOpenCL():
            cv2.ocl.setUseOpenCL(True)
    except Exception:
        pass


def _build_charuco_board(
    dictionary_name: str,
    squares_x: int,
    squares_y: int,
    square_length: float,
    marker_length: float,
) -> tuple[Any, Any]:
    if not hasattr(cv2, "aruco"):
        raise RuntimeError("OpenCV ArUco module is missing; install opencv-contrib-python")
    dictionary_id = getattr(cv2.aruco, dictionary_name, None)
    if dictionary_id is None:
        raise ValueError(f"Unknown ArUco dictionary: {dictionary_name}")
    aruco = cv2.aruco
    dictionary = aruco.getPredefinedDictionary(dictionary_id)
    if hasattr(aruco, "CharucoBoard"):
        board = aruco.CharucoBoard((squares_x, squares_y), square_length, marker_length, dictionary)
    else:
        board = aruco.CharucoBoard_create(squares_x, squares_y, square_length, marker_length, dictionary)
    return dictionary, board


def _create_detectors(dictionary: Any, board: Any) -> tuple[Any, Any | None]:
    charuco_detector = cv2.aruco.CharucoDetector(board)
    aruco_detector = cv2.aruco.ArucoDetector(dictionary) if hasattr(cv2.aruco, "ArucoDetector") else None
    return charuco_detector, aruco_detector


def _open_video_capture(video_path: Path) -> cv2.VideoCapture:
    # Use reliable software decode (D3D11VA/HW_ACCELERATION fails with 0x80070057
    # on some Windows GPUs and frame seeks).
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {video_path}")
    return cap


def _calibration_analyze_frame_quality(frame_or_gray: np.ndarray) -> float:
    gray = cv2.cvtColor(frame_or_gray, cv2.COLOR_BGR2GRAY) if frame_or_gray.ndim == 3 else frame_or_gray
    # CV_16S uses half the memory bandwidth of CV_32F while preserving Laplacian precision for 8-bit gray
    lap = cv2.Laplacian(gray, cv2.CV_16S)
    _, stddev = cv2.meanStdDev(lap)
    return float(stddev[0, 0] ** 2)


def _calibration_detect_charuco(
    frame_or_gray: np.ndarray,
    detector: Any,
    min_corners: int,
    aruco_detector: Any | None = None,
) -> tuple[np.ndarray, np.ndarray] | None:
    gray = cv2.cvtColor(frame_or_gray, cv2.COLOR_BGR2GRAY) if frame_or_gray.ndim == 3 else frame_or_gray
    height, width = gray.shape[:2]
    charuco_corners = None
    charuco_ids = None

    if aruco_detector is not None:
        max_dim = max(height, width)
        if max_dim > 1080:
            scale = 1080.0 / float(max_dim)
            small_gray = cv2.resize(
                gray,
                (max(1, int(round(width * scale))), max(1, int(round(height * scale)))),
                interpolation=cv2.INTER_AREA,
            )
            marker_corners, ids, _ = aruco_detector.detectMarkers(small_gray)
            if ids is None or len(ids) == 0:
                return None
            if len(ids) >= 3 and marker_corners:
                all_pts = np.concatenate([np.asarray(mc, dtype=np.float32).reshape(-1, 2) for mc in marker_corners], axis=0) / scale
                max_marker_side = max(
                    float(
                        max(
                            np.linalg.norm(mc.reshape(4, 2)[1] - mc.reshape(4, 2)[0]),
                            np.linalg.norm(mc.reshape(4, 2)[2] - mc.reshape(4, 2)[1]),
                        )
                    ) / scale
                    for mc in marker_corners
                )
                pad = max(3.0 * max_marker_side, 0.15 * float(max(width, height)))
                rx0 = max(0, int(math.floor(float(np.min(all_pts[:, 0])) - pad)))
                ry0 = max(0, int(math.floor(float(np.min(all_pts[:, 1])) - pad)))
                rx1 = min(width, int(math.ceil(float(np.max(all_pts[:, 0])) + pad)))
                ry1 = min(height, int(math.ceil(float(np.max(all_pts[:, 1])) + pad)))
                roi_area = max(0, rx1 - rx0) * max(0, ry1 - ry0)
                if roi_area > 0 and roi_area < int(0.70 * width * height):
                    roi = gray[ry0:ry1, rx0:rx1]
                    charuco_corners, charuco_ids, _, _ = detector.detectBoard(roi)
                    if charuco_corners is not None and len(charuco_corners) > 0:
                        charuco_corners = np.asarray(charuco_corners, dtype=np.float32).copy()
                        charuco_corners[..., 0] += float(rx0)
                        charuco_corners[..., 1] += float(ry0)
                else:
                    charuco_corners, charuco_ids, _, _ = detector.detectBoard(gray)
            else:
                charuco_corners, charuco_ids, _, _ = detector.detectBoard(gray)
        else:
            charuco_corners, charuco_ids, _, _ = detector.detectBoard(gray)
    else:
        charuco_corners, charuco_ids, _, _ = detector.detectBoard(gray)

    if charuco_corners is None or charuco_ids is None or len(charuco_ids) < max(4, min_corners):
        return None
    pts_2d = np.asarray(charuco_corners, dtype=np.float32).reshape(-1, 2)
    if float(cv2.contourArea(cv2.convexHull(pts_2d))) <= 1.0:
        return None
    return (
        pts_2d.reshape(-1, 1, 2),
        np.asarray(charuco_ids, dtype=np.int32).reshape(-1, 1),
    )


def _calibration_spatial_coverage(
    corners: np.ndarray, image_size: tuple[int, int], boundary_fraction: float = 0.15
) -> tuple[float, int, float]:
    width, height = image_size
    points = np.asarray(corners, dtype=np.float32).reshape(-1, 2)
    if len(points) < 3:
        return 0.0, 0, 0.0
    hull_area = float(cv2.contourArea(cv2.convexHull(points)))
    coverage = min(1.0, max(0.0, hull_area / float(width * height)))
    x_band, y_band = width * boundary_fraction, height * boundary_fraction
    on_boundary = (
        (points[:, 0] <= x_band) | (points[:, 0] >= width - x_band)
        | (points[:, 1] <= y_band) | (points[:, 1] >= height - y_band)
    )
    count = int(np.count_nonzero(on_boundary))
    return coverage, count, count / len(points)


def _calibration_frame_score(sharpness: float, coverage: float, boundary_fraction: float) -> float:
    sharp_term = min(1.0, math.log1p(max(0.0, sharpness)) / math.log1p(1000.0))
    return coverage + 0.15 * sharp_term + 0.10 * boundary_fraction


def _evaluate_frame(
    frame: np.ndarray,
    frame_index: int,
    charuco_detector: Any,
    aruco_detector: Any | None,
    blur_threshold: float,
    min_corners: int,
    boundary_fraction: float,
    *,
    thumb_bgr: np.ndarray | None = None,
) -> tuple[_CalibrationCandidate | None, tuple[int, int]]:
    height, width = frame.shape[:2]
    image_size = (width, height)
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
    detected = _calibration_detect_charuco(gray, charuco_detector, min_corners, aruco_detector)
    if detected is None:
        return None, image_size
    corners, ids = detected
    pts = corners.reshape(-1, 2)
    bx0 = max(0, int(math.floor(float(np.min(pts[:, 0])))) - 16)
    by0 = max(0, int(math.floor(float(np.min(pts[:, 1])))) - 16)
    bx1 = min(width, int(math.ceil(float(np.max(pts[:, 0])))) + 16)
    by1 = min(height, int(math.ceil(float(np.max(pts[:, 1])))) + 16)
    board_roi = gray[by0:by1, bx0:bx1] if (bx1 > bx0 and by1 > by0) else gray
    sharpness = _calibration_analyze_frame_quality(board_roi)
    if sharpness < blur_threshold:
        return None, image_size
    coverage, boundary_count, boundary_share = _calibration_spatial_coverage(
        corners, image_size, boundary_fraction
    )
    thumb_jpeg = _encode_thumb_jpeg(thumb_bgr, 480) if thumb_bgr is not None else None
    candidate = _CalibrationCandidate(
        frame_index,
        sharpness,
        coverage,
        boundary_count,
        boundary_share,
        _calibration_frame_score(sharpness, coverage, boundary_share),
        corners,
        ids,
        thumb_jpeg,
    )
    return candidate, image_size


def _calibration_collect_candidates(
    video_path: Path,
    board: Any,
    *,
    dictionary: Any | None = None,
    dictionary_name: str | None = None,
    squares_x: int | None = None,
    squares_y: int | None = None,
    square_length: float | None = None,
    marker_length: float | None = None,
    blur_threshold: float,
    min_corners: int,
    stride: int,
    limit: int,
    boundary_fraction: float,
    progress_callback: CalibrationProgressCallback | None,
    cancel_event: threading.Event | None = None,
    cpu_mode: str = "standard",
    capture_thumbs: bool = False,
) -> tuple[list[_CalibrationCandidate], tuple[int, int]]:
    cap = _open_video_capture(video_path)
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    scan_total = min(frame_count, limit) if frame_count > 0 and limit > 0 else (limit or frame_count)
    worker_count = resolve_calibration_worker_count(cpu_mode)
    can_parallel = (
        worker_count > 1
        and (scan_total <= 0 or scan_total >= 16)
        and dictionary_name is not None
        and squares_x is not None
        and squares_y is not None
        and square_length is not None
        and marker_length is not None
    )

    candidates: list[_CalibrationCandidate] = []
    image_size: tuple[int, int] | None = None
    frame_index = 0
    reported_percent = -1
    last_reported = time.monotonic()

    def _emit_scan_progress(done_frames: int, force: bool = False) -> None:
        nonlocal reported_percent, last_reported
        now = time.monotonic()
        percent = int(100 * done_frames / scan_total) if scan_total > 0 else -1
        if force or percent != reported_percent or now - last_reported >= 0.3:
            frame_detail = (
                f"動画フレームを並列解析中: {done_frames:,} / {scan_total:,}"
                if can_parallel and scan_total > 0
                else f"動画フレームを解析中: {done_frames:,} / {scan_total:,}"
                if scan_total > 0
                else f"動画フレームを解析中: {done_frames:,}（総フレーム数不明）"
            )
            fraction = min(1.0, done_frames / scan_total) if scan_total > 0 else None
            _emit_calibration_progress(
                progress_callback,
                "scan",
                90.0 * fraction if fraction is not None else None,
                frame_detail,
                indeterminate=fraction is None,
                phase=100 * fraction if fraction is not None else None,
            )
            reported_percent = percent
            last_reported = now

    if can_parallel:
        assert dictionary_name is not None
        assert squares_x is not None and squares_y is not None
        assert square_length is not None and marker_length is not None
        tls = threading.local()

        def _get_thread_detectors() -> tuple[Any, Any | None]:
            pair = getattr(tls, "detectors", None)
            if pair is None:
                d_obj, b_obj = _build_charuco_board(
                    dictionary_name, squares_x, squares_y, square_length, marker_length
                )
                pair = _create_detectors(d_obj, b_obj)
                tls.detectors = pair
            return pair

        def _eval_task(
            frame_data: np.ndarray, idx: int, thumb_bgr: np.ndarray | None
        ) -> tuple[_CalibrationCandidate | None, tuple[int, int]]:
            if cancel_event is not None and cancel_event.is_set():
                raise CalibrationCancelledError("キャリブレーション解析が中断されました。")
            c_det, a_det = _get_thread_detectors()
            return _evaluate_frame(
                frame_data,
                idx,
                c_det,
                a_det,
                blur_threshold,
                min_corners,
                boundary_fraction,
                thumb_bgr=thumb_bgr,
            )

        # Mutating process-global OpenCV thread/OpenCL settings is ONLY safe in an isolated worker subprocess.
        is_isolated_worker = WORKER_FLAG in sys.argv or WORKER_DAEMON_FLAG in sys.argv
        prev_threads = cv2.getNumThreads()
        has_ocl = hasattr(cv2, "ocl")
        prev_ocl = cv2.ocl.useOpenCL() if has_ocl else False
        if is_isolated_worker:
            cv2.setNumThreads(1)
            if has_ocl:
                try:
                    cv2.ocl.setUseOpenCL(False)
                except Exception:
                    pass

        _emit_calibration_progress(
            progress_callback,
            "scan",
            0.0,
            f"動画フレームを並列解析中: 0 / {scan_total:,}" if scan_total > 0 else "動画フレームを並列解析中: 0",
            indeterminate=scan_total <= 0,
            phase=0.0 if scan_total > 0 else None,
        )
        total_ram_bytes = _get_total_ram_bytes()
        cond = threading.Condition()
        decoded_queue: deque[tuple[int, np.ndarray, np.ndarray | None]] = deque()
        active_futures: set[Future[tuple[_CalibrationCandidate | None, tuple[int, int]]]] = set()
        completed_futures: deque[Future[tuple[_CalibrationCandidate | None, tuple[int, int]]]] = deque()
        decode_stop = threading.Event()
        decode_done = False
        decode_error: BaseException | None = None
        grabbed_count = 0
        max_in_flight = worker_count * 2
        ram_calibrated = False

        def _on_future_done(fut: Future[tuple[_CalibrationCandidate | None, tuple[int, int]]]) -> None:
            with cond:
                active_futures.discard(fut)
                completed_futures.append(fut)
                cond.notify_all()

        def _decode_worker() -> None:
            nonlocal decode_done, decode_error, grabbed_count, max_in_flight, ram_calibrated
            local_idx = 0
            try:
                while limit <= 0 or local_idx < limit:
                    if decode_stop.is_set() or (cancel_event is not None and cancel_event.is_set()):
                        break
                    if not cap.grab():
                        break
                    current = local_idx
                    local_idx += 1
                    if current % stride == 0:
                        ok, frame = cap.retrieve()
                        if not ok or frame is None:
                            break
                        # Convert to 1-channel grayscale immediately to cut queue RAM by 3x (512MB -> ~170MB)
                        gray_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
                        thumb_bgr: np.ndarray | None = None
                        if capture_thumbs:
                            fh, fw = frame.shape[:2]
                            longest = max(fh, fw)
                            if longest > 480:
                                sc = 480.0 / float(longest)
                                thumb_bgr = cv2.resize(
                                    frame,
                                    (max(1, int(round(fw * sc))), max(1, int(round(fh * sc)))),
                                    interpolation=cv2.INTER_AREA,
                                )
                            else:
                                thumb_bgr = frame
                        with cond:
                            if not ram_calibrated:
                                item_bytes = int(gray_frame.nbytes) + (
                                    int(thumb_bgr.nbytes) if thumb_bgr is not None else 0
                                )
                                max_in_flight = _compute_max_in_flight(
                                    worker_count, item_bytes, total_ram_bytes
                                )
                                ram_calibrated = True
                            while (
                                len(decoded_queue) + len(active_futures) >= max_in_flight
                                and not decode_stop.is_set()
                                and (cancel_event is None or not cancel_event.is_set())
                            ):
                                cond.wait(timeout=0.1)
                            if decode_stop.is_set() or (cancel_event is not None and cancel_event.is_set()):
                                break
                            decoded_queue.append((current, gray_frame, thumb_bgr))
                            grabbed_count = local_idx
                            cond.notify()
                    else:
                        # Skip frames do not wake the main thread; only update counter occasionally
                        grabbed_count = local_idx
            except BaseException as exc:
                with cond:
                    decode_error = exc
                    cond.notify_all()
            finally:
                with cond:
                    grabbed_count = local_idx
                    decode_done = True
                    cond.notify_all()

        decoder_thread = threading.Thread(target=_decode_worker, daemon=True, name="CalibrationVideoDecoder")
        decoder_thread.start()
        try:
            with ThreadPoolExecutor(max_workers=worker_count) as executor:
                while True:
                    if cancel_event is not None and cancel_event.is_set():
                        raise CalibrationCancelledError("キャリブレーション解析が中断されました。")
                    with cond:
                        while (
                            not decoded_queue
                            and not completed_futures
                            and decode_error is None
                            and not (decode_done and not active_futures)
                        ):
                            if cancel_event is not None and cancel_event.is_set():
                                raise CalibrationCancelledError("キャリブレーション解析が中断されました。")
                            cond.wait(timeout=0.1)
                        batch_decode = list(decoded_queue)
                        decoded_queue.clear()
                        batch_done = list(completed_futures)
                        completed_futures.clear()
                        err = decode_error
                        current_grabbed = grabbed_count
                        done_all = (
                            decode_done
                            and not active_futures
                            and not decoded_queue
                            and not completed_futures
                        )

                    if err is not None:
                        raise err

                    for frame_idx, frame_data, thumb_bgr in batch_decode:
                        with cond:
                            fut = executor.submit(_eval_task, frame_data, frame_idx, thumb_bgr)
                            active_futures.add(fut)
                        fut.add_done_callback(_on_future_done)

                    for fut in batch_done:
                        cand, f_size = fut.result()
                        image_size = f_size
                        if cand is not None:
                            candidates.append(cand)

                    frame_index = current_grabbed
                    _emit_scan_progress(current_grabbed)
                    if done_all:
                        break
        except BaseException:
            decode_stop.set()
            with cond:
                for fut in list(active_futures):
                    fut.cancel()
                cond.notify_all()
            raise
        finally:
            decode_stop.set()
            with cond:
                cond.notify_all()
            decoder_thread.join(timeout=5.0)
            cap.release()
            if is_isolated_worker:
                cv2.setNumThreads(prev_threads)
                if has_ocl:
                    try:
                        cv2.ocl.setUseOpenCL(prev_ocl)
                    except Exception:
                        pass

        candidates.sort(key=lambda item: item.frame_index)
        if scan_total > 0:
            _emit_calibration_progress(
                progress_callback,
                "scan",
                90.0,
                f"動画フレームの確認が完了しました: {frame_index:,} / {scan_total:,}",
                phase=100,
            )
        if image_size is None:
            raise RuntimeError("The video contains no readable frames")
        return candidates, image_size

    charuco_detector = cv2.aruco.CharucoDetector(board)
    aruco_detector = (
        cv2.aruco.ArucoDetector(dictionary)
        if dictionary is not None and hasattr(cv2.aruco, "ArucoDetector")
        else None
    )
    try:
        while limit <= 0 or frame_index < limit:
            if cancel_event is not None and cancel_event.is_set():
                raise CalibrationCancelledError("キャリブレーション解析が中断されました。")
            if not cap.grab():
                break
            current = frame_index
            frame_index += 1
            _emit_scan_progress(frame_index)
            if current % stride:
                continue
            ok, frame = cap.retrieve()
            if not ok or frame is None:
                break
            candidate, image_size = _evaluate_frame(
                frame,
                current,
                charuco_detector,
                aruco_detector,
                blur_threshold,
                min_corners,
                boundary_fraction,
                thumb_bgr=frame if capture_thumbs else None,
            )
            if candidate is not None:
                candidates.append(candidate)
    finally:
        cap.release()
    if scan_total > 0:
        _emit_calibration_progress(
            progress_callback,
            "scan",
            90.0,
            f"動画フレームの確認が完了しました: {frame_index:,} / {scan_total:,}",
            phase=100,
        )
    if image_size is None:
        raise RuntimeError("The video contains no readable frames")
    return candidates, image_size


def _calibration_is_monotonic(
    camera_matrix: np.ndarray, distortion: np.ndarray, image_size: tuple[int, int], samples: int = 2048
) -> tuple[bool, float]:
    monotonic, minimum, _ = check_radial_monotonicity(camera_matrix, distortion, image_size, samples=samples)
    return monotonic, minimum


def _calibration_run_solver(
    selected: list[_CalibrationCandidate], board: Any, image_size: tuple[int, int], flags: int
) -> tuple[float, np.ndarray, np.ndarray, list[np.ndarray], list[np.ndarray]]:
    board_corners = (
        board.getChessboardCorners() if hasattr(board, "getChessboardCorners") else board.chessboardCorners
    )
    object_points, image_points = [], []
    for candidate in selected:
        ids = candidate.ids.ravel()
        object_points.append(np.asarray(board_corners, dtype=np.float32)[ids].reshape(-1, 1, 3))
        image_points.append(candidate.corners.astype(np.float32))
    return cv2.calibrateCamera(object_points, image_points, image_size, None, None, flags=flags)


def _select_diverse_candidates(
    candidates: list[_CalibrationCandidate],
    image_size: tuple[int, int],
    top_n: int,
) -> list[_CalibrationCandidate]:
    """Select top_n candidates balancing quality score and 3-axis pose diversity."""
    ranked = sorted(
        candidates,
        key=lambda item: (item.score, item.coverage, item.sharpness),
        reverse=True,
    )
    if len(ranked) <= top_n or top_n <= 1:
        return ranked[:top_n]

    width, height = max(1, image_size[0]), max(1, image_size[1])
    features = np.zeros((len(ranked), 6), dtype=np.float64)
    for i, cand in enumerate(ranked):
        pts = np.asarray(cand.corners, dtype=np.float32).reshape(-1, 2)
        gx = float(np.mean(pts[:, 0])) / float(width)
        gy = float(np.mean(pts[:, 1])) / float(height)
        scale = math.sqrt(max(0.0, cand.coverage))
        rect = cv2.minAreaRect(pts)
        rw, rh = float(rect[1][0]), float(rect[1][1])
        angle_deg = float(rect[2])
        if rw < rh:
            rw, rh = rh, rw
            angle_deg += 90.0
        log_ar = math.tanh(math.log(max(rw, 1.0) / max(rh, 1.0)))
        rad2 = math.radians(angle_deg) * 2.0
        features[i] = (gx, gy, scale, log_ar, 0.5 * math.cos(rad2), 0.5 * math.sin(rad2))

    scores = np.array([c.score for c in ranked], dtype=np.float64)
    s_min, s_max = float(np.min(scores)), float(np.max(scores))
    norm_scores = (scores - s_min) / (s_max - s_min) if s_max > s_min else np.ones_like(scores)
    frame_indices = np.array([c.frame_index for c in ranked], dtype=np.int64)
    min_frame_gap = max(1, int(np.max(frame_indices) - np.min(frame_indices)) // max(1, top_n * 3))

    selected_idx = [0]
    remaining_mask = np.ones(len(ranked), dtype=bool)
    remaining_mask[0] = False
    min_dists = np.linalg.norm(features - features[0], axis=1)
    min_frame_dists = np.abs(frame_indices - frame_indices[0])

    while len(selected_idx) < top_n and np.any(remaining_mask):
        rem_indices = np.flatnonzero(remaining_mask)
        rem_dists = min_dists[rem_indices]
        d_max = float(np.max(rem_dists))
        norm_dists = rem_dists / d_max if d_max > 1e-9 else np.zeros_like(rem_dists)
        combined = 0.65 * norm_dists + 0.35 * norm_scores[rem_indices]
        gap_ok = min_frame_dists[rem_indices] >= min_frame_gap
        if np.any(gap_ok):
            combined = np.where(gap_ok, combined, combined * 0.35)
        best_pos = int(np.argmax(combined))
        best_idx = int(rem_indices[best_pos])
        selected_idx.append(best_idx)
        remaining_mask[best_idx] = False
        new_dists = np.linalg.norm(features - features[best_idx], axis=1)
        min_dists = np.minimum(min_dists, new_dists)
        min_frame_dists = np.minimum(min_frame_dists, np.abs(frame_indices - frame_indices[best_idx]))

    return [ranked[i] for i in selected_idx]


def run_calibration(
    config: dict[str, object],
    progress_callback: CalibrationProgressCallback,
    *,
    cancel_event: threading.Event | None = None,
) -> dict[str, object]:
    dictionary_name = str(config["dictionary"])
    squares_x, squares_y = int(config["squares_x"]), int(config["squares_y"])
    square_length, marker_length = float(config["square_length"]), float(config["marker_length"])
    dictionary, board = _build_charuco_board(
        dictionary_name, squares_x, squares_y, square_length, marker_length
    )

    thumb_cache_dir_raw = str(config.get("thumb_cache_dir") or "").strip()
    _emit_calibration_progress(progress_callback, "prepare", 0, "動画情報を確認し、解析を準備しています")
    candidates, image_size = _calibration_collect_candidates(
        Path(str(config["video"])),
        board,
        dictionary=dictionary,
        dictionary_name=dictionary_name,
        squares_x=squares_x,
        squares_y=squares_y,
        square_length=square_length,
        marker_length=marker_length,
        blur_threshold=float(config["blur_threshold"]),
        min_corners=int(config["min_corners"]),
        stride=int(config["stride"]),
        limit=int(config["max_frames"]),
        boundary_fraction=0.15,
        progress_callback=progress_callback,
        cancel_event=cancel_event,
        cpu_mode=str(config.get("cpu_mode", "standard")),
        capture_thumbs=bool(thumb_cache_dir_raw),
    )
    _emit_calibration_progress(
        progress_callback, "select", 90.0,
        f"検出した候補 {len(candidates):,} 件から使用フレームを選択しています", phase=0,
    )
    top_n = int(config["top_n"])
    selected = _select_diverse_candidates(candidates, image_size, top_n)
    _emit_calibration_progress(
        progress_callback, "select", 92.0,
        f"使用フレーム {len(selected):,} 件を決定しました", phase=100,
    )
    if len(selected) < 3:
        raise RuntimeError(f"Only {len(selected)} usable frames found; at least 3 are needed")

    max_coverage = max(item.coverage for item in selected)
    all_selected_pts = np.concatenate(
        [np.asarray(item.corners, dtype=np.float32).reshape(-1, 2) for item in selected],
        axis=0,
    )
    union_hull_area = float(cv2.contourArea(cv2.convexHull(all_selected_pts))) if len(all_selected_pts) >= 3 else 0.0
    union_coverage = min(1.0, max(0.0, union_hull_area / float(max(1, image_size[0] * image_size[1]))))
    k3_mode = str(config.get("k3_mode", "auto")).strip().lower()
    fix_k3 = (k3_mode == "fixed") or (union_coverage < float(config["low_coverage"]))
    flags = cv2.CALIB_FIX_K3 if fix_k3 else 0
    _emit_calibration_progress(
        progress_callback, "calibration", 92.0,
        f"{len(selected):,} フレームからカメラ行列を計算しています", indeterminate=False,
    )
    rms, camera_matrix, distortion, rvecs, tvecs = _calibration_run_solver(selected, board, image_size, flags)
    _emit_calibration_progress(progress_callback, "calibration", 97.0, "カメラ行列の計算が完了しました。歪みモデルを確認しています")
    monotonic, min_derivative = _calibration_is_monotonic(camera_matrix, distortion, image_size)
    fallback_used = False
    if not monotonic:
        fallback_used = True
        _emit_calibration_progress(
            progress_callback, "fallback", 97.0,
            "歪みモデルの条件に合わせ、制約を追加して再計算しています", indeterminate=False,
        )
        flags |= cv2.CALIB_FIX_K2 | cv2.CALIB_FIX_K3
        rms, camera_matrix, distortion, rvecs, tvecs = _calibration_run_solver(
            selected, board, image_size, flags
        )
        monotonic, min_derivative = _calibration_is_monotonic(camera_matrix, distortion, image_size)
        _emit_calibration_progress(progress_callback, "fallback", 98.5, "再計算と歪みモデルの確認が完了しました")

    if not monotonic:
        raise RuntimeError("Fallback calibration still failed the radial monotonicity check")

    folding_check = {
        "radial_monotonic": bool(monotonic),
        "minimum_derivative": min_derivative,
        "fallback_used": fallback_used,
    }
    exp_metadata: dict[str, Any] = {
        "timestamp": datetime.now().astimezone().isoformat(timespec="seconds"),
        "video_file": Path(str(config["video"])).name,
        "video_path": str(Path(str(config["video"])).resolve()),
        "opencv_version": cv2.__version__,
        "selected_frame_indices": [int(item.frame_index) for item in selected],
        "selected_frame_corners": {
            str(int(item.frame_index)): {
                "corners": [
                    [round(float(pt[0]), 1), round(float(pt[1]), 1)]
                    for pt in np.asarray(item.corners, dtype=np.float32).reshape(-1, 2)
                ],
                "ids": [int(v) for v in np.asarray(item.ids).reshape(-1)],
            }
            for item in selected
        },
        "selected_count": len(selected),
        "candidate_count": len(candidates),
        "union_coverage": float(union_coverage),
        "max_coverage": float(max_coverage),
        "k3_mode": k3_mode,
        "k3_fixed": bool(flags & cv2.CALIB_FIX_K3),
        "fallback_used": bool(fallback_used),
        "board": {
            "squares_x": squares_x,
            "squares_y": squares_y,
            "square_length": square_length,
            "marker_length": marker_length,
            "dictionary": dictionary_name,
        },
    }
    output = Path(str(config["output"]))
    output_filename = Path(str(config.get("output_filename") or "calibration.npz")).name or "calibration.npz"
    _emit_calibration_progress(progress_callback, "save", 99.0, "キャリブレーション結果をファイルに保存しています")
    output.mkdir(parents=True, exist_ok=True)
    target_path = output / output_filename
    tmp_path = output / f".{output_filename}.{os.getpid()}.tmp.npz"
    try:
        np.savez(
            tmp_path,
            camera_matrix=np.asarray(camera_matrix, dtype=np.float64),
            distortion_coefficients=np.asarray(distortion, dtype=np.float64).reshape(1, -1),
            image_size=np.asarray(image_size, dtype=np.int32),
            rmse=np.asarray(float(rms), dtype=np.float64),
            metadata_json=np.asarray(json.dumps(exp_metadata, ensure_ascii=False), dtype=str),
        )
        os.replace(tmp_path, target_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    if output_filename == "calibration.npz":
        (output / "calibration.json").unlink(missing_ok=True)
    if thumb_cache_dir_raw:
        try:
            thumb_dir = Path(thumb_cache_dir_raw)
            thumb_dir.mkdir(parents=True, exist_ok=True)
            for item in selected:
                if item.thumb_jpeg:
                    (thumb_dir / f"{int(item.frame_index)}.jpg").write_bytes(item.thumb_jpeg)
        except OSError:
            pass
    _emit_calibration_progress(progress_callback, "complete", 100, "キャリブレーション処理が完了しました", phase=100)
    return {
        "rmse": float(rms),
        "selected_frames": len(selected),
        "max_coverage": max_coverage,
        "union_coverage": union_coverage,
        "folding_check": folding_check,
        "output": str(output.resolve()),
        "output_filename": output_filename,
        "metadata": exp_metadata,
    }


def detect_charuco_corners_for_frame(
    frame_bgr: np.ndarray,
    board_meta: dict[str, Any] | None = None,
    *,
    detectors: tuple[Any, Any | None] | None = None,
) -> tuple[np.ndarray | None, np.ndarray | None]:
    """Detect ChArUco corners on a single BGR frame using calibration board metadata."""
    if detectors is None:
        meta = board_meta if isinstance(board_meta, dict) else {}
        dictionary_name = str(meta.get("dictionary") or "DICT_4X4_50")
        squares_x = int(meta.get("squares_x") or 7)
        squares_y = int(meta.get("squares_y") or 5)
        square_length = float(meta.get("square_length") or 30.0)
        marker_length = float(meta.get("marker_length") or 22.0)
        dictionary, board = _build_charuco_board(
            dictionary_name, squares_x, squares_y, square_length, marker_length
        )
        detectors = _create_detectors(dictionary, board)
    charuco_detector, aruco_detector = detectors
    detected = _calibration_detect_charuco(
        frame_bgr, charuco_detector, min_corners=4, aruco_detector=aruco_detector
    )
    if detected is None:
        return None, None
    return detected


def draw_charuco_corners_overlay(
    image_bgr: np.ndarray,
    corners: np.ndarray | None,
    ids: np.ndarray | None,
    *,
    src_size: tuple[int, int] | None = None,
) -> np.ndarray:
    """Draw detected ChArUco corners and convex hull overlay onto a copy of ``image_bgr``."""
    out = image_bgr.copy()
    if corners is None or ids is None or len(corners) == 0:
        return out
    tgt_h, tgt_w = out.shape[:2]
    pts = np.asarray(corners, dtype=np.float32).reshape(-1, 2).copy()
    if src_size is not None and src_size[0] > 0 and src_size[1] > 0:
        sx = float(tgt_w) / float(src_size[0])
        sy = float(tgt_h) / float(src_size[1])
        if abs(sx - 1.0) > 1e-4 or abs(sy - 1.0) > 1e-4:
            pts[:, 0] *= sx
            pts[:, 1] *= sy

    max_dim = max(tgt_w, tgt_h)
    hull_thickness = max(1, int(round(max_dim / 420.0)))
    radius = max(3, int(round(max_dim / 220.0)))
    ring_thickness = max(1, int(round(radius * 0.45)))

    if len(pts) >= 3:
        hull = cv2.convexHull(pts).astype(np.int32)
        cv2.polylines(out, [hull], True, (118, 230, 0), hull_thickness, cv2.LINE_AA)

    flat_ids = np.asarray(ids).reshape(-1)
    show_ids = max_dim >= 900
    font_scale = max(0.38, max_dim / 2600.0)
    font_thickness = max(1, int(round(font_scale * 2.0)))

    for i, (px, py) in enumerate(pts):
        cx, cy = int(round(float(px))), int(round(float(py)))
        cv2.circle(out, (cx, cy), radius + ring_thickness, (15, 23, 42), -1, cv2.LINE_AA)
        cv2.circle(out, (cx, cy), radius, (118, 230, 0), -1, cv2.LINE_AA)
        if show_ids and i < len(flat_ids):
            label = str(int(flat_ids[i]))
            tx = cx + radius + 4
            ty = cy - radius - 2
            cv2.putText(out, label, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, font_scale, (15, 23, 42), font_thickness + 2, cv2.LINE_AA)
            cv2.putText(out, label, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, font_scale, (240, 253, 244), font_thickness, cv2.LINE_AA)
    return out


def calibration_worker_entry(config_text: str) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    try:
        config = json.loads(config_text)
        if not isinstance(config, dict):
            raise ValueError("解析設定の形式が不正です")

        def write_progress(progress: dict[str, object]) -> None:
            print("PROGRESS " + json.dumps(progress, ensure_ascii=True), file=sys.stderr, flush=True)

        summary = run_calibration(config, write_progress)
        print("SUMMARY " + json.dumps(summary, ensure_ascii=False), flush=True)
        return 0
    except Exception as exc:
        print(f"ERROR {exc}", file=sys.stderr, flush=True)
        return 1


# --------------------------------------------------------------------------
# GUI-side helpers (validation and process command construction)
# --------------------------------------------------------------------------

def build_worker_config(values: dict[str, str]) -> dict[str, object]:
    """Validate raw form values and return the worker configuration.

    Raises ``ValueError`` with a user-facing Japanese message on invalid input.
    """
    video = Path(values.get("video", "").strip()).expanduser()
    if not values.get("video", "").strip() or not video.is_file():
        raise ValueError("キャリブレーション動画を選択してください。")

    try:
        integer_values = {
            key: int(values[key])
            for key in ("squares_x", "squares_y", "top_n", "stride", "min_corners", "max_frames")
        }
        square_length = float(values["square_length"])
        marker_length = float(values["marker_length"])
        blur_threshold = float(values["blur_threshold"])
        low_coverage = float(values["low_coverage"])
    except ValueError:
        raise ValueError("数値の入力を確認してください。") from None
    numeric_values = (square_length, marker_length, blur_threshold, low_coverage)
    if not np.isfinite(numeric_values).all():
        raise ValueError("数値欄には有限の値を入力してください。")
    if integer_values["squares_x"] < 2 or integer_values["squares_y"] < 2:
        raise ValueError("ボードのマス数は横・縦ともに2以上にしてください。")
    if integer_values["top_n"] < 3 or integer_values["stride"] < 1:
        raise ValueError("使用フレーム数は3以上、解析間隔は1以上にしてください。")
    if integer_values["min_corners"] < 4 or integer_values["max_frames"] < 0:
        raise ValueError("最小コーナー数は4以上、最大解析フレーム数は0以上にしてください。")
    if not 0 < marker_length < square_length:
        raise ValueError("マーカーの一辺は、マスの一辺より短くしてください。")
    if blur_threshold < 0 or not 0 <= low_coverage <= 1:
        raise ValueError("ブレ判定は0以上、低カバレッジ判定は0〜1で指定してください。")

    output = Path(values.get("output", "").strip() or str(DEFAULT_RESULTS_DIR / "calibration")).expanduser()
    if not output.is_absolute():
        output = APP_DIR / output
    output_filename = Path(str(values.get("output_filename") or "calibration.npz")).name or "calibration.npz"
    k3_mode = str(values.get("k3_mode", "auto")).strip().lower()
    if k3_mode not in {"auto", "fixed"}:
        k3_mode = "auto"
    cpu_mode = str(values.get("cpu_mode", "standard")).strip().lower()
    if cpu_mode not in CPU_MODES:
        cpu_mode = "standard"
    return {
        "video": str(video.resolve()),
        "output": str(output.resolve()),
        "output_filename": output_filename,
        "squares_x": integer_values["squares_x"],
        "squares_y": integer_values["squares_y"],
        "square_length": square_length,
        "marker_length": marker_length,
        "dictionary": values.get("dictionary", "DICT_4X4_50"),
        "top_n": integer_values["top_n"],
        "stride": integer_values["stride"],
        "blur_threshold": blur_threshold,
        "min_corners": integer_values["min_corners"],
        "max_frames": integer_values["max_frames"],
        "low_coverage": low_coverage,
        "k3_mode": k3_mode,
        "cpu_mode": cpu_mode,
    }


def calibration_worker_daemon_entry() -> int:
    """Reusable JSON-line calibration worker daemon (hybrid delayed pre-warm subprocess)."""
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    # Signal readiness after numpy/cv2 imports have completed
    print("READY", flush=True)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        if line == "QUIT":
            return 0
        if line == "PING":
            print("PONG", flush=True)
            continue
        try:
            msg = json.loads(line)
            if not isinstance(msg, dict) or "config" not in msg:
                raise ValueError("解析設定の形式が不正です")
            config = msg["config"]

            def write_progress(progress: dict[str, object]) -> None:
                print("PROGRESS " + json.dumps(progress, ensure_ascii=True), file=sys.stderr, flush=True)

            summary = run_calibration(config, write_progress)
            print("SUMMARY " + json.dumps(summary, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(f"ERROR {exc}", file=sys.stderr, flush=True)
            print("FAILED " + json.dumps({"error": str(exc)}, ensure_ascii=False), flush=True)
    return 0


def build_worker_daemon_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, WORKER_DAEMON_FLAG]
    return [sys.executable, str(ENTRY_SCRIPT), WORKER_DAEMON_FLAG]


def build_worker_command(config: dict[str, object]) -> list[str]:
    payload = json.dumps(config, ensure_ascii=False)
    if getattr(sys, "frozen", False):
        return [sys.executable, WORKER_FLAG, payload]
    return [sys.executable, str(ENTRY_SCRIPT), WORKER_FLAG, payload]
