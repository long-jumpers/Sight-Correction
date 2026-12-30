"""JavaScript ↔ Python RPC bridge for the PyWebView Carry-Graphy UI."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import webbrowser
from collections import OrderedDict
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import numpy as np

_ARUCO_DICTIONARIES = (
    "DICT_4X4_50", "DICT_4X4_100", "DICT_5X5_50", "DICT_5X5_100",
    "DICT_6X6_50", "DICT_6X6_100", "DICT_7X7_50", "DICT_7X7_100",
)

_NOISY_STDERR_RE = re.compile(
    r"^(?:\[(?:hevc|h264|mov,mp4|mp4|mpeg4|vp9|av1|aac|swscaler)\b|"
    r"\[(?:WARN|INFO):|"
    r"global\s+\w+\.cpp)|"
    r"OpenCV\(|"
    r"mmco:\s*unref|"
    r"co located POCs unavailable|"
    r"deprecated pixel format",
    re.IGNORECASE,
)


def _is_noisy_stderr_line(line: str) -> bool:
    return bool(_NOISY_STDERR_RE.search(line.strip()))

cv2: Any = None
np: Any = None
_HEAVY_IMPORTS_LOCK = threading.Lock()
_HEAVY_IMPORTS_LOADED = False


def _ensure_heavy_imports() -> None:
    """Lazy-load OpenCV, NumPy, and core geometry modules so the GUI window opens quickly."""
    global cv2, np, _HEAVY_IMPORTS_LOADED
    if _HEAVY_IMPORTS_LOADED:
        return
    with _HEAVY_IMPORTS_LOCK:
        if _HEAVY_IMPORTS_LOADED:
            return
        import cv2 as _cv2
        import numpy as _np

        from ..core.board import parse_board_spec as _parse_board_spec
        from ..core.board import save_board_image as _save_board_image
        from ..core.calibration import VIDEO_EXTENSIONS as _VIDEO_EXTENSIONS
        from ..core.calibration import _build_charuco_board as _cal_build_charuco_board
        from ..core.calibration import _create_detectors as _cal_create_detectors
        from ..core.calibration import build_worker_command as _build_worker_command
        from ..core.calibration import build_worker_config as _build_worker_config
        from ..core.calibration import (
            detect_charuco_corners_for_frame as _detect_charuco_corners_for_frame,
            draw_charuco_corners_overlay as _draw_charuco_corners_overlay,
        )
        from ..core.calibration_io import (
            evaluate_calibration_diagnostics as _evaluate_calibration_diagnostics,
            load_calibration_file as _load_calibration_file,
            read_calibration_result as _read_calibration_result,
            resolve_calibration_output_plan as _resolve_calibration_output_plan,
            write_calibration_summary as _write_calibration_summary,
        )
        from ..core.homography import (
            HOMOGRAPHY_FILE_EXTENSIONS as _HOMOGRAPHY_FILE_EXTENSIONS,
            IMAGE_EXTENSIONS as _IMAGE_EXTENSIONS,
            align_to_calibration_resolution as _align_to_calibration_resolution,
            align_to_center_crop as _align_to_center_crop,
            align_to_reference_resolution as _align_to_reference_resolution,
            build_metadata as _build_metadata,
            compute_homography as _compute_homography,
            evaluate_homography_from_metadata as _evaluate_homography_from_metadata,
            format_matrix as _format_matrix,
            homography_bundle_path as _homography_bundle_path,
            homography_output_paths as _homography_output_paths,
            homography_summary_txt_path as _homography_summary_txt_path,
            load_homography_with_metadata as _load_homography_with_metadata,
            parse_plane_size as _parse_plane_size,
            read_image_color as _read_image_color,
            resolve_homography_output_plan as _resolve_homography_output_plan,
            save_homography as _save_homography,
            save_image_color as _save_image_color,
            warp_full_image_with_scale as _warp_full_image_with_scale,
            warp_image_with_loaded_homography as _warp_image_with_loaded_homography,
        )

        g = globals()
        g["cv2"] = _cv2
        g["np"] = _np
        g["parse_board_spec"] = _parse_board_spec
        g["save_board_image"] = _save_board_image
        g["VIDEO_EXTENSIONS"] = _VIDEO_EXTENSIONS
        g["build_charuco_board"] = _cal_build_charuco_board
        g["create_charuco_detectors"] = _cal_create_detectors
        g["build_worker_command"] = _build_worker_command
        g["build_worker_config"] = _build_worker_config
        g["detect_charuco_corners_for_frame"] = _detect_charuco_corners_for_frame
        g["draw_charuco_corners_overlay"] = _draw_charuco_corners_overlay
        g["evaluate_calibration_diagnostics"] = _evaluate_calibration_diagnostics
        g["load_calibration_file"] = _load_calibration_file
        g["read_calibration_result"] = _read_calibration_result
        g["resolve_calibration_output_plan"] = _resolve_calibration_output_plan
        g["write_calibration_summary"] = _write_calibration_summary
        g["HOMOGRAPHY_FILE_EXTENSIONS"] = _HOMOGRAPHY_FILE_EXTENSIONS
        g["IMAGE_EXTENSIONS"] = _IMAGE_EXTENSIONS
        g["align_to_calibration_resolution"] = _align_to_calibration_resolution
        g["align_to_center_crop"] = _align_to_center_crop
        g["align_to_reference_resolution"] = _align_to_reference_resolution
        g["build_metadata"] = _build_metadata
        g["compute_homography"] = _compute_homography
        g["evaluate_homography_from_metadata"] = _evaluate_homography_from_metadata
        g["format_matrix"] = _format_matrix
        g["homography_bundle_path"] = _homography_bundle_path
        g["homography_output_paths"] = _homography_output_paths
        g["homography_summary_txt_path"] = _homography_summary_txt_path
        g["load_homography_with_metadata"] = _load_homography_with_metadata
        g["parse_plane_size"] = _parse_plane_size
        g["read_image_color"] = _read_image_color
        g["resolve_homography_output_plan"] = _resolve_homography_output_plan
        g["save_homography"] = _save_homography
        g["save_image_color"] = _save_image_color
        g["warp_full_image_with_scale"] = _warp_full_image_with_scale
        g["warp_image_with_loaded_homography"] = _warp_image_with_loaded_homography
        _HEAVY_IMPORTS_LOADED = True
from ..core.settings import SettingsStore, get_section
from ..paths import APP_DIR, DEFAULT_RESULTS_DIR
from ..version import APP_VERSION
from .colab_cli_launcher import SUPPORTED_RUNTIMES, ColabCliLauncher
from .colab_client import ColabCancelledError, ColabClient
from .ffmpeg_locator import ensure_ffmpeg_paths
from .image_server import ImageServer
from .updater import check_latest_release, download_and_launch_installer
from .video_media_server import VideoMediaServer, probe_video_metadata

_BG_CREATION_FLAGS = (
    getattr(subprocess, "CREATE_NO_WINDOW", 0)
    | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
)
_CUVID_DECODERS = {
    "hevc": "hevc_cuvid",
    "h265": "hevc_cuvid",
    "av1": "av1_cuvid",
    "h264": "h264_cuvid",
}


def _derive_homography_output_dir(location: Path, *, is_file: bool = False) -> Path:
    resolved = location.resolve()
    return resolved.parent if is_file else resolved


def _normalize_homography_output_dir(raw: str) -> str:
    text = raw.strip()
    if not text:
        return ""
    p = Path(text)
    if p.suffix.lower() in {".npy", ".npz"}:
        return str(p.parent)
    return text


def _cleanup_sibling_calibration_files(output_dir: Path, calibration_source: str) -> list[str]:
    """Remove standalone calibration files when they live in the same output folder."""
    raw = calibration_source.strip()
    if not raw:
        return []
    try:
        cal_path = Path(raw).resolve()
        out_resolved = output_dir.resolve()
    except OSError:
        return []
    if cal_path.parent != out_resolved or cal_path.suffix.lower() != ".npz":
        return []
    match = re.fullmatch(r"calibration(_\d+)?", cal_path.stem)
    if not match:
        return []
    suffix = match.group(1) or ""
    removed: list[str] = []
    for target in (cal_path, out_resolved / f"calibration_summary{suffix}.txt"):
        if target.is_file():
            try:
                target.unlink()
                removed.append(target.name)
            except OSError:
                pass
    return removed


def _serialize_calibration_data(data: dict[str, Any], source_path: str = "") -> dict[str, Any]:
    rmse_val = data.get("rmse")
    width = int(data["width"])
    height = int(data["height"])
    cm = np.asarray(data["camera_matrix"], dtype=np.float64)
    dist = np.asarray(data["distortion"], dtype=np.float64).ravel()
    diagnostics = evaluate_calibration_diagnostics(
        cm,
        dist,
        width,
        height,
        float(rmse_val) if rmse_val is not None else None,
    )
    rmse_diag = diagnostics["rmse"]
    tone_map = {"good": "success", "warn": "warning", "danger": "danger", "neutral": "info"}
    meta = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    raw_indices = meta.get("selected_frame_indices")
    selected_indices: list[int] = []
    if isinstance(raw_indices, (list, tuple)):
        selected_indices = sorted(
            {
                int(x)
                for x in raw_indices
                if isinstance(x, (int, float, np.integer)) and int(x) >= 0
            }
        )
    resolved_source = source_path or str(data.get("source_path", ""))
    video_file = str(meta.get("video_file") or "").strip()
    video_path = str(meta.get("video_path") or "").strip()
    if not video_path and video_file and resolved_source:
        sibling = Path(resolved_source).parent / video_file
        if sibling.is_file():
            video_path = str(sibling)
    video_exists = bool(video_path and Path(video_path).is_file())
    candidate_raw = meta.get("candidate_count")
    candidate_count = (
        int(candidate_raw) if isinstance(candidate_raw, (int, float, np.integer)) else None
    )
    coverage_raw = meta.get("union_coverage")
    union_coverage = (
        float(coverage_raw) if isinstance(coverage_raw, (int, float, np.floating)) else None
    )
    board_meta = meta.get("board") if isinstance(meta.get("board"), dict) else None
    raw_corners = meta.get("selected_frame_corners")
    selected_frame_corners: dict[str, dict[str, Any]] = {}
    if isinstance(raw_corners, dict):
        for k, entry in raw_corners.items():
            if not isinstance(entry, dict):
                continue
            pts = entry.get("corners")
            ids = entry.get("ids")
            if isinstance(pts, list) and isinstance(ids, list):
                selected_frame_corners[str(k)] = {
                    "corners": pts,
                    "ids": [int(v) for v in ids],
                }
    return {
        "width": width,
        "height": height,
        "rmse": float(rmse_val) if rmse_val is not None else None,
        "rmse_quality_label": rmse_diag["label"],
        "rmse_quality_tone": tone_map.get(rmse_diag["status"], "info"),
        "camera_matrix": cm.tolist(),
        "distortion": dist.tolist(),
        "fx": float(cm[0, 0]),
        "fy": float(cm[1, 1]),
        "cx": float(cm[0, 2]),
        "cy": float(cm[1, 2]),
        "source_path": resolved_source,
        "diagnostics": diagnostics,
        "selected_frame_indices": selected_indices,
        "selected_frame_corners": selected_frame_corners,
        "selected_count": int(meta.get("selected_count") or len(selected_indices)),
        "candidate_count": candidate_count,
        "union_coverage": union_coverage,
        "video_file": video_file,
        "video_path": video_path,
        "video_exists": video_exists,
        "board": board_meta,
    }


class _VideoFrameSession:
    """Thread-safe VideoCapture session for fast frame preview and extraction."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._path: Path | None = None
        self._cap: cv2.VideoCapture | None = None
        self._frame_count = 0
        self._fps = 0.0
        self._width = 0
        self._height = 0
        self._next_pos = 0
        self._last_index = -1
        self._last_frame: np.ndarray | None = None

    def close(self) -> None:
        with self._lock:
            self._release_locked()

    def _release_locked(self) -> None:
        if self._cap is not None:
            try:
                self._cap.release()
            except Exception:
                pass
            self._cap = None
        self._path = None
        self._frame_count = 0
        self._fps = 0.0
        self._width = 0
        self._height = 0
        self._next_pos = 0
        self._last_index = -1
        self._last_frame = None

    def _open_locked(self, video_path: Path) -> None:
        self._release_locked()
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            raise RuntimeError(f"動画を開けませんでした: {video_path}")
        self._path = video_path
        self._cap = cap
        self._frame_count = max(0, int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0))
        self._fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        self._width = max(0, int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0))
        self._height = max(0, int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0))
        self._next_pos = 0

    def read_frame(
        self, video_path: Path, frame_index: int = 0, *, max_grab_gap: int = 8
    ) -> tuple[np.ndarray, dict[str, Any]]:
        _ensure_heavy_imports()
        resolved = video_path.resolve()
        with self._lock:
            if self._path != resolved or self._cap is None or not self._cap.isOpened():
                self._open_locked(resolved)
            assert self._cap is not None

            target = max(0, int(frame_index))
            if self._frame_count > 0:
                target = min(target, self._frame_count - 1)

            if self._last_index == target and self._last_frame is not None:
                return self._last_frame.copy(), self._meta_locked(target)

            frame: np.ndarray | None = None
            ok = False

            # Fast path: sequential or short forward step avoids expensive keyframe re-seek
            if target == self._next_pos:
                ok, frame = self._cap.read()
                if ok and frame is not None and frame.size > 0:
                    self._next_pos = target + 1
            elif self._next_pos < target <= self._next_pos + max(0, int(max_grab_gap)):
                step_ok = True
                for _ in range(target - self._next_pos):
                    if not self._cap.grab():
                        step_ok = False
                        break
                    self._next_pos += 1
                if step_ok:
                    ok, frame = self._cap.read()
                    if ok and frame is not None and frame.size > 0:
                        self._next_pos = target + 1

            if not ok or frame is None or frame.size == 0:
                self._cap.set(cv2.CAP_PROP_POS_FRAMES, float(target))
                ok, frame = self._cap.read()
                if ok and frame is not None and frame.size > 0:
                    self._next_pos = target + 1
                elif target > 0:
                    # Some muxers overestimate CAP_PROP_FRAME_COUNT by 1-2 frames
                    for fallback in (target - 1, target - 2, 0):
                        if fallback < 0:
                            continue
                        self._cap.set(cv2.CAP_PROP_POS_FRAMES, float(fallback))
                        ok, frame = self._cap.read()
                        if ok and frame is not None and frame.size > 0:
                            target = fallback
                            self._next_pos = target + 1
                            if fallback > 0 and self._frame_count > target + 1:
                                self._frame_count = target + 1
                            break

            if not ok or frame is None or frame.size == 0:
                self._release_locked()
                raise RuntimeError(f"動画フレーム #{target} を読み込めませんでした: {video_path}")

            h, w = frame.shape[:2]
            if self._width <= 0 or self._height <= 0:
                self._width = int(w)
                self._height = int(h)
            self._last_index = target
            self._last_frame = frame
            return frame.copy(), self._meta_locked(target)

    def _meta_locked(self, frame_index: int) -> dict[str, Any]:
        duration_sec = (
            (self._frame_count / self._fps)
            if (self._frame_count > 0 and self._fps > 0)
            else 0.0
        )
        return {
            "is_video": True,
            "frame_index": int(frame_index),
            "frame_count": int(self._frame_count),
            "fps": round(self._fps, 3) if self._fps > 0 else 0.0,
            "duration_sec": round(duration_sec, 2),
            "width": int(self._width),
            "height": int(self._height),
        }


