"""JavaScript ↔ Python RPC bridge for the PyWebView Carry-Graphy UI."""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import numpy as np

_ARUCO_DICTIONARIES = (
    "DICT_4X4_50", "DICT_4X4_100", "DICT_5X5_50", "DICT_5X5_100",
    "DICT_6X6_50", "DICT_6X6_100", "DICT_7X7_50", "DICT_7X7_100",
)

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
        from ..core.calibration import build_worker_command as _build_worker_command
        from ..core.calibration import build_worker_config as _build_worker_config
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
        g["build_worker_command"] = _build_worker_command
        g["build_worker_config"] = _build_worker_config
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
from .colab_cli_launcher import SUPPORTED_RUNTIMES, ColabCliLauncher
from .colab_client import ColabCancelledError, ColabClient
from .image_server import ImageServer
from .video_media_server import VideoMediaServer, probe_video_metadata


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
        "source_path": source_path or str(data.get("source_path", "")),
        "diagnostics": diagnostics,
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

    def read_frame(self, video_path: Path, frame_index: int = 0) -> tuple[np.ndarray, dict[str, Any]]:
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
            elif self._next_pos < target <= self._next_pos + 8:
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

    def set_window(self, window: Any) -> None:
        self._window = window

    def start_background_warmup(self) -> None:
        threading.Thread(
            target=_ensure_heavy_imports,
            daemon=True,
            name="CarryGraphyHeavyImportWarmup",
        ).start()

    def wait_warmup(self) -> dict[str, Any]:
        _ensure_heavy_imports()
        return {"ok": True}

    def _emit_event(self, event_name: str, detail: dict[str, Any]) -> None:
        win = self._window
        if win is None:
            return
        payload = json.dumps(detail, ensure_ascii=False)
        js = f"window.dispatchEvent(new CustomEvent({json.dumps(event_name)}, {{ detail: {payload} }}));"
        try:
            win.evaluate_js(js)
        except Exception:
            pass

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
            return self._video_session.read_frame(media_path, frame_index=frame_index)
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
                        f"候補 {meta.get('candidate_count', '-')} "
                        f"(和集合カバレッジ {cov_pct:.1f}%)"
                    ),
                },
            )
            k3_fixed_label = "有効" if meta.get("k3_fixed") else "無効"
            k3_mode_label = "固定 (0)" if meta.get("k3_mode") == "fixed" else "自動"
            self._emit_event(
                "pywebview:calibration",
                {
                    "type": "log",
                    "line": f"k3 固定 (CALIB_FIX_K3): {k3_fixed_label} (設定: {k3_mode_label})",
                },
            )
            if meta.get("fallback_used"):
                self._emit_event(
                    "pywebview:calibration",
                    {
                        "type": "log",
                        "line": "単調性フォールバック: 使用 (CALIB_FIX_K2 | CALIB_FIX_K3 で再計算)",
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
                local_fallback_logged = False
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    if line.startswith("PROGRESS "):
                        try:
                            progress = json.loads(line[len("PROGRESS "):])
                        except json.JSONDecodeError:
                            self._emit_event("pywebview:calibration", {"type": "log", "line": line})
                        else:
                            if not local_fallback_logged and progress.get("stage") == "fallback":
                                local_fallback_logged = True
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
                        self._emit_event("pywebview:calibration", {"type": "log", "line": line})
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
        return {
            "ok": True,
            "warped_preview_url": warped_url,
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

        try:
            image, media_meta = self._load_reference_media(img_path, frame_index=frame_index)
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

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
                f"{img_path.stem}_frame{media_meta['frame_index']}_undistorted.png"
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

    def shutdown(self) -> None:
        self.cancel_calibration()
        self._video_session.close()
        self.video_media_server.stop()
        self._colab_launcher.shutdown()
        self.image_server.stop()