class CarryGraphyApi:
    """Exposed as ``window.pywebview.api`` inside PyWebView."""

    def __init__(
        self,
        *,
        settings_store: SettingsStore | None = None,
        image_server: ImageServer | None = None,
    ) -> None:
        self.settings_store = settings_store or SettingsStore()
        self.image_server = image_server or ImageServer()
        self.video_media_server = VideoMediaServer()
        self._window: Any = None

        self._lock = threading.Lock()
        self._settings_lock = threading.Lock()
        self._calibration_process: subprocess.Popen[str] | None = None
        self._calibration_cancelled = False
        self._colab_thread: threading.Thread | None = None
        self._colab_cancel_event = threading.Event()
        self._colab_launcher = ColabCliLauncher(APP_DIR)

        # Active workflow state
        self._calibration_data: dict[str, Any] | None = None
        self._image_path: Path | None = None
        self._image_is_video = False
        self._image_frame_index = 0
        self._video_session = _VideoFrameSession()
        self._cal_frame_session = _VideoFrameSession()
        self._cal_corner_cache: OrderedDict[tuple[str, int, tuple[Any, ...]], tuple[Any, Any]] = OrderedDict()
        self._cal_detector_tls = threading.local()
        self._cal_corner_lock = threading.Lock()
        self._cal_stream_lock = threading.Lock()
        self._cal_stream_gen = 0
        self._cal_stream_proc: subprocess.Popen[bytes] | None = None
        self._cal_stream_thread: threading.Thread | None = None
        self._cal_export_lock = threading.Lock()
        self._cal_export_active = False
        self._cal_export_saved = 0
        self._cal_export_total = 0
        self._cal_export_proc: subprocess.Popen[bytes] | None = None
        self._cal_export_cancel = threading.Event()
        self._output_path: Path | None = None
        self._camera_matrix: np.ndarray | None = None
        self._undistort_camera_matrix: np.ndarray | None = None
        self._distortion: np.ndarray | None = None
        self._calibration_camera_matrix: np.ndarray | None = None
        self._calibration_image_size: tuple[int, int] = (0, 0)
        self._image_alignment: dict[str, object] = {}
        self._undistorted_image: np.ndarray | None = None
        self._image_width = 0
        self._image_height = 0
        self._warped_image: np.ndarray | None = None
        self._active_homography_matrix: np.ndarray | None = None
        self._active_homography_metadata: dict[str, Any] = {}
        self._verify_path: Path | None = None
        self._verify_matrix: np.ndarray | None = None
        self._verify_metadata: dict[str, Any] = {}
        self._verify_warped_image: np.ndarray | None = None
        self._directories: dict[str, str] = {}
        # Cache last decoded reference frame (path, mtime_ns, size, frame_index, image, meta)
        # so Phase 1 -> Phase 2 skips reopening and seeking the video.
        self._last_ref_frame: tuple[str, int, int, int, np.ndarray, dict[str, Any]] | None = None

        # Throttled event emitter (batches high-frequency logs/progress at 60ms)
        self._emit_lock = threading.Lock()
        self._emit_queue: list[tuple[str, dict[str, Any]]] = []
        self._emit_timer: threading.Timer | None = None
        self._warmup_started = False
        self._warm_daemon_proc: subprocess.Popen[str] | None = None
        self._warm_daemon_lock = threading.Lock()
        self._update_lock = threading.Lock()
        self._update_info: dict[str, Any] | None = None
        self._update_check_started = False
        self._update_downloading = False
        self._update_cancel = threading.Event()

    def set_window(self, window: Any) -> None:
        self._window = window

    def notify_frontend_ready(self) -> dict[str, Any]:
        """Called by frontend after first paint; triggers delayed low-priority warmup (~2.5s idle)."""
        if not self._warmup_started:
            self._warmup_started = True
            timer = threading.Timer(2.5, self.start_background_warmup)
            timer.daemon = True
            timer.start()
        if not self._update_check_started:
            self._update_check_started = True
            update_timer = threading.Timer(4.5, self._background_check_update)
            update_timer.daemon = True
            update_timer.start()
        return {"ok": True}

    def _background_check_update(self) -> None:
        try:
            res = check_latest_release(APP_VERSION)
            if res.get("available"):
                with self._update_lock:
                    self._update_info = res
                self._emit_event("pywebview:update", {"type": "available", "info": res})
        except Exception:
            pass

    def get_update_info(self) -> dict[str, Any]:
        with self._update_lock:
            if self._update_info is not None:
                return dict(self._update_info)
        return {"ok": True, "available": False, "current_version": APP_VERSION}

    def open_external_url(self, url: str) -> dict[str, Any]:
        target = str(url or "").strip()
        if not target.startswith("https://"):
            return {"ok": False, "error": "許可されていないURLです。"}
        try:
            webbrowser.open(target)
            return {"ok": True}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def cancel_app_update(self) -> dict[str, Any]:
        self._update_cancel.set()
        return {"ok": True}

    def start_app_update(self) -> dict[str, Any]:
        with self._update_lock:
            info = dict(self._update_info) if self._update_info else None
            if info is None or not info.get("available"):
                return {"ok": False, "error": "利用可能なアップデートはありません。"}
            if not info.get("can_auto_install"):
                rel_url = str(info.get("release_url") or "")
                if rel_url.startswith("https://"):
                    webbrowser.open(rel_url)
                return {"ok": True, "opened_browser": True}
            if self._update_downloading:
                return {"ok": False, "error": "現在アップデートをダウンロード中です。"}
            self._update_downloading = True
            self._update_cancel.clear()

        download_url = str(info.get("download_url") or "")
        expected_size = int(info.get("asset_size") or 0)

        def _update_worker() -> None:
            try:
                def _on_progress(downloaded: int, total: int) -> None:
                    self._emit_event(
                        "pywebview:update",
                        {"type": "progress", "downloaded": downloaded, "total": total},
                    )

                launched = download_and_launch_installer(
                    download_url,
                    cancel_event=self._update_cancel,
                    progress_cb=_on_progress,
                    expected_size=expected_size,
                )
                if launched is None:
                    self._emit_event("pywebview:update", {"type": "cancelled"})
                    return
                self._emit_event("pywebview:update", {"type": "launching"})

                def _close_window() -> None:
                    win = self._window
                    if win is not None:
                        try:
                            win.destroy()
                        except Exception:
                            pass

                t = threading.Timer(0.4, _close_window)
                t.daemon = True
                t.start()
            except Exception as exc:
                self._emit_event(
                    "pywebview:update",
                    {"type": "error", "error": f"アップデートのダウンロードに失敗しました: {exc}"},
                )
            finally:
                with self._update_lock:
                    self._update_downloading = False

        threading.Thread(target=_update_worker, daemon=True, name="AppUpdater").start()
        return {"ok": True, "started": True}

    def start_background_warmup(self) -> None:
        # Heavy imports are already warmed via wait_warmup(); do NOT spawn a separate Python
        # daemon subprocess at startup (prevents Defender scan & CPU spike during first 10 seconds).
        threading.Thread(
            target=_ensure_heavy_imports,
            daemon=True,
            name="CarryGraphyHeavyImportWarmup",
        ).start()

    def _ensure_warm_daemon(self) -> None:
        with self._warm_daemon_lock:
            if self._warm_daemon_proc is not None and self._warm_daemon_proc.poll() is None:
                return
            try:
                from ..core.calibration import build_worker_daemon_command

                cmd = build_worker_daemon_command()
                flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(
                    subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0
                )
                self._warm_daemon_proc = subprocess.Popen(
                    cmd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=flags,
                )
            except Exception:
                self._warm_daemon_proc = None

    def release_warm_calibration_worker(self) -> dict[str, Any]:
        """Terminate idle pre-warmed calibration daemon (e.g., when entering heavy video work)."""
        with self._warm_daemon_lock:
            proc = self._warm_daemon_proc
            self._warm_daemon_proc = None
        if proc is not None:
            try:
                if proc.poll() is None:
                    proc.terminate()
            except Exception:
                pass
        return {"ok": True}

    def wait_warmup(self) -> dict[str, Any]:
        _ensure_heavy_imports()
        return {"ok": True}

    def _flush_emitted_events(self) -> None:
        with self._emit_lock:
            self._emit_timer = None
            batch = self._emit_queue
            self._emit_queue = []
        if not batch:
            return
        win = self._window
        if win is None:
            return
        stmts = []
        for event_name, detail in batch:
            payload = json.dumps(detail, ensure_ascii=False)
            stmts.append(
                f"window.dispatchEvent(new CustomEvent({json.dumps(event_name)}, {{ detail: {payload} }}));"
            )
        try:
            win.evaluate_js("\n".join(stmts))
        except Exception:
            pass

    def _emit_event(self, event_name: str, detail: dict[str, Any]) -> None:
        win = self._window
        if win is None:
            return
        with self._emit_lock:
            # Coalesce high-frequency progress events to keep latest only inside each 60ms window
            if event_name == "calibration:progress":
                self._emit_queue = [
                    (ev, d) for (ev, d) in self._emit_queue if ev != "calibration:progress"
                ]
            self._emit_queue.append((event_name, detail))
            if self._emit_timer is None:
                t = threading.Timer(0.06, self._flush_emitted_events)
                t.daemon = True
                self._emit_timer = t
                t.start()

    # ------------------------------------------------------------------
    # Settings & OS helpers
    # ------------------------------------------------------------------

    def get_initial_state(self) -> dict[str, Any]:
        saved = self.settings_store.load()
        cal_defaults = {
            "video": "",
            "output": "",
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
            "k3_mode": "auto",
            "cpu_mode": "standard",
        }
        board_defaults = {
            "dpi": "300",
            "output": str(DEFAULT_RESULTS_DIR / "charuco_board.png"),
        }
        hom_defaults = {
            "image": "",
            "frame_index": 0,
            "width": "",
            "height": "",
            "output": "",
        }
        colab_defaults = {
            "mode": "local",
            "runtime": "T4",
            "high_mem": False,
            "notebook_url": "",
            "notebook_token": "",
        }
        saved_cal = get_section(saved, "calibration")
        saved_board = get_section(saved, "board")
        saved_hom = get_section(saved, "homography")
        saved_colab = get_section(saved, "colab")
        self._directories = {
            str(k): str(v) for k, v in get_section(saved, "directories").items() if isinstance(v, str)
        }
        loaded_cal = {
            k: ("" if k in {"video", "output"} else str(saved_cal.get(k, v)))
            for k, v in cal_defaults.items()
        }
        loaded_hom = {
            "image": "",
            "frame_index": 0,
            "width": str(saved_hom.get("width", hom_defaults["width"])),
            "height": str(saved_hom.get("height", hom_defaults["height"])),
            "output": "",
        }
        return {
            "ok": True,
            "calibration": loaded_cal,
            "board": {k: str(saved_board.get(k, v)) for k, v in board_defaults.items()},
            "homography": loaded_hom,
            "default_homography_output": "",
            "colab": {
                "mode": str(saved_colab.get("mode", colab_defaults["mode"])),
                "runtime": str(saved_colab.get("runtime", colab_defaults["runtime"])),
                "high_mem": bool(saved_colab.get("high_mem", colab_defaults["high_mem"])),
                "notebook_url": str(saved_colab.get("notebook_url", colab_defaults["notebook_url"])),
                "notebook_token": str(saved_colab.get("notebook_token", colab_defaults["notebook_token"])),
            },
            "colab_runtimes": list(SUPPORTED_RUNTIMES),
            "calibration_import": "",
            "homography_import": "",
            "resolution_choice": str(saved.get("resolution_choice", "calibration")),
            "loupe_enabled": bool(saved.get("loupe_enabled", True)),
            "advanced_calibration_open": bool(saved.get("advanced_calibration_open", False)),
            "dictionaries": list(_ARUCO_DICTIONARIES),
            "directories": dict(self._directories),
        }

    def save_settings(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            with self._settings_lock:
                existing = self.settings_store.load()
                cal_payload = {
                    k: v
                    for k, v in dict(payload.get("calibration", {})).items()
                    if k not in {"video", "output"}
                }
                hom_payload = {
                    k: v
                    for k, v in dict(payload.get("homography", {})).items()
                    if k not in {"image", "output"}
                }
                data = {
                    "calibration": cal_payload,
                    "board": dict(payload.get("board", {})),
                    "homography": hom_payload,
                    "colab": dict(payload.get("colab", {})),
                    "resolution_choice": str(payload.get("resolution_choice", "calibration")),
                    "loupe_enabled": bool(payload.get("loupe_enabled", True)),
                    "advanced_calibration_open": bool(payload.get("advanced_calibration_open", False)),
                    "directories": dict(self._directories),
                }
                if isinstance(existing.get("geometry"), str):
                    data["geometry"] = existing["geometry"]
                self.settings_store.save(data)
            return {"ok": True}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def pick_file(self, kind: str, initial_dir: str = "", default_name: str = "") -> dict[str, Any]:
        if self._window is None:
            return {"ok": False, "error": "ウィンドウが初期化されていません。"}
        try:
            import webview

            file_dialog_enum = getattr(webview, "FileDialog", None)
            dlg_open = getattr(file_dialog_enum, "OPEN", getattr(webview, "OPEN_DIALOG", 10))
            dlg_folder = getattr(file_dialog_enum, "FOLDER", getattr(webview, "FOLDER_DIALOG", 20))
            dlg_save = getattr(file_dialog_enum, "SAVE", getattr(webview, "SAVE_DIALOG", 30))

            start_dir = initial_dir or self._directories.get(kind, "")
            if start_dir:
                start_path = Path(start_dir)
                if start_path.is_file():
                    start_dir = str(start_path.parent)
                elif not start_path.exists():
                    start_dir = str(start_path.parent) if start_path.parent.exists() else ""

            if kind in {"folder", "homography_folder"}:
                result = self._window.create_file_dialog(dlg_folder, directory=start_dir)
            elif kind in {"save_board", "save_homography", "save_warped", "save_undistorted", "save_notebook"}:
                file_types = {
                    "save_board": ("PNG 画像 (*.png)",),
                    "save_homography": ("NumPy ファイル (*.npy)",),
                    "save_warped": ("PNG 画像 (*.png)", "JPEG 画像 (*.jpg;*.jpeg)"),
                    "save_undistorted": ("PNG 画像 (*.png)", "JPEG 画像 (*.jpg;*.jpeg)"),
                    "save_notebook": ("Jupyter Notebook (*.ipynb)",),
                }[kind]
                result = self._window.create_file_dialog(
                    dlg_save,
                    directory=start_dir,
                    save_filename=default_name or "output",
                    file_types=file_types,
                )
            else:
                filters = {
                    "video": ("動画ファイル (*.mp4;*.avi;*.mov;*.mkv;*.m4v)", "すべてのファイル (*.*)"),
                    "image": (
                        "画像と動画ファイル (*.png;*.jpg;*.jpeg;*.bmp;*.tif;*.tiff;*.mp4;*.avi;*.mov;*.mkv;*.m4v)",
                        "画像ファイル (*.png;*.jpg;*.jpeg;*.bmp;*.tif;*.tiff)",
                        "動画ファイル (*.mp4;*.avi;*.mov;*.mkv;*.m4v)",
                        "すべてのファイル (*.*)",
                    ),
                    "calibration_file": ("キャリブレーション結果 (*.npz;*.npy)", "すべてのファイル (*.*)"),
                    "homography_file": ("ホモグラフィ行列 (*.npy;*.npz)", "すべてのファイル (*.*)"),
                }.get(kind, ("すべてのファイル (*.*)",))
                result = self._window.create_file_dialog(
                    dlg_open,
                    directory=start_dir,
                    allow_multiple=False,
                    file_types=filters,
                )

            if not result:
                return {"ok": True, "cancelled": True, "path": ""}
            selected = str(result[0] if isinstance(result, (list, tuple)) else result)
            if selected:
                self._directories[kind] = str(
                    Path(selected) if kind in {"folder", "homography_folder"} else Path(selected).parent
                )
                try:
                    with self._settings_lock:
                        existing = self.settings_store.load()
                        existing["directories"] = dict(self._directories)
                        self.settings_store.save(existing)
                except Exception:
                    pass
            return {"ok": True, "cancelled": False, "path": selected}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def open_folder(self, path_str: str) -> dict[str, Any]:
        target = Path(path_str)
        if target.is_file():
            target = target.parent
        if not target.exists() and target.parent.exists():
            target = target.parent
        try:
            if sys.platform.startswith("win"):
                os.startfile(str(target))  # type: ignore[attr-defined]
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(target)])
            else:
                subprocess.Popen(["xdg-open", str(target)])
            return {"ok": True}
        except OSError as exc:
            return {"ok": False, "error": str(exc)}

    # ------------------------------------------------------------------
    # Step 1: ChArUco Board
    # ------------------------------------------------------------------

    def generate_board(self, values: dict[str, Any]) -> dict[str, Any]:
        _ensure_heavy_imports()
        try:
            spec = parse_board_spec({
                "squares_x": str(values.get("squares_x", "")),
                "squares_y": str(values.get("squares_y", "")),
                "square_length": str(values.get("square_length", "")),
                "marker_length": str(values.get("marker_length", "")),
                "dictionary": str(values.get("dictionary", "DICT_4X4_50")),
                "dpi": str(values.get("dpi", "300")),
            })
            output_raw = str(values.get("output", "")).strip()
            if not output_raw:
                return {"ok": False, "error": "出力 PNG のパスを指定してください。"}
            output_path = Path(output_raw)
            if output_path.suffix.lower() != ".png":
                output_path = output_path.with_suffix(".png")
            image = save_board_image(spec, output_path)
            width_px, height_px = int(image.shape[1]), int(image.shape[0])
            preview_url = self.image_server.set_image("board", image, ext=".png")
            return {
                "ok": True,
                "output_path": str(output_path),
                "width_px": width_px,
                "height_px": height_px,
                "preview_url": preview_url,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def get_aruco_sample(self, dictionary_name: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        try:
            dict_id = getattr(cv2.aruco, dictionary_name, None)
            if dict_id is None:
                return {"ok": False, "error": f"Unknown ArUco dictionary: {dictionary_name}"}
            dictionary = cv2.aruco.getPredefinedDictionary(dict_id)
            if hasattr(dictionary, "generateImageMarker"):
                marker = dictionary.generateImageMarker(0, 96)
            elif hasattr(cv2.aruco, "generateImageMarker"):
                marker = cv2.aruco.generateImageMarker(dictionary, 0, 96)
            else:
                marker = cv2.aruco.drawMarker(dictionary, 0, 96)
            bordered = cv2.copyMakeBorder(
                marker, 8, 8, 8, 8, cv2.BORDER_CONSTANT, value=255
            )
            ok, encoded = cv2.imencode(".png", bordered)
            if not ok:
                return {"ok": False, "error": "サンプルマーカーの生成に失敗しました。"}
            b64 = base64.b64encode(encoded.tobytes()).decode("ascii")
            parts = dictionary_name.split("_")
            grid = parts[1].lower().replace("x", "×") if len(parts) >= 2 else ""
            count = parts[2] if len(parts) >= 3 else ""
            return {
                "ok": True,
                "data_url": f"data:image/png;base64,{b64}",
                "grid": grid,
                "count": count,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def _load_reference_media(
        self,
        media_path: Path,
        frame_index: int = 0,
    ) -> tuple[np.ndarray, dict[str, Any]]:
        _ensure_heavy_imports()
        suffix = media_path.suffix.lower()
        if suffix in IMAGE_EXTENSIONS:
            image = read_image_color(media_path)
            if image is None or image.size == 0:
                raise RuntimeError(f"画像を読み込めませんでした: {media_path}")
            h, w = image.shape[:2]
            return image, {
                "is_video": False,
                "frame_index": 0,
                "frame_count": 1,
                "fps": 0.0,
                "duration_sec": 0.0,
                "width": int(w),
                "height": int(h),
            }
        if suffix in VIDEO_EXTENSIONS:
            resolved = media_path.resolve()
            try:
                st = resolved.stat()
                cache_key = (str(resolved).lower(), int(st.st_mtime_ns), int(st.st_size), max(0, int(frame_index)))
                cached = self._last_ref_frame
                if cached is not None and cached[:4] == cache_key:
                    return cached[4], dict(cached[5])
            except OSError:
                cache_key = None
            image, meta = self._video_session.read_frame(media_path, frame_index=frame_index)
            if cache_key is not None:
                self._last_ref_frame = (cache_key[0], cache_key[1], cache_key[2], cache_key[3], image, dict(meta))
            return image, meta
        raise RuntimeError(f"対応していないファイル形式です: {media_path.suffix}")

    @staticmethod
    def _resize_preview_frame(image: np.ndarray, max_dim_limit: int) -> np.ndarray:
        height, width = image.shape[:2]
        max_dim = max(width, height)
        if max_dim <= max_dim_limit:
            return image
        scale = float(max_dim_limit) / float(max_dim)
        return cv2.resize(
            image,
            (max(1, int(round(width * scale))), max(1, int(round(height * scale)))),
            interpolation=cv2.INTER_AREA,
        )

    def preview_reference_image(
        self,
        image_path_str: str,
        frame_index: int = 0,
    ) -> dict[str, Any]:
        raw_path = image_path_str.strip()
        if not raw_path:
            return {"ok": False, "error": "基準画像・動画パスが空です。"}
        img_path = Path(raw_path)
        if not img_path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {img_path}"}
        try:
            image, meta = self._load_reference_media(img_path, frame_index=frame_index)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        thumb = self._resize_preview_frame(image, 960)
        ext = ".jpg" if meta["is_video"] else ".png"
        preview_url = self.image_server.set_image("reference_preview", thumb, ext=ext)
        return {
            "ok": True,
            **meta,
            "preview_url": preview_url,
        }

    def pause_video_picker(self) -> dict[str, Any]:
        """Pause background video prefetching when the frame picker modal is closed."""
        try:
            self.video_media_server.pause_all()
        except Exception:
            pass
        return {"ok": True}

    def prepare_video_picker(self, video_path_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw_path = str(video_path_str or "").strip()
        if not raw_path:
            return {"ok": False, "error": "動画パスが空です。"}
        video_path = Path(raw_path)
        if not video_path.is_file():
            return {"ok": False, "error": f"動画ファイルが見つかりません: {video_path}"}
        if video_path.suffix.lower() not in VIDEO_EXTENSIONS:
            return {"ok": False, "error": f"対応していない動画形式です: {video_path.suffix}"}
        try:
            self.video_media_server.resume_all()
            info = probe_video_metadata(str(video_path))
            token = self.video_media_server.register_video(
                info["file_path"],
                total_frames=int(info["total_frames"]),
                fps=float(info["fps"]),
                fps_str=str(info["fps_str"]),
                width=int(info["width"]),
                height=int(info["height"]),
                codec_name=str(info["codec_name"]),
                has_audio=bool(info.get("has_audio", False)),
                audio_codec=str(info.get("audio_codec", "")),
            )
            cache = self.video_media_server.get_cache(token)
            urls = self.video_media_server.get_session_urls(token)
            return {
                "ok": True,
                "file_path": info["file_path"],
                "file_name": info["file_name"],
                "width": int(info["width"]),
                "height": int(info["height"]),
                "fps": float(info["fps"]),
                "fps_str": str(info["fps_str"]),
                "duration_sec": float(info["duration"]),
                "frame_count": int(info["total_frames"]),
                "codec_name": str(info["codec_name"]),
                "has_audio": bool(info.get("has_audio", False)),
                "token": token,
                "scrub_step": int(cache.scrub_step if cache is not None else 1),
                **urls,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def preview_video_frame(
        self,
        video_path_str: str,
        frame_index: int = 0,
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw_path = str(video_path_str or "").strip()
        if not raw_path:
            return {"ok": False, "error": "動画パスが空です。"}
        video_path = Path(raw_path)
        if not video_path.is_file():
            return {"ok": False, "error": f"動画ファイルが見つかりません: {video_path}"}
        if video_path.suffix.lower() not in VIDEO_EXTENSIONS:
            return {"ok": False, "error": f"対応していない動画形式です: {video_path.suffix}"}
        try:
            frame, meta = self._video_session.read_frame(video_path, frame_index=frame_index)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        thumb = self._resize_preview_frame(frame, 1280)
        preview_url = self.image_server.set_image("frame_picker_preview", thumb, ext=".jpg")
        return {
            "ok": True,
            **meta,
            "preview_url": preview_url,
        }

    def preview_video(self, video_path_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw_path = video_path_str.strip()
        if not raw_path:
            return {"ok": False, "error": "動画パスが空です。"}
        video_path = Path(raw_path)
        if not video_path.is_file():
            return {"ok": False, "error": f"動画ファイルが見つかりません: {video_path}"}
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            return {"ok": False, "error": f"動画を開けませんでした: {video_path}"}
        try:
            frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
            ok, frame = cap.read()
            if not ok or frame is None or frame.size == 0:
                return {"ok": False, "error": "動画の最初のフレームを読み込めませんでした。"}
            height, width = frame.shape[:2]
            max_dim = max(width, height)
            if max_dim > 720:
                scale = 720.0 / float(max_dim)
                thumb = cv2.resize(
                    frame,
                    (max(1, int(round(width * scale))), max(1, int(round(height * scale)))),
                    interpolation=cv2.INTER_AREA,
                )
            else:
                thumb = frame
            preview_url = self.image_server.set_image("video_preview", thumb, ext=".png")
            duration_sec = (frame_count / fps) if (frame_count > 0 and fps > 0) else 0.0
            return {
                "ok": True,
                "width": int(width),
                "height": int(height),
                "fps": round(fps, 2),
                "frame_count": frame_count,
                "duration_sec": round(duration_sec, 1),
                "preview_url": preview_url,
            }
        finally:
            cap.release()

    # ------------------------------------------------------------------
    # Colab Hybrid Execution Helpers
    # ------------------------------------------------------------------

    def colab_get_status(self) -> dict[str, Any]:
        try:
            return {"ok": True, **self._colab_launcher.get_status()}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def colab_test_connection(self, server_url: str, api_token: str) -> dict[str, Any]:
        try:
            health = ColabClient(server_url, api_token).check_health(timeout=10.0)
            return {"ok": True, "health": health}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def colab_start_ssh(self, runtime: str = "T4", high_mem: bool = False) -> dict[str, Any]:
        try:
            status = self._colab_launcher.ensure_started(runtime=runtime, high_mem=bool(high_mem))
            return {"ok": True, **status}
        except Exception as exc:
            return {"ok": False, "error": str(exc), **self._colab_launcher.get_status()}

    def colab_stop_ssh(self) -> dict[str, Any]:
        try:
            return {"ok": True, **self._colab_launcher.stop()}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def colab_export_notebook(self, target_path: str = "") -> dict[str, Any]:
        src = APP_DIR / "colab" / "launch_colab_server.ipynb"
        if not src.is_file():
            return {"ok": False, "error": f"ノートブックが見つかりません: {src}"}
        dest_raw = target_path.strip()
        if not dest_raw:
            picked = self.pick_file("save_notebook", default_name="launch_colab_server.ipynb")
            if not picked.get("ok"):
                return picked
            if picked.get("cancelled"):
                return {"ok": True, "cancelled": True, "path": ""}
            dest_raw = str(picked.get("path", ""))
        if not dest_raw:
            return {"ok": True, "cancelled": True, "path": ""}
        try:
            dest = Path(dest_raw)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            return {"ok": True, "cancelled": False, "path": str(dest)}
        except OSError as exc:
            return {"ok": False, "error": str(exc)}

    # ------------------------------------------------------------------
    # Step 2: Calibration
    # ------------------------------------------------------------------

    def check_calibration_output_conflict(self, output_dir_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw = str(output_dir_str or "").strip()
        if not raw:
            return {"ok": True, "has_conflict": False, "existing_files": [], "next_suffix": "_2", "next_files": []}
        out_dir = Path(raw).expanduser()
        if not out_dir.is_absolute():
            out_dir = APP_DIR / out_dir
        return {"ok": True, **resolve_calibration_output_plan(out_dir)}

    def check_homography_output_conflict(self, output_dir_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw = _normalize_homography_output_dir(str(output_dir_str or ""))
        if not raw:
            return {"ok": True, "has_conflict": False, "existing_files": [], "next_suffix": "_2", "next_files": []}
        out_dir = Path(raw).expanduser()
        if not out_dir.is_absolute():
            out_dir = APP_DIR / out_dir
        return {"ok": True, **resolve_homography_output_plan(out_dir)}

    def is_calibration_running(self) -> bool:
        with self._lock:
            local_busy = self._calibration_process is not None and self._calibration_process.poll() is None
            colab_busy = self._colab_thread is not None and self._colab_thread.is_alive()
            return local_busy or colab_busy

    def _emit_calibration_summary_logs(self, data: dict[str, Any], target_path: Path) -> None:
        meta = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
        if meta:
            cov_pct = float(meta.get("union_coverage", 0.0)) * 100.0
            self._emit_event(
                "pywebview:calibration",
                {
                    "type": "log",
                    "line": (
                        f"採用フレーム: {meta.get('selected_count', '-')} / "
                        f"候補 {meta.get('candidate_count', '-')}（カバレッジ {cov_pct:.1f}%）"
                    ),
                },
            )
            if meta.get("k3_mode") == "fixed":
                k3_text = "歪み係数 k3: 固定（0）"
            elif meta.get("k3_fixed"):
                k3_text = "歪み係数 k3: 自動固定（有効）"
            else:
                k3_text = "歪み係数 k3: 自動（自由）"
            self._emit_event(
                "pywebview:calibration",
                {"type": "log", "line": k3_text},
            )
            if meta.get("fallback_used"):
                self._emit_event(
                    "pywebview:calibration",
                    {
                        "type": "log",
                        "line": "単調性フォールバック: 使用（k2・k3 固定で再計算）",
                    },
                )
        self._emit_event("pywebview:calibration", {"type": "log", "line": f"保存先: {target_path}"})

    def start_calibration(self, values: dict[str, Any]) -> dict[str, Any]:
        _ensure_heavy_imports()
        with self._lock:
            local_busy = self._calibration_process is not None and self._calibration_process.poll() is None
            colab_busy = self._colab_thread is not None and self._colab_thread.is_alive()
            if local_busy or colab_busy:
                return {"ok": False, "error": "すでにキャリブレーション解析を実行中です。"}
            self._calibration_cancelled = False
            self._colab_cancel_event.clear()

        video_raw = str(values.get("video", "")).strip()
        output_raw = str(values.get("output", "")).strip()
        if not video_raw:
            return {"ok": False, "error": "キャリブレーション用の動画ファイルを選択してください。"}
        video_path = Path(video_raw)
        if not video_path.is_file():
            return {"ok": False, "error": f"動画ファイルが見つかりません: {video_path}"}
        if not output_raw:
            return {"ok": False, "error": "結果の保存フォルダを指定してください。"}

        output_dir = Path(output_raw).expanduser()
        if not output_dir.is_absolute():
            output_dir = APP_DIR / output_dir
        conflict_mode = str(values.get("conflict_mode", "overwrite")).strip().lower()
        suffix = resolve_calibration_output_plan(output_dir)["next_suffix"] if conflict_mode == "rename" else ""
        npz_filename = f"calibration{suffix}.npz"
        summary_filename = f"calibration_summary{suffix}.txt"

        exec_mode = str(values.get("exec_mode", "local")).strip()
        effective_cpu_mode = (
            "max"
            if exec_mode in {"colab_ssh", "colab_notebook"}
            else str(values.get("cpu_mode", "standard"))
        )
        try:
            config = build_worker_config({
                "video": str(video_path),
                "output": str(output_dir),
                "output_filename": npz_filename,
                "squares_x": int(str(values.get("squares_x", "7"))),
                "squares_y": int(str(values.get("squares_y", "5"))),
                "square_length": float(str(values.get("square_length", "30"))),
                "marker_length": float(str(values.get("marker_length", "22"))),
                "dictionary": str(values.get("dictionary", "DICT_4X4_50")),
                "top_n": int(str(values.get("top_n", "30"))),
                "stride": int(str(values.get("stride", "5"))),
                "blur_threshold": float(str(values.get("blur_threshold", "30"))),
                "min_corners": int(str(values.get("min_corners", "8"))),
                "max_frames": int(str(values.get("max_frames", "0"))),
                "low_coverage": float(str(values.get("low_coverage", "0.40"))),
                "k3_mode": str(values.get("k3_mode", "auto")),
                "cpu_mode": effective_cpu_mode,
            })
        except ValueError as exc:
            return {"ok": False, "error": f"設定値の形式が正しくありません: {exc}"}

        if exec_mode in {"colab_ssh", "colab_notebook"}:
            def _colab_worker() -> None:
                self.video_media_server.pause_all()
                try:
                    if exec_mode == "colab_ssh":
                        status = self._colab_launcher.ensure_started(
                            runtime=str(values.get("colab_runtime", "T4")),
                            high_mem=bool(values.get("colab_high_mem", False)),
                            log_cb=lambda msg: self._emit_event("pywebview:calibration", {"type": "log", "line": msg}),
                        )
                        server_url = str(status.get("server_url", ""))
                        api_token = str(status.get("api_token", ""))
                    else:
                        server_url = str(values.get("colab_url", "")).strip()
                        api_token = str(values.get("colab_token", "")).strip()

                    client = ColabClient(server_url, api_token)
                    colab_fallback_logged = False

                    def _on_colab_progress(prog: dict[str, Any]) -> None:
                        nonlocal colab_fallback_logged
                        if not colab_fallback_logged and prog.get("stage") == "fallback":
                            colab_fallback_logged = True
                            self._emit_event(
                                "pywebview:calibration",
                                {
                                    "type": "log",
                                    "line": "単調性チェックのため制約を追加して再計算しています...",
                                },
                            )
                        self._emit_event("pywebview:calibration", {"type": "progress", "progress": prog})

                    client.run_calibration_job(
                        video_path,
                        config,
                        output_dir,
                        output_filename=npz_filename,
                        cancel_event=self._colab_cancel_event,
                        progress_cb=_on_colab_progress,
                        log_cb=lambda line: self._emit_event("pywebview:calibration", {"type": "log", "line": line}),
                    )
                    data = read_calibration_result(output_dir, filename=npz_filename)
                    summary_path = write_calibration_summary(output_dir, data, filename=summary_filename)
                    self._calibration_data = data
                    self._emit_calibration_summary_logs(data, output_dir / npz_filename)
                    suggested_hom = str(_derive_homography_output_dir(output_dir, is_file=False))
                    self._emit_event(
                        "pywebview:calibration",
                        {
                            "type": "done",
                            "calibration": _serialize_calibration_data(data, str(output_dir / npz_filename)),
                            "summary_path": str(summary_path),
                            "suggested_homography_output": suggested_hom,
                        },
                    )
                except ColabCancelledError:
                    self._emit_event("pywebview:calibration", {"type": "cancelled"})
                except Exception as exc:
                    self._emit_event("pywebview:calibration", {"type": "error", "error": str(exc)})
                finally:
                    self.video_media_server.resume_all()
                    with self._lock:
                        self._colab_thread = None

            t = threading.Thread(target=_colab_worker, daemon=True, name="ColabCalibrationRunner")
            with self._lock:
                self._colab_thread = t
            t.start()
            return {"ok": True}

        thumb_cache_dir = Path(tempfile.mkdtemp(prefix="sico_cal_thumbs_"))
        config["thumb_cache_dir"] = str(thumb_cache_dir)
        command = build_worker_command(config)

        def _worker() -> None:
            self.video_media_server.pause_all()
            try:
                worker_env = os.environ.copy()
                worker_env["PYTHONUTF8"] = "1"
                worker_env["PYTHONIOENCODING"] = "utf-8"
                proc = subprocess.Popen(
                    command,
                    cwd=APP_DIR,
                    env=worker_env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    creationflags=(
                        getattr(subprocess, "CREATE_NO_WINDOW", 0)
                        if sys.platform.startswith("win")
                        else 0
                    ),
                )
                with self._lock:
                    self._calibration_process = proc
                logged_stages: set[str] = set()
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    if line.startswith("PROGRESS "):
                        try:
                            progress = json.loads(line[len("PROGRESS "):])
                        except json.JSONDecodeError:
                            if not _is_noisy_stderr_line(line):
                                self._emit_event("pywebview:calibration", {"type": "log", "line": line})
                        else:
                            stage = str(progress.get("stage") or "")
                            if stage and stage not in logged_stages:
                                detail = str(progress.get("detail") or "").strip()
                                if stage == "scan":
                                    logged_stages.add(stage)
                                    self._emit_event(
                                        "pywebview:calibration",
                                        {"type": "log", "line": "動画スキャンを開始しました"},
                                    )
                                elif stage in {"select", "calibration"} and detail:
                                    logged_stages.add(stage)
                                    self._emit_event(
                                        "pywebview:calibration",
                                        {"type": "log", "line": detail},
                                    )
                                elif stage == "fallback":
                                    logged_stages.add(stage)
                                    self._emit_event(
                                        "pywebview:calibration",
                                        {
                                            "type": "log",
                                            "line": "単調性チェックのため制約を追加して再計算しています...",
                                        },
                                    )
                            self._emit_event("pywebview:calibration", {"type": "progress", "progress": progress})
                    elif line.startswith("SUMMARY "):
                        continue
                    elif line:
                        if _is_noisy_stderr_line(line):
                            continue
                        clean_line = line[len("ERROR "):].strip() if line.startswith("ERROR ") else line
                        if clean_line:
                            self._emit_event("pywebview:calibration", {"type": "log", "line": clean_line})
                return_code = proc.wait()
                with self._lock:
                    cancelled = self._calibration_cancelled
                    self._calibration_cancelled = False
                    self._calibration_process = None
                if cancelled:
                    self._emit_event("pywebview:calibration", {"type": "cancelled"})
                    return
                if return_code != 0:
                    self._emit_event(
                        "pywebview:calibration",
                        {"type": "error", "error": f"解析が失敗しました（終了コード {return_code}）。ログを確認してください。"},
                    )
                    return

                data = read_calibration_result(output_dir, filename=npz_filename)
                if thumb_cache_dir.is_dir():
                    video_path_obj = Path(str(config["video"]))
                    for jpg_file in thumb_cache_dir.glob("*.jpg"):
                        try:
                            idx = int(jpg_file.stem)
                            slot = self._cal_slot_name(video_path_obj, idx, False, 480)
                            self.image_server.set_encoded_bytes(
                                slot, jpg_file.read_bytes(), mime="image/jpeg"
                            )
                        except (ValueError, OSError):
                            continue
                summary_path = write_calibration_summary(output_dir, data, filename=summary_filename)
                self._calibration_data = data
                self._emit_calibration_summary_logs(data, output_dir / npz_filename)
                suggested_hom = str(_derive_homography_output_dir(output_dir, is_file=False))
                self._emit_event(
                    "pywebview:calibration",
                    {
                        "type": "done",
                        "calibration": _serialize_calibration_data(data, str(output_dir / npz_filename)),
                        "summary_path": str(summary_path),
                        "suggested_homography_output": suggested_hom,
                    },
                )
            except Exception as exc:
                with self._lock:
                    cancelled = self._calibration_cancelled
                    self._calibration_cancelled = False
                    self._calibration_process = None
                if cancelled:
                    self._emit_event("pywebview:calibration", {"type": "cancelled"})
                else:
                    self._emit_event("pywebview:calibration", {"type": "error", "error": str(exc)})
            finally:
                shutil.rmtree(thumb_cache_dir, ignore_errors=True)
                self.video_media_server.resume_all()

        threading.Thread(target=_worker, daemon=True, name="CalibrationRunner").start()
        return {"ok": True}

    def cancel_calibration(self) -> dict[str, Any]:
        with self._lock:
            colab_active = self._colab_thread is not None and self._colab_thread.is_alive()
            if colab_active:
                self._colab_cancel_event.set()
            proc = self._calibration_process
            if proc is None or proc.poll() is not None:
                return {"ok": True, "cancelled": colab_active}
            self._calibration_cancelled = True

        def _terminate_proc() -> None:
            no_window = (
                getattr(subprocess, "CREATE_NO_WINDOW", 0)
                if sys.platform.startswith("win")
                else 0
            )
            try:
                if sys.platform.startswith("win"):
                    if proc.poll() is None:
                        proc.kill()
                    try:
                        proc.wait(timeout=0.5)
                    except subprocess.TimeoutExpired:
                        if proc.pid:
                            subprocess.run(
                                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                                capture_output=True,
                                timeout=5,
                                creationflags=no_window,
                            )
                else:
                    if proc.poll() is None:
                        proc.terminate()
                        try:
                            proc.wait(timeout=1.0)
                        except subprocess.TimeoutExpired:
                            proc.kill()
            except Exception:
                pass

        threading.Thread(target=_terminate_proc, daemon=True, name="CalibrationCancelRunner").start()
        return {"ok": True, "cancelled": True}

    def import_calibration(self, path_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        path = Path(path_str.strip())
        if not path_str.strip():
            return {"ok": False, "error": "キャリブレーション結果ファイル（.npz / .npy）を選択してください。"}
        if not path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {path}"}
        try:
            data = load_calibration_file(path)
            self._calibration_data = data
            suggested_hom = str(_derive_homography_output_dir(path, is_file=True))
            return {
                "ok": True,
                "calibration": _serialize_calibration_data(data, str(path)),
                "suggested_homography_output": suggested_hom,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    # ------------------------------------------------------------------
    # Step 3 & 4: Homography Preparation & Point Selection
    # ------------------------------------------------------------------

    def prepare_homography_image(
        self,
        image_path_str: str,
        resolution_mode: str | None = None,
        frame_index: int = 0,
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        if self._calibration_data is None:
            return {"ok": False, "error": "先にキャリブレーションを実行するか、既存データを読み込んでください。"}
        img_raw = image_path_str.strip()
        if not img_raw:
            return {"ok": False, "error": "基準画像または動画を選択してください。"}
        img_path = Path(img_raw)
        if not img_path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {img_path}"}
        if img_path.suffix.lower() not in IMAGE_EXTENSIONS and img_path.suffix.lower() not in VIDEO_EXTENSIONS:
            return {"ok": False, "error": f"対応していないファイル形式です: {img_path.suffix}"}

        try:
            image, media_meta = self._load_reference_media(img_path, frame_index=frame_index)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        height, width = image.shape[:2]
        cal_w = int(self._calibration_data["width"])
        cal_h = int(self._calibration_data["height"])
        cal_camera_matrix = np.asarray(self._calibration_data["camera_matrix"], dtype=np.float64)
        distortion = np.asarray(self._calibration_data["distortion"], dtype=np.float64)

        if (width, height) != (cal_w, cal_h):
            if resolution_mode is None:
                aspect_mismatch = abs((width / float(height)) - (cal_w / float(cal_h))) > 0.01
                return {
                    "ok": True,
                    "needs_resolution_choice": True,
                    "aspect_ratio_mismatch": aspect_mismatch,
                    "image_size": [width, height],
                    "calibration_size": [cal_w, cal_h],
                }
            if resolution_mode == "calibration":
                image, camera_matrix, alignment = align_to_calibration_resolution(
                    image, cal_camera_matrix, (width, height), (cal_w, cal_h)
                )
            elif resolution_mode == "reference":
                image, camera_matrix, alignment = align_to_reference_resolution(
                    image, cal_camera_matrix, (width, height), (cal_w, cal_h)
                )
            elif resolution_mode == "center_crop":
                image, camera_matrix, alignment = align_to_center_crop(
                    image, cal_camera_matrix, (width, height), (cal_w, cal_h)
                )
            else:
                return {"ok": False, "error": f"不明な解像度調整モードです: {resolution_mode}"}
        else:
            camera_matrix = cal_camera_matrix.copy()
            alignment = {"mode": "same_resolution"}

        proc_h, proc_w = image.shape[:2]
        new_camera_matrix, _ = cv2.getOptimalNewCameraMatrix(
            camera_matrix,
            distortion,
            (proc_w, proc_h),
            alpha=1.0,
            newImgSize=(proc_w, proc_h),
        )
        undistorted = cv2.undistort(image, camera_matrix, distortion, None, new_camera_matrix)
        out_h, out_w = undistorted.shape[:2]

        self._image_path = img_path
        self._image_is_video = bool(media_meta["is_video"])
        self._image_frame_index = int(media_meta["frame_index"])
        self._camera_matrix = camera_matrix
        self._undistort_camera_matrix = new_camera_matrix
        self._distortion = distortion
        self._calibration_camera_matrix = cal_camera_matrix
        self._calibration_image_size = (cal_w, cal_h)
        self._image_alignment = alignment
        self._undistorted_image = undistorted
        self._image_width = out_w
        self._image_height = out_h

        # Pause background video prefetching while the user selects corners in Phase 2
        try:
            self.video_media_server.pause_all()
        except Exception:
            pass
        image_url = self.image_server.set_image("undistorted", undistorted, ext=".png")
        return {
            "ok": True,
            "needs_resolution_choice": False,
            "width": out_w,
            "height": out_h,
            "image_url": image_url,
            "alignment": alignment,
        }

    def import_homography(self, path_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        path = Path(path_str.strip())
        if not path_str.strip():
            return {"ok": False, "error": "ホモグラフィ行列ファイル（.npy / .npz）を選択してください。"}
        if not path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {path}"}
        if path.suffix.lower() not in HOMOGRAPHY_FILE_EXTENSIONS:
            return {"ok": False, "error": ".npy または .npz ファイルを選択してください。"}
        try:
            matrix, has_meta, metadata = load_homography_with_metadata(path)
            self._output_path = path
            self._warped_image = None
            txt_path = homography_summary_txt_path(path)
            bundle_path = homography_bundle_path(path)
            if not metadata and bundle_path != path and bundle_path.is_file():
                try:
                    _, _, sibling_meta = load_homography_with_metadata(bundle_path)
                    if sibling_meta:
                        metadata = sibling_meta
                except Exception:
                    pass
            diagnostics = evaluate_homography_from_metadata(matrix, metadata)
            self._active_homography_matrix = matrix
            self._active_homography_metadata = dict(metadata)
            return {
                "ok": True,
                "loaded": True,
                "has_embedded_metadata": bool(has_meta),
                "matrix": matrix.tolist(),
                "matrix_text": format_matrix(matrix),
                "output_path": str(path),
                "txt_path": str(txt_path),
                "txt_exists": txt_path.is_file(),
                "bundle_path": str(bundle_path),
                "bundle_exists": bundle_path.is_file(),
                "warped_preview_url": "",
                "diagnostics": diagnostics,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def compute_and_save_homography(
        self,
        points: list[list[float]],
        width_text: str,
        height_text: str,
        output_dir_str: str,
        conflict_mode: str = "overwrite",
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        if (
            self._undistorted_image is None
            or self._image_path is None
            or self._camera_matrix is None
            or self._distortion is None
            or self._calibration_camera_matrix is None
        ):
            return {"ok": False, "error": "基準画像が準備されていません。Step 3 へ戻ってください。"}

        out_raw = _normalize_homography_output_dir(str(output_dir_str or ""))
        if not out_raw:
            return {"ok": False, "error": "ホモグラフィ行列の出力フォルダを指定してください。"}
        output_dir = Path(out_raw).expanduser()
        if not output_dir.is_absolute():
            output_dir = APP_DIR / output_dir
        mode = str(conflict_mode or "overwrite").strip().lower()
        suffix = resolve_homography_output_plan(output_dir)["next_suffix"] if mode == "rename" else ""
        bundle_path, _ = homography_output_paths(output_dir, suffix)

        try:
            width_m, height_m = parse_plane_size(str(width_text), str(height_text))
            pts = [(float(p[0]), float(p[1])) for p in points]
            matrix, source, destination = compute_homography(pts, width_m, height_m)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        cal_rmse = self._calibration_data.get("rmse") if isinstance(self._calibration_data, dict) else None
        metadata = build_metadata(
            image_size=(self._image_width, self._image_height),
            image_path=self._image_path,
            camera_matrix=self._camera_matrix,
            undistort_camera_matrix=self._undistort_camera_matrix,
            calibration_camera_matrix=self._calibration_camera_matrix,
            calibration_image_size=self._calibration_image_size,
            image_alignment=self._image_alignment,
            distortion=self._distortion,
            source=source,
            destination=destination,
            width_m=width_m,
            height_m=height_m,
            calibration_rmse=float(cal_rmse) if isinstance(cal_rmse, (int, float, np.number)) else None,
        )
        if self._image_is_video:
            metadata["image_frame_index"] = int(self._image_frame_index)
        try:
            txt_path = save_homography(bundle_path, matrix, metadata)
        except OSError as exc:
            return {"ok": False, "error": f"保存に失敗しました: {exc}"}

        cal_source = str(self._calibration_data.get("source", "")) if isinstance(self._calibration_data, dict) else ""
        _cleanup_sibling_calibration_files(output_dir, cal_source)

        self._output_path = bundle_path
        self._active_homography_matrix = matrix
        self._active_homography_metadata = dict(metadata)
        diagnostics = evaluate_homography_from_metadata(matrix, metadata)
        target_mm_per_px = diagnostics["resolution"]["center_mm_per_px"]
        warped, warp_scale_info = warp_full_image_with_scale(
            self._undistorted_image,
            matrix,
            pts,
            width_m,
            height_m,
            target_mm_per_px=target_mm_per_px,
        )
        self._warped_image = warped
        warped_url = self.image_server.set_image("warped", warped, ext=".png") if warped is not None else ""
        warped_thumb_url = ""
        if warped is not None:
            thumb = self._resize_preview_frame(warped, 1600)
            warped_thumb_url = self.image_server.set_image("warped_thumb", thumb, ext=".png")
        diagnostics["warped_scale"] = warp_scale_info

        return {
            "ok": True,
            "loaded": False,
            "has_embedded_metadata": True,
            "matrix": matrix.tolist(),
            "matrix_text": format_matrix(matrix),
            "output_path": str(bundle_path),
            "txt_path": str(txt_path),
            "txt_exists": txt_path.is_file(),
            "bundle_path": str(bundle_path),
            "bundle_exists": bundle_path.is_file(),
            "warped_preview_url": warped_url,
            "warped_thumb_url": warped_thumb_url,
            "diagnostics": diagnostics,
        }

    def apply_homography_to_image(self, image_path_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        if self._active_homography_matrix is None:
            return {"ok": False, "error": "適用するホモグラフィ行列が読み込まれていません。"}
        img_raw = str(image_path_str or "").strip()
        if not img_raw:
            return {"ok": False, "error": "確認用の画像を選択してください。"}
        img_path = Path(img_raw)
        if not img_path.is_file():
            return {"ok": False, "error": f"画像が見つかりません: {img_path}"}
        if img_path.suffix.lower() not in IMAGE_EXTENSIONS:
            return {"ok": False, "error": f"対応していない画像形式です: {img_path.suffix}"}
        image = read_image_color(img_path)
        if image is None or image.size == 0:
            return {"ok": False, "error": f"画像を読み込めませんでした: {img_path}"}

        diagnostics = evaluate_homography_from_metadata(
            self._active_homography_matrix, self._active_homography_metadata
        )
        target_mm_per_px = diagnostics["resolution"]["center_mm_per_px"]
        warped, warp_scale_info = warp_image_with_loaded_homography(
            image,
            self._active_homography_matrix,
            self._active_homography_metadata,
            target_mm_per_px=target_mm_per_px,
        )
        if warped is None or warp_scale_info is None:
            return {
                "ok": False,
                "error": "この行列ファイルにはカメラ行列・歪み係数・基準実寸のメタデータが含まれていないため、変換プレビューを生成できません。",
            }
        self._warped_image = warped
        warped_url = self.image_server.set_image("warped", warped, ext=".png")
        thumb = self._resize_preview_frame(warped, 1600)
        warped_thumb_url = self.image_server.set_image("warped_thumb", thumb, ext=".png")
        return {
            "ok": True,
            "warped_preview_url": warped_url,
            "warped_thumb_url": warped_thumb_url,
            "warped_scale": warp_scale_info,
        }

    def save_warped_image(self, target_path_str: str = "") -> dict[str, Any]:
        _ensure_heavy_imports()
        if self._warped_image is None:
            return {"ok": False, "error": "保存可能な変換後プレビュー画像がありません。"}
        target_raw = target_path_str.strip()
        if not target_raw:
            default_dir = str(self._output_path.parent) if self._output_path is not None else ""
            picked = self.pick_file("save_warped", initial_dir=default_dir, default_name="homography_warped.png")
            if not picked.get("ok"):
                return picked
            if picked.get("cancelled"):
                return {"ok": True, "cancelled": True, "path": ""}
            target_raw = str(picked.get("path", ""))
        if not target_raw:
            return {"ok": True, "cancelled": True, "path": ""}
        try:
            saved = save_image_color(Path(target_raw), self._warped_image)
            return {"ok": True, "cancelled": False, "path": str(saved)}
        except OSError as exc:
            return {"ok": False, "error": str(exc)}

    def save_undistorted_image(
        self,
        image_path_str: str,
        resolution_mode: str = "calibration",
        target_path_str: str = "",
        frame_index: int = 0,
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        if self._calibration_data is None:
            return {"ok": False, "error": "先にキャリブレーションを実行するか、既存データを読み込んでください。"}
        img_raw = str(image_path_str or "").strip()
        if not img_raw:
            return {"ok": False, "error": "基準画像または動画を選択してください。"}
        img_path = Path(img_raw)
        if not img_path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {img_path}"}
        is_video = img_path.suffix.lower() in VIDEO_EXTENSIONS
        if img_path.suffix.lower() not in IMAGE_EXTENSIONS and not is_video:
            return {"ok": False, "error": f"対応していないファイル形式です: {img_path.suffix}"}

        target_raw = str(target_path_str or "").strip()
        if not target_raw:
            cal_src = str(
                self._calibration_data.get("source")
                or self._calibration_data.get("source_path")
                or ""
            ).strip()
            default_dir = str(img_path.parent)
            if cal_src:
                cal_path = Path(cal_src)
                if cal_path.is_file():
                    default_dir = str(cal_path.parent)
                elif cal_path.is_dir():
                    default_dir = str(cal_path)
            default_name = (
                f"{img_path.stem}_frame{max(0, int(frame_index))}_undistorted.png"
                if is_video
                else f"{img_path.stem}_undistorted.png"
            )
            picked = self.pick_file(
                "save_undistorted", initial_dir=default_dir, default_name=default_name
            )
            if not picked.get("ok"):
                return picked
            if picked.get("cancelled"):
                return {"ok": True, "cancelled": True, "path": ""}
            target_raw = str(picked.get("path", ""))
        if not target_raw:
            return {"ok": True, "cancelled": True, "path": ""}

        try:
            image, media_meta = self._load_reference_media(img_path, frame_index=frame_index)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        height, width = image.shape[:2]
        cal_w = int(self._calibration_data["width"])
        cal_h = int(self._calibration_data["height"])
        cal_camera_matrix = np.asarray(self._calibration_data["camera_matrix"], dtype=np.float64)
        distortion = np.asarray(self._calibration_data["distortion"], dtype=np.float64)

        if (width, height) != (cal_w, cal_h):
            mode = str(resolution_mode or "calibration").strip()
            if mode == "reference":
                image, camera_matrix, _ = align_to_reference_resolution(
                    image, cal_camera_matrix, (width, height), (cal_w, cal_h)
                )
            elif mode == "center_crop":
                image, camera_matrix, _ = align_to_center_crop(
                    image, cal_camera_matrix, (width, height), (cal_w, cal_h)
                )
            else:
                image, camera_matrix, _ = align_to_calibration_resolution(
                    image, cal_camera_matrix, (width, height), (cal_w, cal_h)
                )
        else:
            camera_matrix = cal_camera_matrix.copy()

        proc_h, proc_w = image.shape[:2]
        new_camera_matrix, _ = cv2.getOptimalNewCameraMatrix(
            camera_matrix,
            distortion,
            (proc_w, proc_h),
            alpha=1.0,
            newImgSize=(proc_w, proc_h),
        )
        undistorted = cv2.undistort(image, camera_matrix, distortion, None, new_camera_matrix)
        try:
            saved = save_image_color(Path(target_raw), undistorted)
            return {"ok": True, "cancelled": False, "path": str(saved)}
        except OSError as exc:
            return {"ok": False, "error": str(exc)}

    # ------------------------------------------------------------------
    # Dedicated Verification Page (isolated from active Phase 1-4 state)
    # ------------------------------------------------------------------

    def verify_load_homography(self, path_str: str) -> dict[str, Any]:
        _ensure_heavy_imports()
        path = Path(path_str.strip())
        if not path_str.strip():
            return {"ok": False, "error": "統合ファイル（.npz / .npy）を選択してください。"}
        if not path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {path}"}
        if path.suffix.lower() not in HOMOGRAPHY_FILE_EXTENSIONS:
            return {"ok": False, "error": ".npy または .npz ファイルを選択してください。"}
        try:
            matrix, has_meta, metadata = load_homography_with_metadata(path)
            bundle_path = homography_bundle_path(path)
            if not metadata and bundle_path != path and bundle_path.is_file():
                try:
                    _, _, sibling_meta = load_homography_with_metadata(bundle_path)
                    if sibling_meta:
                        metadata = sibling_meta
                except Exception:
                    pass
            diagnostics = evaluate_homography_from_metadata(matrix, metadata)
            cal_diag: dict[str, Any] | None = None
            try:
                raw_cm = metadata.get("calibration_camera_matrix") or metadata.get("camera_matrix")
                raw_dist = (
                    metadata.get("distortion_coefficients_k1_k2_p1_p2_k3")
                    or metadata.get("distortion_coefficients")
                )
                raw_size = metadata.get("calibration_image_size") or metadata.get("image_size")
                raw_rmse = metadata.get("calibration_rmse")
                if raw_rmse is None:
                    raw_rmse = metadata.get("rmse")
                if raw_cm is not None and raw_dist is not None and isinstance(raw_size, (list, tuple)) and len(raw_size) >= 2:
                    cm_arr = np.asarray(raw_cm, dtype=np.float64)
                    dist_arr = np.asarray(raw_dist, dtype=np.float64).ravel()
                    w_val, h_val = int(raw_size[0]), int(raw_size[1])
                    rmse_val = float(raw_rmse) if isinstance(raw_rmse, (int, float, np.number)) else None
                    if cm_arr.shape == (3, 3) and w_val > 0 and h_val > 0:
                        cal_diag = evaluate_calibration_diagnostics(cm_arr, dist_arr, w_val, h_val, rmse_val)
                        cal_diag.update(
                            {
                                "width": w_val,
                                "height": h_val,
                                "fx": float(cm_arr[0, 0]),
                                "fy": float(cm_arr[1, 1]),
                                "cx": float(cm_arr[0, 2]),
                                "cy": float(cm_arr[1, 2]),
                            }
                        )
            except Exception:
                cal_diag = None

            self._verify_path = path
            self._verify_matrix = matrix
            self._verify_metadata = dict(metadata)
            self._verify_warped_image = None
            return {
                "ok": True,
                "output_path": str(path),
                "has_embedded_metadata": bool(has_meta or bool(metadata)),
                "matrix": matrix.tolist(),
                "matrix_text": format_matrix(matrix),
                "diagnostics": diagnostics,
                "calibration_diagnostics": cal_diag,
            }
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def verify_apply_image(self, image_path_str: str, frame_index: int = 0) -> dict[str, Any]:
        _ensure_heavy_imports()
        if self._verify_matrix is None:
            return {"ok": False, "error": "先に統合ファイル（.npz / .npy）を読み込んでください。"}
        img_raw = str(image_path_str or "").strip()
        if not img_raw:
            return {"ok": False, "error": "確認用の画像または動画を選択してください。"}
        img_path = Path(img_raw)
        if not img_path.is_file():
            return {"ok": False, "error": f"ファイルが見つかりません: {img_path}"}
        if (
            img_path.suffix.lower() not in IMAGE_EXTENSIONS
            and img_path.suffix.lower() not in VIDEO_EXTENSIONS
        ):
            return {"ok": False, "error": f"対応していないファイル形式です: {img_path.suffix}"}
        try:
            image, media_meta = self._load_reference_media(img_path, frame_index=frame_index)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        diagnostics = evaluate_homography_from_metadata(self._verify_matrix, self._verify_metadata)
        target_mm_per_px = diagnostics["resolution"]["center_mm_per_px"]
        warped, warp_scale_info = warp_image_with_loaded_homography(
            image,
            self._verify_matrix,
            self._verify_metadata,
            target_mm_per_px=target_mm_per_px,
        )
        if warped is None or warp_scale_info is None:
            return {
                "ok": False,
                "error": "この行列ファイルにはカメラ行列・歪み係数・基準実寸のメタデータが含まれていないため、変換画像を生成できません。",
            }
        self._verify_warped_image = warped
        warped_url = self.image_server.set_image("verify_warped", warped, ext=".png")
        return {
            "ok": True,
            "warped_preview_url": warped_url,
            "warped_scale": warp_scale_info,
            "is_video": bool(media_meta.get("is_video", False)),
            "frame_index": int(media_meta.get("frame_index", 0)),
            "frame_count": int(media_meta.get("frame_count", 1)),
            "fps": float(media_meta.get("fps", 0.0)),
            "duration_sec": float(media_meta.get("duration_sec", 0.0)),
        }

    def verify_save_warped_image(self, target_path_str: str = "") -> dict[str, Any]:
        _ensure_heavy_imports()
        if self._verify_warped_image is None:
            return {"ok": False, "error": "保存可能な変換後画像がありません。"}
        target_raw = target_path_str.strip()
        if not target_raw:
            default_dir = str(self._verify_path.parent) if self._verify_path is not None else ""
            picked = self.pick_file(
                "save_warped", initial_dir=default_dir, default_name="homography_warped.png"
            )
            if not picked.get("ok"):
                return picked
            if picked.get("cancelled"):
                return {"ok": True, "cancelled": True, "path": ""}
            target_raw = str(picked.get("path", ""))
        if not target_raw:
            return {"ok": True, "cancelled": True, "path": ""}
        try:
            saved = save_image_color(Path(target_raw), self._verify_warped_image)
            return {"ok": True, "cancelled": False, "path": str(saved)}
        except OSError as exc:
            return {"ok": False, "error": str(exc)}

    def _cal_board_info(self) -> tuple[dict[str, Any], tuple[Any, ...]]:
        meta = (
            self._calibration_data.get("metadata")
            if isinstance(self._calibration_data, dict)
            else None
        )
        board_meta = meta.get("board") if isinstance(meta, dict) and isinstance(meta.get("board"), dict) else {}
        board_key = (
            str(board_meta.get("dictionary") or "DICT_4X4_50"),
            int(board_meta.get("squares_x") or 7),
            int(board_meta.get("squares_y") or 5),
            float(board_meta.get("square_length") or 30.0),
            float(board_meta.get("marker_length") or 22.0),
        )
        return board_meta, board_key

    def _peek_cal_frame_corner_count(self, video_path: Path, frame_index: int) -> int | None:
        _, board_key = self._cal_board_info()
        cache_key = (str(video_path.resolve()), int(frame_index), board_key)
        with self._cal_corner_lock:
            cached = self._cal_corner_cache.get(cache_key)
            if cached is None:
                return None
            self._cal_corner_cache.move_to_end(cache_key)
            _, ids = cached
            return int(len(ids)) if ids is not None else 0

    def _cal_slot_name(self, video_path: Path, frame_index: int, with_overlay: bool, max_dim: int) -> str:
        try:
            resolved = str(video_path.resolve())
            mtime_ns = video_path.stat().st_mtime_ns
            sig = f"{resolved}::{mtime_ns}"
        except OSError:
            sig = str(video_path)
        h = hashlib.sha1(sig.encode("utf-8", errors="ignore")).hexdigest()[:8]
        return f"cal_{h}_{int(frame_index)}_{'ov' if with_overlay else 'raw'}_{int(max_dim)}"

    def _saved_cal_corner_entry(self, frame_index: int) -> dict[str, Any] | None:
        meta = (
            self._calibration_data.get("metadata")
            if isinstance(self._calibration_data, dict)
            else None
        )
        raw_corners = meta.get("selected_frame_corners") if isinstance(meta, dict) else None
        if not isinstance(raw_corners, dict):
            return None
        entry = raw_corners.get(str(int(frame_index)))
        if not isinstance(entry, dict):
            return None
        pts = entry.get("corners")
        ids = entry.get("ids")
        if not isinstance(pts, list) or not isinstance(ids, list):
            return None
        return {"corners": pts, "ids": ids}

    def _get_cal_frame_corners(
        self, video_path: Path, frame_index: int, frame_bgr: np.ndarray
    ) -> tuple[np.ndarray | None, np.ndarray | None]:
        saved = self._saved_cal_corner_entry(frame_index)
        if saved is not None:
            pts = saved["corners"]
            ids = saved["ids"]
            if len(pts) == 0 or len(ids) == 0:
                return None, None
            return (
                np.asarray(pts, dtype=np.float32).reshape(-1, 1, 2),
                np.asarray(ids, dtype=np.int32).reshape(-1, 1),
            )
        board_meta, board_key = self._cal_board_info()
        cache_key = (str(video_path.resolve()), int(frame_index), board_key)
        with self._cal_corner_lock:
            cached = self._cal_corner_cache.get(cache_key)
            if cached is not None:
                self._cal_corner_cache.move_to_end(cache_key)
                return cached
        tls_cache: dict[tuple[Any, ...], tuple[Any, Any | None]] | None = getattr(
            self._cal_detector_tls, "detectors", None
        )
        if tls_cache is None:
            tls_cache = {}
            self._cal_detector_tls.detectors = tls_cache
        detectors = tls_cache.get(board_key)
        if detectors is None:
            dictionary, board = build_charuco_board(*board_key)
            detectors = create_charuco_detectors(dictionary, board)
            tls_cache[board_key] = detectors
        corners, ids = detect_charuco_corners_for_frame(
            frame_bgr, board_meta, detectors=detectors
        )
        with self._cal_corner_lock:
            self._cal_corner_cache[cache_key] = (corners, ids)
            self._cal_corner_cache.move_to_end(cache_key)
            while len(self._cal_corner_cache) > 256:
                self._cal_corner_cache.popitem(last=False)
        return corners, ids

    def _corner_arrays_to_entry(
        self, corners: np.ndarray | None, ids: np.ndarray | None
    ) -> dict[str, Any]:
        if corners is None or ids is None or len(ids) == 0:
            return {"corners": [], "ids": []}
        return {
            "corners": [
                [round(float(pt[0]), 1), round(float(pt[1]), 1)]
                for pt in np.asarray(corners, dtype=np.float32).reshape(-1, 2)
            ],
            "ids": [int(v) for v in np.asarray(ids).reshape(-1)],
        }

    def stop_calibration_frames_stream(self) -> dict[str, Any]:
        with self._cal_stream_lock:
            self._cal_stream_gen += 1
            proc = self._cal_stream_proc
            self._cal_stream_proc = None
        if proc is not None and proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass
        self._cal_frame_session.close()
        return {"ok": True}

    def _cal_stream_is_current(self, gen: int) -> bool:
        with self._cal_stream_lock:
            return self._cal_stream_gen == gen

    def start_calibration_frames_stream(
        self,
        video_path_str: str,
        frame_indices: list[int],
        max_dim: int = 480,
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw_path = str(video_path_str or "").strip()
        video_path = Path(raw_path)
        if not raw_path or not video_path.is_file():
            return {
                "ok": False,
                "video_missing": True,
                "error": f"動画ファイルが見つかりません: {raw_path}",
            }
        # Stop any previous stream before launching a new one
        self.stop_calibration_frames_stream()
        with self._cal_stream_lock:
            self._cal_stream_gen += 1
            gen = self._cal_stream_gen

        indices = sorted({int(i) for i in (frame_indices or []) if int(i) >= 0})
        target_max = max(0, int(max_dim))
        cached_items: list[dict[str, Any]] = []
        missing: list[int] = []
        for idx in indices:
            slot = self._cal_slot_name(video_path, idx, False, target_max)
            cached_url = self.image_server.get_image_url_if_cached(slot)
            if cached_url is not None:
                cached_items.append({"frame_index": idx, "url": cached_url})
            else:
                missing.append(idx)

        meta = (
            self._calibration_data.get("metadata")
            if isinstance(self._calibration_data, dict)
            else None
        )
        saved_corners = meta.get("selected_frame_corners") if isinstance(meta, dict) else None
        has_saved_corners = isinstance(saved_corners, dict) and len(saved_corners) > 0

        if not missing and (has_saved_corners or not indices):
            return {
                "ok": True,
                "stream_id": gen,
                "cached": cached_items,
                "pending_count": 0,
                "done": True,
            }

        def _extract_with_ffmpeg(
            ffmpeg_path: str,
            todo: list[int],
            out_w: int,
            out_h: int,
            codec_name: str,
            use_cuvid: bool,
        ) -> tuple[int, bool]:
            expr = "+".join(f"eq(n,{idx})" for idx in todo)
            vf = f"select='{expr}'"
            if not use_cuvid:
                vf += f",scale={out_w}:{out_h}:flags=fast_bilinear"

            script_path: Path | None = None
            emitted = 0
            aborted = False
            batch: list[dict[str, Any]] = []
            last_flush = time.monotonic()

            try:
                with tempfile.NamedTemporaryFile(
                    mode="w", suffix=".txt", delete=False, encoding="utf-8"
                ) as tf:
                    tf.write(vf)
                    script_path = Path(tf.name)

                cmd = [ffmpeg_path, "-nostdin", "-loglevel", "error"]
                if use_cuvid:
                    cmd.extend(["-c:v", _CUVID_DECODERS[codec_name], "-resize", f"{out_w}x{out_h}"])
                else:
                    cpu_threads = min(4, max(2, (os.cpu_count() or 4) // 4))
                    cmd.extend(["-threads", str(cpu_threads)])
                cmd.extend(
                    [
                        "-i",
                        str(video_path),
                        "-an",
                        "-sn",
                        "-dn",
                        "-filter_script:v",
                        str(script_path),
                        "-fps_mode",
                        "vfr",
                        "-frames:v",
                        str(len(todo)),
                        "-c:v",
                        "mjpeg",
                        "-q:v",
                        "6",
                        "-f",
                        "image2pipe",
                        "pipe:1",
                    ]
                )

                buf = bytearray()
                with subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    creationflags=_BG_CREATION_FLAGS,
                ) as proc:
                    with self._cal_stream_lock:
                        if self._cal_stream_gen != gen:
                            proc.kill()
                            return 0, True
                        self._cal_stream_proc = proc
                    try:
                        assert proc.stdout is not None
                        fd = proc.stdout.fileno()
                        while True:
                            if not self._cal_stream_is_current(gen):
                                aborted = True
                                break
                            chunk = os.read(fd, 65536)
                            if not chunk:
                                break
                            buf.extend(chunk)
                            while emitted < len(todo):
                                s_idx = buf.find(b"\xff\xd8")
                                if s_idx == -1:
                                    if len(buf) > 1:
                                        del buf[:-1]
                                    break
                                if s_idx > 0:
                                    del buf[:s_idx]
                                e_idx = buf.find(b"\xff\xd9", 2)
                                if e_idx == -1:
                                    break
                                jpg = bytes(buf[: e_idx + 2])
                                del buf[: e_idx + 2]
                                frame_idx = todo[emitted]
                                slot = self._cal_slot_name(video_path, frame_idx, False, target_max)
                                url = self.image_server.set_encoded_bytes(
                                    slot, jpg, mime="image/jpeg"
                                )
                                batch.append({"frame_index": frame_idx, "url": url})
                                emitted += 1
                            now = time.monotonic()
                            if batch and (len(batch) >= 4 or now - last_flush >= 0.08):
                                if self._cal_stream_is_current(gen):
                                    self._emit_event(
                                        "pywebview:cal-frames",
                                        {"stream_id": gen, "items": batch, "done": False},
                                    )
                                batch = []
                                last_flush = now
                            if emitted >= len(todo):
                                break
                    finally:
                        with self._cal_stream_lock:
                            if self._cal_stream_proc is proc:
                                self._cal_stream_proc = None
                        if aborted and proc.poll() is None:
                            proc.kill()
                        proc.wait()
                if batch and self._cal_stream_is_current(gen):
                    self._emit_event(
                        "pywebview:cal-frames",
                        {"stream_id": gen, "items": batch, "done": False},
                    )
            finally:
                if script_path is not None:
                    try:
                        script_path.unlink(missing_ok=True)
                    except OSError:
                        pass
            return emitted, aborted

        def _worker() -> None:
            try:
                if missing and self._cal_stream_is_current(gen):
                    ffmpeg_path, _ = ensure_ffmpeg_paths()
                    info = probe_video_metadata(str(video_path))
                    vid_w = max(1, int(info.get("width") or 1))
                    vid_h = max(1, int(info.get("height") or 1))
                    codec_name = str(info.get("codec_name") or "").strip().lower()
                    longest = max(vid_w, vid_h)
                    if target_max > 0 and longest > target_max:
                        scale = target_max / float(longest)
                        out_w = max(2, int(round(vid_w * scale)) & ~1)
                        out_h = max(2, int(round(vid_h * scale)) & ~1)
                    else:
                        out_w = max(2, vid_w & ~1)
                        out_h = max(2, vid_h & ~1)

                    try_cuvid = (
                        codec_name in ("hevc", "h265", "av1")
                        or (codec_name == "h264" and vid_w * vid_h >= 1_500_000)
                    ) and codec_name in _CUVID_DECODERS

                    emitted = 0
                    aborted = False
                    if try_cuvid:
                        emitted, aborted = _extract_with_ffmpeg(
                            ffmpeg_path, missing, out_w, out_h, codec_name, True
                        )
                    if not aborted and emitted < len(missing) and self._cal_stream_is_current(gen):
                        rem = missing[emitted:]
                        _extract_with_ffmpeg(
                            ffmpeg_path, rem, out_w, out_h, codec_name, False
                        )

                # Legacy .npz fallback: single-threaded low-impact corner detection
                if not has_saved_corners and self._cal_stream_is_current(gen):
                    corner_batch: dict[str, dict[str, Any]] = {}
                    try:
                        for idx in indices:
                            if not self._cal_stream_is_current(gen):
                                break
                            try:
                                frame, _ = self._cal_frame_session.read_frame(
                                    video_path, idx, max_grab_gap=150
                                )
                                corners, ids = self._get_cal_frame_corners(video_path, idx, frame)
                                corner_batch[str(idx)] = self._corner_arrays_to_entry(corners, ids)
                            except Exception:
                                continue
                            if len(corner_batch) >= 4:
                                if self._cal_stream_is_current(gen):
                                    self._emit_event(
                                        "pywebview:cal-frames",
                                        {"stream_id": gen, "items": [], "corners": corner_batch, "done": False},
                                    )
                                corner_batch = {}
                            time.sleep(0.005)
                        if corner_batch and self._cal_stream_is_current(gen):
                            self._emit_event(
                                "pywebview:cal-frames",
                                {"stream_id": gen, "items": [], "corners": corner_batch, "done": False},
                            )
                    finally:
                        self._cal_frame_session.close()
            finally:
                if self._cal_stream_is_current(gen):
                    self._emit_event(
                        "pywebview:cal-frames",
                        {"stream_id": gen, "items": [], "done": True},
                    )

        thread = threading.Thread(target=_worker, daemon=True, name="CalFramesStream")
        with self._cal_stream_lock:
            self._cal_stream_thread = thread
        thread.start()
        return {
            "ok": True,
            "stream_id": gen,
            "cached": cached_items,
            "pending_count": len(missing),
            "done": False,
        }

    def get_calibration_frame_preview(
        self,
        video_path_str: str,
        frame_index: int,
        with_overlay: bool = False,
        max_dim: int = 480,
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw_path = str(video_path_str or "").strip()
        video_path = Path(raw_path)
        if not raw_path or not video_path.is_file():
            return {
                "ok": False,
                "video_missing": True,
                "error": f"動画ファイルが見つかりません: {raw_path}",
            }
        idx = int(frame_index)
        target_max = max(0, int(max_dim))
        use_single_slot = target_max > 480
        # Always store/return raw JPEG; frontend renders ChArUco corners via <svg>.
        # Use a single reusable slot for high-res Lightbox previews to avoid RAM accumulation.
        slot = (
            "cal_frame_lightbox"
            if use_single_slot
            else self._cal_slot_name(video_path, idx, False, target_max)
        )
        saved_corner = self._saved_cal_corner_entry(idx)
        if not use_single_slot:
            cached_url = self.image_server.get_image_url_if_cached(slot)
            if cached_url is not None and (saved_corner is not None or not with_overlay):
                return {
                    "ok": True,
                    "frame_index": idx,
                    "url": cached_url,
                    "corner_count": len(saved_corner["ids"]) if saved_corner else 0,
                    "corner_data": saved_corner,
                }
        try:
            frame, _ = self._cal_frame_session.read_frame(video_path, idx)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        orig_h, orig_w = frame.shape[:2]
        display = self._resize_preview_frame(frame, target_max) if target_max > 0 else frame.copy()
        url = self.image_server.set_image(slot, display, ext=".jpg")
        corner_data = saved_corner
        if corner_data is None:
            try:
                corners, ids = self._get_cal_frame_corners(video_path, idx, frame)
                corner_data = self._corner_arrays_to_entry(corners, ids)
            except Exception:
                corner_data = None
        return {
            "ok": True,
            "frame_index": idx,
            "url": url,
            "width": int(orig_w),
            "height": int(orig_h),
            "corner_count": len(corner_data["ids"]) if corner_data else 0,
            "corner_data": corner_data,
        }

    def _resolve_cal_frames_export_plan(
        self, video_path: Path, parent_dir: Path
    ) -> dict[str, Any]:
        clean_stem = video_path.stem.strip().rstrip(". ") or "calibration"
        base_name = f"{clean_stem}_frames"
        default_dir = parent_dir / base_name
        has_conflict = default_dir.exists()
        n = 2
        while (parent_dir / f"{base_name}_{n}").exists():
            n += 1
        next_name = f"{base_name}_{n}"
        return {
            "output_dir": str(parent_dir),
            "has_conflict": has_conflict,
            "existing_files": [base_name] if has_conflict else [],
            "default_files": [base_name],
            "next_suffix": f"_{n}",
            "next_files": [next_name],
        }

    def check_calibration_frames_export_conflict(
        self,
        video_path_str: str,
        output_dir_str: str,
    ) -> dict[str, Any]:
        raw_video = str(video_path_str or "").strip()
        raw_out = str(output_dir_str or "").strip()
        if not raw_video or not raw_out:
            return {"ok": False, "error": "動画または出力先フォルダが指定されていません。", "has_conflict": False, "existing_files": [], "next_suffix": "_2", "next_files": []}
        plan = self._resolve_cal_frames_export_plan(Path(raw_video), Path(raw_out))
        return {"ok": True, **plan}

    def get_calibration_export_status(self) -> dict[str, Any]:
        with self._cal_export_lock:
            return {
                "ok": True,
                "active": bool(self._cal_export_active),
                "saved": int(self._cal_export_saved),
                "total": int(self._cal_export_total),
            }

    def export_calibration_frames(
        self,
        video_path_str: str,
        frame_indices: list[int],
        fmt: str = "jpg",
        with_overlay: bool = True,
        output_dir_str: str = "",
        conflict_mode: str = "rename",
    ) -> dict[str, Any]:
        _ensure_heavy_imports()
        raw_path = str(video_path_str or "").strip()
        video_path = Path(raw_path)
        if not raw_path or not video_path.is_file():
            return {
                "ok": False,
                "video_missing": True,
                "error": f"動画ファイルが見つかりません: {raw_path}",
            }
        indices = sorted({int(i) for i in (frame_indices or []) if int(i) >= 0})
        if not indices:
            return {"ok": False, "error": "保存対象のフレームがありません。"}

        out_raw = str(output_dir_str or "").strip()
        if not out_raw:
            cal_src = ""
            if isinstance(self._calibration_data, dict):
                cal_src = str(
                    self._calibration_data.get("source")
                    or self._calibration_data.get("source_path")
                    or ""
                ).strip()
            default_dir = str(Path(cal_src).parent) if cal_src and Path(cal_src).exists() else str(video_path.parent)
            picked = self.pick_file("folder", initial_dir=default_dir)
            if not picked.get("ok"):
                return picked
            if picked.get("cancelled"):
                return {"ok": True, "cancelled": True, "saved_count": 0, "output_dir": ""}
            out_raw = str(picked.get("path", "")).strip()
        if not out_raw:
            return {"ok": True, "cancelled": True, "saved_count": 0, "output_dir": ""}

        parent_dir = Path(out_raw)
        plan = self._resolve_cal_frames_export_plan(video_path, parent_dir)
        mode = str(conflict_mode or "rename").strip().lower()
        if mode == "overwrite":
            output_dir = parent_dir / plan["default_files"][0]
        else:
            folder_name = plan["next_files"][0] if plan["has_conflict"] else plan["default_files"][0]
            output_dir = parent_dir / folder_name
        try:
            output_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            return {"ok": False, "error": f"出力フォルダを作成できませんでした: {exc}"}

        with self._cal_export_lock:
            if self._cal_export_active:
                return {
                    "ok": False,
                    "error": "現在一括保存を実行中です。完了までお待ちください。",
                }
            self._cal_export_active = True
            self._cal_export_saved = 0
            self._cal_export_total = len(indices)
            self._cal_export_cancel.clear()

        fmt_norm = str(fmt or "jpg").strip().lower()
        ext = ".png" if fmt_norm == "png" else ".jpg"
        encode_params = (
            [cv2.IMWRITE_PNG_COMPRESSION, 1]
            if ext == ".png"
            else [cv2.IMWRITE_JPEG_QUALITY, 95]
        )
        suffix = "_corners" if with_overlay else ""
        total = len(indices)

        def _read_exact_into(stream: Any, view: memoryview, size: int) -> bool:
            pos = 0
            while pos < size:
                if self._cal_export_cancel.is_set():
                    return False
                chunk = stream.read(size - pos)
                if not chunk:
                    return False
                n = len(chunk)
                view[pos : pos + n] = chunk
                pos += n
            return True

        def _export_worker() -> None:
            saved_count = 0
            last_emit = time.monotonic()
            script_path: Path | None = None
            try:
                ffmpeg_path, _ = ensure_ffmpeg_paths()
                info = probe_video_metadata(str(video_path))
                vid_w = max(1, int(info.get("width") or 1))
                vid_h = max(1, int(info.get("height") or 1))
                frame_bytes = vid_w * vid_h * 3
                frame_buf = bytearray(frame_bytes)
                frame_view = memoryview(frame_buf)
                frame_arr = np.frombuffer(frame_buf, dtype=np.uint8).reshape(
                    (vid_h, vid_w, 3)
                )

                # Keep 100% frame-accurate sequential decode without touching GPU (CUVID)
                # so Windows DWM and WebView2 rendering stay responsive during export.
                cpu_threads = 2 if (os.cpu_count() or 4) >= 8 else 1
                expr = "+".join(f"eq(n,{idx})" for idx in indices)
                vf = f"select='{expr}'"
                with tempfile.NamedTemporaryFile(
                    mode="w", suffix=".txt", delete=False, encoding="utf-8"
                ) as tf:
                    tf.write(vf)
                    script_path = Path(tf.name)

                cmd = [
                    ffmpeg_path,
                    "-nostdin",
                    "-loglevel",
                    "error",
                    "-threads",
                    str(cpu_threads),
                    "-i",
                    str(video_path),
                    "-an",
                    "-sn",
                    "-dn",
                    "-filter_script:v",
                    str(script_path),
                    "-fps_mode",
                    "vfr",
                    "-frames:v",
                    str(total),
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "bgr24",
                    "pipe:1",
                ]
                emitted = 0
                with subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    creationflags=_BG_CREATION_FLAGS,
                ) as proc:
                    with self._cal_export_lock:
                        if self._cal_export_cancel.is_set():
                            proc.kill()
                            return
                        self._cal_export_proc = proc
                    try:
                        assert proc.stdout is not None
                        while emitted < total:
                            if self._cal_export_cancel.is_set():
                                break
                            if not _read_exact_into(proc.stdout, frame_view, frame_bytes):
                                break
                            idx = indices[emitted]
                            out_frame = frame_arr
                            if with_overlay:
                                corners, ids = self._get_cal_frame_corners(
                                    video_path, idx, frame_arr
                                )
                                out_frame = draw_charuco_corners_overlay(
                                    frame_arr, corners, ids
                                )
                            ok, buf = cv2.imencode(ext, out_frame, encode_params)
                            if ok:
                                filename = f"{video_path.stem}_frame_{idx:06d}{suffix}{ext}"
                                (output_dir / filename).write_bytes(buf.tobytes())
                                saved_count += 1
                                with self._cal_export_lock:
                                    self._cal_export_saved = saved_count
                            emitted += 1
                            now = time.monotonic()
                            if (
                                saved_count == total
                                or emitted % 2 == 0
                                or now - last_emit >= 0.12
                            ):
                                self._emit_event(
                                    "pywebview:cal-export",
                                    {
                                        "type": "progress",
                                        "saved": saved_count,
                                        "total": total,
                                        "output_dir": str(output_dir),
                                    },
                                )
                                last_emit = now
                            time.sleep(0.015)
                    finally:
                        with self._cal_export_lock:
                            if self._cal_export_proc is proc:
                                self._cal_export_proc = None
                        if self._cal_export_cancel.is_set() and proc.poll() is None:
                            proc.kill()
                        proc.wait()

                if not self._cal_export_cancel.is_set():
                    self._emit_event(
                        "pywebview:cal-export",
                        {
                            "type": "done",
                            "saved_count": saved_count,
                            "total": total,
                            "output_dir": str(output_dir),
                        },
                    )
            except Exception as exc:
                if not self._cal_export_cancel.is_set():
                    self._emit_event(
                        "pywebview:cal-export",
                        {"type": "error", "error": f"保存中にエラーが発生しました: {exc}"},
                    )
            finally:
                if script_path is not None:
                    try:
                        script_path.unlink(missing_ok=True)
                    except OSError:
                        pass
                with self._cal_export_lock:
                    self._cal_export_proc = None
                    self._cal_export_active = False
                    self._cal_export_saved = 0
                    self._cal_export_total = 0

        threading.Thread(target=_export_worker, daemon=True, name="CalFramesExport").start()
        return {
            "ok": True,
            "started": True,
            "cancelled": False,
            "total": total,
            "output_dir": str(output_dir),
        }

    def shutdown(self) -> None:
        self._update_cancel.set()
        self.cancel_calibration()
        self.stop_calibration_frames_stream()
        with self._cal_export_lock:
            self._cal_export_cancel.set()
            exp_proc = self._cal_export_proc
            self._cal_export_proc = None
        if exp_proc is not None and exp_proc.poll() is None:
            try:
                exp_proc.kill()
            except Exception:
                pass
        self._last_ref_frame = None
        self._video_session.close()
        self._cal_frame_session.close()
        self.video_media_server.stop()
        self._colab_launcher.shutdown()
        self.image_server.stop()
