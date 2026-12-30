"""Homography creation, persistence and resolution alignment."""

from __future__ import annotations

import json
import math
import os
import re
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from .calibration_io import evaluate_calibration_diagnostics

POINT_LABELS = ("左下", "右下", "右上", "左上")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff")
HOMOGRAPHY_FILE_EXTENSIONS = (".npy", ".npz")
HOMOGRAPHY_BUNDLE_FILENAME = "homography_bundle.npz"


def homography_output_paths(output_dir: Path, suffix: str = "") -> tuple[Path, Path]:
    """Return ``(bundle_npz_path, bundle_txt_path)`` for a homography output folder."""
    return (
        output_dir / f"homography_bundle{suffix}.npz",
        output_dir / f"homography_bundle{suffix}.txt",
    )


def resolve_homography_output_plan(output_dir: Path) -> dict[str, Any]:
    """Check default homography bundle files and propose the next free numbered suffix."""
    default_npz, default_txt = homography_output_paths(output_dir, "")
    names: set[str] = set()
    try:
        with os.scandir(output_dir) as it:
            for entry in it:
                names.add(entry.name)
    except OSError:
        pass
    existing = [p.name for p in (default_npz, default_txt) if p.name in names]
    idx = 2
    while True:
        suffix = f"_{idx}"
        cand_npz, cand_txt = homography_output_paths(output_dir, suffix)
        if cand_npz.name not in names and cand_txt.name not in names:
            break
        idx += 1
    return {
        "output_dir": str(output_dir),
        "has_conflict": bool(existing),
        "existing_files": existing,
        "default_files": [default_npz.name, default_txt.name],
        "next_suffix": f"_{idx}",
        "next_files": [cand_npz.name, cand_txt.name],
    }


def homography_bundle_path(output_path: Path) -> Path:
    """Return the sibling unified NPZ bundle path matching any numbered suffix."""
    stem = output_path.stem
    match = re.fullmatch(r"homography_matrix(_\d+)", stem)
    if match:
        return output_path.parent / f"homography_bundle{match.group(1)}.npz"
    if re.fullmatch(r"homography_bundle(_\d+)?", stem) and output_path.suffix.lower() == ".npz":
        return output_path
    return output_path.parent / HOMOGRAPHY_BUNDLE_FILENAME


def homography_summary_txt_path(output_path: Path) -> Path:
    """Return the sibling summary TXT path matching any numbered suffix."""
    stem = output_path.stem
    match = re.fullmatch(r"homography_bundle(_\d+)?", stem)
    if match:
        suffix = match.group(1) or ""
        primary = output_path.parent / f"homography_bundle{suffix}.txt"
        if primary.is_file():
            return primary
        legacy = output_path.parent / f"homography_matrix{suffix}.txt"
        if legacy.is_file():
            return legacy
        return primary
    match_legacy = re.fullmatch(r"homography_matrix(_\d+)?", stem)
    if match_legacy:
        suffix = match_legacy.group(1) or ""
        legacy = output_path.parent / f"homography_matrix{suffix}.txt"
        if legacy.is_file():
            return legacy
        bundled = output_path.parent / f"homography_bundle{suffix}.txt"
        if bundled.is_file():
            return bundled
    return output_path.with_suffix(".txt")


def read_image_color(path: Path) -> np.ndarray | None:
    """Read a BGR image from a path that may contain non-ASCII characters on Windows."""
    try:
        raw = np.fromfile(str(path), dtype=np.uint8)
    except OSError:
        return None
    if raw.size == 0:
        return None
    return cv2.imdecode(raw, cv2.IMREAD_COLOR)


def save_image_color(path: Path, image: np.ndarray, *, png_compression: int = 1) -> Path:
    """Write a BGR image to a path that may contain non-ASCII characters on Windows."""
    path.parent.mkdir(parents=True, exist_ok=True)
    suffix = path.suffix if path.suffix else ".png"
    params: list[int] = []
    if suffix.lower() == ".png":
        params = [cv2.IMWRITE_PNG_COMPRESSION, max(0, min(9, int(png_compression)))]
    ok, encoded = cv2.imencode(suffix, image, params)
    if not ok:
        raise OSError(f"画像のエンコードに失敗しました: {path}")
    encoded.tofile(str(path))
    return path

ALIGNMENT_LABELS = {
    "same_resolution": "キャリブレーション解像度と同一（調整なし）",
    "reference_resized_to_calibration_resolution": "基準画像をキャリブレーション解像度にリサイズ",
    "calibration_intrinsics_scaled_to_reference_resolution": "カメラ行列を基準画像の解像度にスケーリング",
    "calibration_intrinsics_center_crop": "センサー中央クロップ（アスペクト比維持）",
}


class HomographyPointError(ValueError):
    """Selected points are not a valid convex quadrilateral."""


class HomographyComputeError(ValueError):
    """OpenCV could not compute a finite homography."""


# --------------------------------------------------------------------------
# Loading
# --------------------------------------------------------------------------

def load_homography_with_metadata(path: Path) -> tuple[np.ndarray, bool, dict[str, Any]]:
    """Return ``(matrix, has_embedded_metadata, metadata)`` from a NPY/NPZ file."""
    has_embedded_metadata = False
    metadata: dict[str, Any] = {}
    if path.suffix.lower() == ".npy":
        loaded_array = np.load(path, allow_pickle=False)
        if loaded_array.dtype.names and "homography_matrix" in loaded_array.dtype.names:
            matrix = np.asarray(loaded_array["homography_matrix"], dtype=np.float64)
            if "metadata_json" in loaded_array.dtype.names:
                raw_metadata = loaded_array["metadata_json"]
                metadata_text = str(raw_metadata.item() if raw_metadata.shape == () else raw_metadata.flat[0])
                parsed = json.loads(metadata_text)
                if not isinstance(parsed, dict):
                    raise ValueError("NPY内の設定情報の形式が正しくありません。")
                metadata = parsed
                has_embedded_metadata = True
        else:
            matrix = np.asarray(loaded_array, dtype=np.float64)
    elif path.suffix.lower() == ".npz":
        with np.load(path, allow_pickle=False) as archive:
            matrix_key = next(
                (key for key in ("homography_matrix", "homography", "H", "matrix") if key in archive.files),
                None,
            )
            if matrix_key is None and len(archive.files) == 1:
                matrix_key = archive.files[0]
            if matrix_key is None:
                raise ValueError("NPZにホモグラフィ行列がありません。")
            matrix = np.asarray(archive[matrix_key], dtype=np.float64)
            if "metadata_json" in archive.files:
                raw_metadata = archive["metadata_json"]
                metadata_text = str(raw_metadata.item() if raw_metadata.shape == () else raw_metadata.flat[0])
                parsed = json.loads(metadata_text)
                if isinstance(parsed, dict):
                    metadata = parsed
                    has_embedded_metadata = True
            # Fill missing fields directly from NPZ arrays if available
            if "image_size" not in metadata and "image_size" in archive.files:
                arr = np.asarray(archive["image_size"]).ravel()
                if arr.size >= 2:
                    metadata["image_size"] = [int(arr[0]), int(arr[1])]
            if "camera_matrix" not in metadata and "camera_matrix" in archive.files:
                metadata["camera_matrix"] = np.asarray(archive["camera_matrix"], dtype=np.float64).tolist()
            if "undistort_camera_matrix" not in metadata and "undistort_camera_matrix" in archive.files:
                metadata["undistort_camera_matrix"] = np.asarray(
                    archive["undistort_camera_matrix"], dtype=np.float64
                ).tolist()
            if "image_points_undistorted_px" not in metadata and "image_points_undistorted_px" in archive.files:
                metadata["image_points_undistorted_px"] = np.asarray(
                    archive["image_points_undistorted_px"], dtype=np.float64
                ).tolist()
            if "plane_width_m" not in metadata and "plane_size_m" in archive.files:
                arr = np.asarray(archive["plane_size_m"], dtype=np.float64).ravel()
                if arr.size >= 2:
                    metadata["plane_width_m"] = float(arr[0])
                    metadata["plane_height_m"] = float(arr[1])
            if "distortion_coefficients_k1_k2_p1_p2_k3" not in metadata and "distortion_coefficients" in archive.files:
                metadata["distortion_coefficients_k1_k2_p1_p2_k3"] = np.asarray(
                    archive["distortion_coefficients"], dtype=np.float64
                ).ravel().tolist()
            if "rmse" not in metadata and "rmse" in archive.files:
                arr = np.asarray(archive["rmse"], dtype=np.float64).ravel()
                if arr.size == 1 and np.isfinite(arr[0]):
                    metadata["rmse"] = float(arr[0])
    else:
        raise ValueError(".npy または .npz のホモグラフィ行列を選択してください。")
    if matrix.shape != (3, 3) or not np.isfinite(matrix).all():
        raise ValueError("ホモグラフィ行列は有限値の3×3配列である必要があります。")
    return matrix, has_embedded_metadata, metadata


def load_homography_file(path: Path) -> tuple[np.ndarray, bool]:
    """Return ``(matrix, has_embedded_metadata)`` from a NPY/NPZ file."""
    matrix, has_meta, _ = load_homography_with_metadata(path)
    return matrix, has_meta


# --------------------------------------------------------------------------
# Input validation and resolution alignment
# --------------------------------------------------------------------------

def parse_plane_size(width_text: str, height_text: str) -> tuple[float, float]:
    try:
        width_m = float(width_text)
        height_m = float(height_text)
    except ValueError:
        raise ValueError("平面の幅と高さを数値で入力してください。") from None
    if not np.isfinite([width_m, height_m]).all() or width_m <= 0 or height_m <= 0:
        raise ValueError("平面の幅と高さは有限の正の値にしてください。")
    return width_m, height_m


def align_to_calibration_resolution(
    image: np.ndarray,
    camera_matrix: np.ndarray,
    reference_size: tuple[int, int],
    calibration_size: tuple[int, int],
) -> tuple[np.ndarray, np.ndarray, dict[str, object]]:
    """Resize the reference image to the calibration resolution."""
    cal_width, cal_height = calibration_size
    ref_width, ref_height = reference_size
    interpolation = cv2.INTER_AREA if cal_width < ref_width or cal_height < ref_height else cv2.INTER_CUBIC
    resized = cv2.resize(image, calibration_size, interpolation=interpolation)
    alignment = {
        "mode": "reference_resized_to_calibration_resolution",
        "source_image_size": [ref_width, ref_height],
        "processing_image_size": [cal_width, cal_height],
        "scale_xy": [cal_width / ref_width, cal_height / ref_height],
    }
    return resized, camera_matrix, alignment


def align_to_reference_resolution(
    image: np.ndarray,
    camera_matrix: np.ndarray,
    reference_size: tuple[int, int],
    calibration_size: tuple[int, int],
) -> tuple[np.ndarray, np.ndarray, dict[str, object]]:
    """Scale the camera intrinsics to the reference image resolution."""
    ref_width, ref_height = reference_size
    cal_width, cal_height = calibration_size
    scaled = camera_matrix.copy()
    scale_x, scale_y = ref_width / cal_width, ref_height / cal_height
    scaled[0, 0] *= scale_x
    scaled[0, 1] *= scale_x
    scaled[0, 2] = (scaled[0, 2] + 0.5) * scale_x - 0.5
    scaled[1, 1] *= scale_y
    scaled[1, 2] = (scaled[1, 2] + 0.5) * scale_y - 0.5
    alignment = {
        "mode": "calibration_intrinsics_scaled_to_reference_resolution",
        "calibration_image_size": [cal_width, cal_height],
        "processing_image_size": [ref_width, ref_height],
        "scale_xy": [scale_x, scale_y],
    }
    return image, scaled, alignment


def align_to_center_crop(
    image: np.ndarray,
    camera_matrix: np.ndarray,
    reference_size: tuple[int, int],
    calibration_size: tuple[int, int],
) -> tuple[np.ndarray, np.ndarray, dict[str, object]]:
    """Scale camera intrinsics uniformly by width and shift cy for center-cropped sensors."""
    ref_width, ref_height = reference_size
    cal_width, cal_height = calibration_size
    scale = ref_width / cal_width
    scaled = camera_matrix.copy()
    scaled[0, 0] *= scale
    scaled[0, 1] *= scale
    scaled[1, 1] *= scale
    scaled[0, 2] = (scaled[0, 2] + 0.5) * scale - 0.5
    scaled[1, 2] = (scaled[1, 2] + 0.5) * scale - 0.5 + (ref_height - cal_height * scale) * 0.5
    alignment = {
        "mode": "calibration_intrinsics_center_crop",
        "calibration_image_size": [cal_width, cal_height],
        "processing_image_size": [ref_width, ref_height],
        "scale_xy": [scale, scale],
    }
    return image, scaled, alignment


SAME_RESOLUTION_ALIGNMENT: dict[str, object] = {"mode": "same_resolution", "scale_xy": [1.0, 1.0]}


# --------------------------------------------------------------------------
# Computation and saving
# --------------------------------------------------------------------------

def compute_homography(
    points: list[tuple[float, float]], width_m: float, height_m: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return ``(matrix, source_points, destination_points)``."""
    if len(points) != 4:
        raise HomographyPointError("四隅を4点すべて選択してください。")
    source = np.asarray(points, dtype=np.float32)
    contour = source.reshape(-1, 1, 2)
    pts64 = np.asarray(points, dtype=np.float64)
    x = pts64[:, 0]
    y = pts64[:, 1]
    signed_area = 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))
    if not cv2.isContourConvex(contour) or abs(signed_area) < 20.0:
        raise HomographyPointError("左下 → 右下 → 右上 → 左上の順に、四隅を選択してください。")
    if signed_area > 0:
        raise HomographyPointError(
            "点の順序が逆（時計回り）です。左下 → 右下 → 右上 → 左上の順に反時計回りで選択してください。"
        )
    destination = np.asarray(
        [[0, 0], [width_m, 0], [width_m, height_m], [0, height_m]],
        dtype=np.float32,
    )
    matrix, _ = cv2.findHomography(source, destination, method=0)
    if matrix is None or not np.isfinite(matrix).all():
        raise HomographyComputeError("ホモグラフィ行列を計算できませんでした。")
    return matrix, source, destination


def build_metadata(
    *,
    image_size: tuple[int, int],
    image_path: Path,
    camera_matrix: np.ndarray,
    calibration_camera_matrix: np.ndarray,
    calibration_image_size: tuple[int, int],
    image_alignment: dict[str, object],
    distortion: np.ndarray,
    source: np.ndarray,
    destination: np.ndarray,
    width_m: float,
    height_m: float,
    undistort_camera_matrix: np.ndarray | None = None,
    calibration_rmse: float | None = None,
) -> dict[str, Any]:
    undistort_k = undistort_camera_matrix if undistort_camera_matrix is not None else camera_matrix
    payload: dict[str, Any] = {
        "format": "homography_with_metadata_v2",
        "coordinate_system": "vertical_plane, meters; origin=left_bottom",
        "image_size": [image_size[0], image_size[1]],
        "image_file": str(image_path),
        "camera_matrix": camera_matrix.tolist(),
        "undistort_camera_matrix": undistort_k.tolist(),
        "calibration_camera_matrix": calibration_camera_matrix.tolist(),
        "calibration_image_size": list(calibration_image_size),
        "image_alignment": image_alignment,
        "distortion_coefficients_k1_k2_p1_p2_k3": distortion.tolist(),
        "image_points_undistorted_px": source.tolist(),
        "plane_points_m": destination.tolist(),
        "plane_width_m": width_m,
        "plane_height_m": height_m,
        "point_order": list(POINT_LABELS),
    }
    if isinstance(calibration_rmse, (int, float, np.number)) and math.isfinite(float(calibration_rmse)):
        payload["rmse"] = float(calibration_rmse)
    return payload


def save_homography(output_path: Path, matrix: np.ndarray, metadata: dict[str, Any]) -> Path:
    """Write the unified NPZ bundle and integrated TXT summary atomically. Returns the TXT path."""
    bundle_path = homography_bundle_path(output_path) if output_path.suffix.lower() != ".npz" else output_path
    bundle_path.parent.mkdir(parents=True, exist_ok=True)
    metadata_text = json.dumps(metadata, ensure_ascii=False, separators=(",", ":"))
    matrix_f64 = np.asarray(matrix, dtype=np.float64)

    text_path = bundle_path.with_suffix(".txt")
    tmp_txt = text_path.with_name(f".{text_path.name}.{os.getpid()}.tmp.txt")
    try:
        tmp_txt.write_text(format_homography_summary(matrix_f64, metadata), encoding="utf-8")
        os.replace(tmp_txt, text_path)
    except Exception:
        tmp_txt.unlink(missing_ok=True)
        raise

    if abs(float(np.linalg.det(matrix_f64))) > 1e-12:
        matrix_inv = np.linalg.inv(matrix_f64)
    else:
        matrix_inv = np.full((3, 3), np.nan, dtype=np.float64)

    undistort_k = np.asarray(
        metadata.get("undistort_camera_matrix", metadata["camera_matrix"]),
        dtype=np.float64,
    )
    matrix_normalized = matrix_f64 @ undistort_k

    npz_payload: dict[str, Any] = {
        "homography_matrix": matrix_f64,
        "homography_matrix_inv": np.asarray(matrix_inv, dtype=np.float64),
        "homography_matrix_normalized": np.asarray(matrix_normalized, dtype=np.float64),
        "image_points_undistorted_px": np.asarray(metadata["image_points_undistorted_px"], dtype=np.float64),
        "plane_points_m": np.asarray(metadata["plane_points_m"], dtype=np.float64),
        "plane_size_m": np.asarray([metadata["plane_width_m"], metadata["plane_height_m"]], dtype=np.float64),
        "image_size": np.asarray(metadata["image_size"], dtype=np.int32),
        "camera_matrix": np.asarray(metadata["camera_matrix"], dtype=np.float64),
        "undistort_camera_matrix": undistort_k,
        "calibration_camera_matrix": np.asarray(metadata["calibration_camera_matrix"], dtype=np.float64),
        "distortion_coefficients": np.asarray(metadata["distortion_coefficients_k1_k2_p1_p2_k3"], dtype=np.float64).ravel(),
        "calibration_image_size": np.asarray(metadata["calibration_image_size"], dtype=np.int32),
        "metadata_json": np.asarray(metadata_text, dtype=str),
    }
    rmse_val = metadata.get("rmse")
    if isinstance(rmse_val, (int, float, np.number)) and math.isfinite(float(rmse_val)):
        npz_payload["rmse"] = np.asarray(float(rmse_val), dtype=np.float64)

    tmp_npz = bundle_path.with_name(f".{bundle_path.name}.{os.getpid()}.tmp.npz")
    try:
        np.savez(tmp_npz, **npz_payload)
        os.replace(tmp_npz, bundle_path)
    except Exception:
        tmp_npz.unlink(missing_ok=True)
        raise
    return text_path


def _local_mm_per_px(matrix: np.ndarray, u: float, v: float) -> float | None:
    """Return isotropic physical scale (mm/px) at image coordinate (u, v) via Jacobian."""
    h = np.asarray(matrix, dtype=np.float64)
    w = float(h[2, 0] * u + h[2, 1] * v + h[2, 2])
    if not math.isfinite(w) or abs(w) <= 1e-12:
        return None
    x_num = float(h[0, 0] * u + h[0, 1] * v + h[0, 2])
    y_num = float(h[1, 0] * u + h[1, 1] * v + h[1, 2])
    inv_w2 = 1.0 / (w * w)
    dX_du = (h[0, 0] * w - x_num * h[2, 0]) * inv_w2
    dX_dv = (h[0, 1] * w - x_num * h[2, 1]) * inv_w2
    dY_du = (h[1, 0] * w - y_num * h[2, 0]) * inv_w2
    dY_dv = (h[1, 1] * w - y_num * h[2, 1]) * inv_w2
    det_j = abs(dX_du * dY_dv - dX_dv * dY_du)
    if not math.isfinite(det_j) or det_j <= 0.0:
        return None
    return math.sqrt(det_j) * 1000.0


def _project_point_m(matrix: np.ndarray, u: float, v: float) -> tuple[float, float] | None:
    h = np.asarray(matrix, dtype=np.float64)
    w = float(h[2, 0] * u + h[2, 1] * v + h[2, 2])
    if not math.isfinite(w) or abs(w) <= 1e-12:
        return None
    x = float(h[0, 0] * u + h[0, 1] * v + h[0, 2]) / w
    y = float(h[1, 0] * u + h[1, 1] * v + h[1, 2]) / w
    if not (math.isfinite(x) and math.isfinite(y)):
        return None
    return x, y


def _is_convex_quad(pts: list[tuple[float, float]]) -> bool:
    if len(pts) != 4:
        return False
    signs: list[int] = []
    for i in range(4):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % 4]
        x2, y2 = pts[(i + 2) % 4]
        cross = (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1)
        if not math.isfinite(cross) or abs(cross) <= 1e-12:
            return False
        signs.append(1 if cross > 0 else -1)
    return len(set(signs)) == 1


def evaluate_homography_diagnostics(
    matrix: np.ndarray,
    *,
    image_size: tuple[int, int] | None = None,
    camera_matrix: np.ndarray | None = None,
    source_points: list[tuple[float, float]] | np.ndarray | None = None,
    plane_size_m: tuple[float, float] | None = None,
) -> dict[str, Any]:
    """Compute the 6 homography diagnostic metrics and evaluations."""
    h = np.asarray(matrix, dtype=np.float64)

    # Normalize sign using image center (or origin) so w > 0 for orientation check
    w_img = int(image_size[0]) if image_size and image_size[0] > 0 else None
    h_img = int(image_size[1]) if image_size and image_size[1] > 0 else None

    # 1 & 3. Physical resolution (mm/px) & Perspective scale ratio
    center_mm_per_px: float | None = None
    min_mm_per_px: float | None = None
    max_mm_per_px: float | None = None
    scale_ratio: float | None = None
    scale_status, scale_label = "neutral", "未計測"

    # 2. Transformed field-of-view size along image center lines
    fov_width_m: float | None = None
    fov_height_m: float | None = None

    # 6. Transformation sanity (vanishing line / det(H) < 0 / convex quad)
    same_sign_w: bool | None = None
    det_negative: bool | None = None
    convex_quad: bool | None = None
    sanity_issues: list[str] = []

    if w_img is not None and h_img is not None:
        max_u = float(max(0, w_img - 1))
        max_v = float(max(0, h_img - 1))
        corners_img = [(0.0, 0.0), (max_u, 0.0), (max_u, max_v), (0.0, max_v)]
        corner_ws = [float(h[2, 0] * u + h[2, 1] * v + h[2, 2]) for u, v in corners_img]
        all_pos = all(w > 1e-9 for w in corner_ws)
        all_neg = all(w < -1e-9 for w in corner_ws)
        same_sign_w = all_pos or all_neg

        h_signed = -h if all_neg else h
        det_val = float(np.linalg.det(h_signed))
        det_negative = bool(math.isfinite(det_val) and det_val < 0.0)

        projected_corners: list[tuple[float, float]] = []
        if same_sign_w:
            for u, v in corners_img:
                pt = _project_point_m(h_signed, u, v)
                if pt is not None:
                    projected_corners.append(pt)
        convex_quad = len(projected_corners) == 4 and _is_convex_quad(projected_corners)

        if not same_sign_w:
            sanity_issues.append("発散(消失線)")
        if not det_negative:
            sanity_issues.append("反転")
        if same_sign_w and not convex_quad:
            sanity_issues.append("ねじれ")

        # Sample center & 5x5 grid across the image
        cu, cv_mid = max_u / 2.0, max_v / 2.0
        center_mm_per_px = _local_mm_per_px(h_signed, cu, cv_mid)
        if same_sign_w:
            us = np.linspace(0.0, max_u, 5, dtype=np.float64)
            vs = np.linspace(0.0, max_v, 5, dtype=np.float64)
            grid_scales: list[float] = []
            for gv in vs:
                for gu in us:
                    s = _local_mm_per_px(h_signed, float(gu), float(gv))
                    if s is not None:
                        grid_scales.append(s)
            if grid_scales:
                min_mm_per_px = min(grid_scales)
                max_mm_per_px = max(grid_scales)
                if min_mm_per_px > 0.0:
                    scale_ratio = max_mm_per_px / min_mm_per_px
                    if scale_ratio <= 2.5:
                        scale_status, scale_label = "good", "良好"
                    elif scale_ratio <= 5.0:
                        scale_status, scale_label = "warn", "やや大"
                    else:
                        scale_status, scale_label = "danger", "歪み大"
        else:
            scale_status, scale_label = "danger", "発散"

        # Transformed FOV along center horizontal & vertical lines
        p_left = _project_point_m(h_signed, 0.0, cv_mid)
        p_right = _project_point_m(h_signed, max_u, cv_mid)
        p_top = _project_point_m(h_signed, cu, 0.0)
        p_bottom = _project_point_m(h_signed, cu, max_v)
        if p_left is not None and p_right is not None:
            fov_width_m = math.hypot(p_right[0] - p_left[0], p_right[1] - p_left[1])
        if p_top is not None and p_bottom is not None:
            fov_height_m = math.hypot(p_bottom[0] - p_top[0], p_bottom[1] - p_top[1])
    else:
        det_val = float(np.linalg.det(h))
        det_negative = bool(math.isfinite(det_val) and det_val < 0.0)
        if not det_negative:
            sanity_issues.append("反転")

    if w_img is not None and h_img is not None:
        sanity_ok = bool(same_sign_w and det_negative and convex_quad)
        sanity_status = "good" if sanity_ok else "danger"
        sanity_label = "正常" if sanity_ok else "異常"
    else:
        sanity_ok = bool(det_negative)
        sanity_status = "neutral" if det_negative else "danger"
        sanity_label = "一部未計測" if det_negative else "異常"

    # 4. Camera tilt / obliqueness from K^-1 H^-1
    tilt_deg: float | None = None
    pan_deg: float | None = None
    pitch_deg: float | None = None
    tilt_status, tilt_label = "neutral", "未計測"
    if camera_matrix is not None:
        try:
            k_mat = np.asarray(camera_matrix, dtype=np.float64)
            if k_mat.shape == (3, 3) and abs(float(np.linalg.det(h))) > 1e-12 and abs(float(np.linalg.det(k_mat))) > 1e-12:
                h_inv = np.linalg.inv(h)
                m_mat = np.linalg.inv(k_mat) @ h_inv
                r1 = m_mat[:, 0]
                r2 = m_mat[:, 1]
                n1 = float(np.linalg.norm(r1))
                n2 = float(np.linalg.norm(r2))
                if n1 > 1e-12 and n2 > 1e-12:
                    r1_u = r1 / n1
                    r2_u = r2 / n2
                    normal = np.cross(r1_u, r2_u)
                    n_norm = float(np.linalg.norm(normal))
                    if n_norm > 1e-12:
                        normal = normal / n_norm
                        if normal[2] < 0.0:
                            normal = -normal
                        nz = max(-1.0, min(1.0, float(normal[2])))
                        tilt_deg = math.degrees(math.acos(nz))
                        pan_deg = math.degrees(math.atan2(float(normal[0]), nz))
                        pitch_deg = math.degrees(math.atan2(float(normal[1]), nz))
                        if tilt_deg <= 15.0:
                            tilt_status, tilt_label = "good", "良好"
                        elif tilt_deg <= 30.0:
                            tilt_status, tilt_label = "warn", "やや斜め"
                        else:
                            tilt_status, tilt_label = "danger", "斜め大"
        except np.linalg.LinAlgError:
            pass

    # 5. Reference plane occupancy (%)
    occupancy_pct: float | None = None
    occ_status, occ_label = "neutral", "未計測"
    if source_points is not None and w_img is not None and h_img is not None:
        pts_arr = np.asarray(source_points, dtype=np.float64).reshape(-1, 2)
        if pts_arr.shape == (4, 2) and np.isfinite(pts_arr).all():
            xs = pts_arr[:, 0]
            ys = pts_arr[:, 1]
            area_px = 0.5 * abs(float(np.sum(xs * np.roll(ys, -1) - np.roll(xs, -1) * ys)))
            occupancy_pct = (area_px / float(w_img * h_img)) * 100.0
            if occupancy_pct >= 15.0:
                occ_status, occ_label = "good", "良好"
            elif occupancy_pct >= 5.0:
                occ_status, occ_label = "warn", "やや小"
            else:
                occ_status, occ_label = "danger", "小"

    return {
        "resolution": {
            "center_mm_per_px": center_mm_per_px,
            "min_mm_per_px": min_mm_per_px,
            "max_mm_per_px": max_mm_per_px,
        },
        "fov": {
            "width_m": fov_width_m,
            "height_m": fov_height_m,
            "plane_width_m": float(plane_size_m[0]) if plane_size_m else None,
            "plane_height_m": float(plane_size_m[1]) if plane_size_m else None,
        },
        "scale_ratio": {
            "ratio": scale_ratio,
            "status": scale_status,
            "label": scale_label,
        },
        "camera_tilt": {
            "tilt_deg": tilt_deg,
            "pan_deg": pan_deg,
            "pitch_deg": pitch_deg,
            "status": tilt_status,
            "label": tilt_label,
        },
        "occupancy": {
            "pct": occupancy_pct,
            "status": occ_status,
            "label": occ_label,
        },
        "sanity": {
            "ok": sanity_ok,
            "same_sign_w": same_sign_w,
            "det_negative": det_negative,
            "convex_quad": convex_quad,
            "issues": sanity_issues,
            "status": sanity_status,
            "label": sanity_label,
        },
    }


def evaluate_homography_from_metadata(matrix: np.ndarray, metadata: dict[str, Any]) -> dict[str, Any]:
    """Build homography diagnostics from a metadata dict (for both save & load flows)."""
    img_size_raw = metadata.get("image_size")
    image_size: tuple[int, int] | None = None
    if isinstance(img_size_raw, (list, tuple)) and len(img_size_raw) >= 2:
        image_size = (int(img_size_raw[0]), int(img_size_raw[1]))

    k_raw = metadata.get("undistort_camera_matrix") or metadata.get("camera_matrix")
    camera_matrix = np.asarray(k_raw, dtype=np.float64) if k_raw is not None else None

    src_raw = metadata.get("image_points_undistorted_px")
    plane_w = metadata.get("plane_width_m")
    plane_h = metadata.get("plane_height_m")
    plane_size = (
        (float(plane_w), float(plane_h))
        if isinstance(plane_w, (int, float)) and isinstance(plane_h, (int, float))
        else None
    )
    return evaluate_homography_diagnostics(
        matrix,
        image_size=image_size,
        camera_matrix=camera_matrix,
        source_points=src_raw,
        plane_size_m=plane_size,
    )


def format_homography_summary(matrix: np.ndarray, metadata: dict[str, Any]) -> str:
    matrix_rows = [
        "[ " + ",  ".join(str(float(value)) for value in row) + " ]"
        for row in matrix
    ]
    image_width, image_height = metadata["image_size"]
    alignment = metadata["image_alignment"]
    alignment_mode = alignment.get("mode")
    alignment_text = ALIGNMENT_LABELS.get(alignment_mode, str(alignment_mode))
    camera_matrix_rows = "\n".join(
        "[ " + ",  ".join(str(float(value)) for value in row) + " ]"
        for row in metadata["camera_matrix"]
    )
    calibration_matrix_rows = "\n".join(
        "[ " + ",  ".join(str(float(value)) for value in row) + " ]"
        for row in metadata["calibration_camera_matrix"]
    )
    distortion = metadata["distortion_coefficients_k1_k2_p1_p2_k3"]
    source_points = "\n".join(
        f"  {label}: ({point[0]:.6f}, {point[1]:.6f}) px"
        for label, point in zip(metadata["point_order"], metadata["image_points_undistorted_px"])
    )
    plane_points = "\n".join(
        f"  {label}: ({point[0]:.6f}, {point[1]:.6f}) m"
        for label, point in zip(metadata["point_order"], metadata["plane_points_m"])
    )
    cal_w, cal_h = int(metadata["calibration_image_size"][0]), int(metadata["calibration_image_size"][1])
    cal_cm = np.asarray(metadata["calibration_camera_matrix"], dtype=np.float64)
    cal_dist = np.asarray(distortion, dtype=np.float64).ravel()
    cal_rmse = metadata.get("rmse")
    cal_diag = evaluate_calibration_diagnostics(
        cal_cm,
        cal_dist,
        cal_w,
        cal_h,
        float(cal_rmse) if isinstance(cal_rmse, (int, float, np.number)) and math.isfinite(float(cal_rmse)) else None,
    )
    hom_diag = evaluate_homography_from_metadata(matrix, metadata)
    cal_rmse_info = cal_diag["rmse"]
    cal_rmse_line = (
        f"再投影誤差 (RMSE): {cal_rmse_info['width_ratio_pct']:.4f}% ({cal_rmse_info['px']:.4f} px) [{cal_rmse_info['label']}]"
        if cal_rmse_info["px"] is not None
        else "再投影誤差 (RMSE): 未記録"
    )
    hom_res = hom_diag["resolution"]["center_mm_per_px"]
    hom_fov_w, hom_fov_h = hom_diag["fov"]["width_m"], hom_diag["fov"]["height_m"]
    hom_sr = hom_diag["scale_ratio"]
    hom_tilt = hom_diag["camera_tilt"]
    hom_occ = hom_diag["occupancy"]
    hom_sanity = hom_diag["sanity"]
    hom_diag_lines = [
        f"変換後画像スケール (中央): {hom_res:.2f} mm/px" if hom_res is not None else "変換後画像スケール: 未計測",
        (
            f"変換後の視野サイズ: 横 {hom_fov_w:.2f} m × 縦 {hom_fov_h:.2f} m"
            if hom_fov_w is not None and hom_fov_h is not None
            else "変換後の視野サイズ: 未計測"
        ),
        (
            f"遠近比 / スケール比: {hom_sr['ratio']:.2f} 倍 [{hom_sr['label']}]"
            if hom_sr["ratio"] is not None
            else f"遠近比 / スケール比: [{hom_sr['label']}]"
        ),
        (
            f"カメラの斜め度: {hom_tilt['tilt_deg']:.1f}° (横 {hom_tilt['pan_deg']:+.1f}° / 縦 {hom_tilt['pitch_deg']:+.1f}°) [{hom_tilt['label']}]"
            if hom_tilt["tilt_deg"] is not None
            else f"カメラの斜め度: [{hom_tilt['label']}]"
        ),
        (
            f"基準平面の画面占有率: {hom_occ['pct']:.1f}% [{hom_occ['label']}]"
            if hom_occ["pct"] is not None
            else f"基準平面の画面占有率: [{hom_occ['label']}]"
        ),
        (
            f"変換の健全性: [{hom_sanity['label']}]"
            + (f" ({'・'.join(hom_sanity['issues'])})" if hom_sanity["issues"] else "")
        ),
    ]
    cal_diag_lines = [
        f"キャリブレーション解像度: {cal_w} × {cal_h} px",
        cal_rmse_line,
        f"理論水平画角 (HFOV): {cal_diag['hfov_deg']:.2f}°",
        (
            f"焦点距離の縦横比 (fx/fy): {cal_diag['focal_aspect']['ratio']:.5f} "
            f"(ズレ {cal_diag['focal_aspect']['diff_pct']:+.2f}%) [{cal_diag['focal_aspect']['label']}]"
        ),
        (
            f"主点の中心ズレ: 横 {cal_diag['principal_point']['dx_pct']:+.2f}% ({cal_diag['principal_point']['dx_px']:+.1f} px), "
            f"縦 {cal_diag['principal_point']['dy_pct']:+.2f}% ({cal_diag['principal_point']['dy_px']:+.1f} px) "
            f"[{cal_diag['principal_point']['label']}]"
        ),
        (
            f"放射歪みの単調性: 最小微分値 {cal_diag['radial_monotonicity']['min_derivative']:.4f} "
            f"[{cal_diag['radial_monotonicity']['label']}]"
        ),
        (
            f"接線歪みの画面端シフト量: {cal_diag['tangential_shift']['width_ratio_pct']:.3f}% "
            f"({cal_diag['tangential_shift']['max_shift_px']:.2f} px) [{cal_diag['tangential_shift']['label']}]"
        ),
    ]

    return (
        "ホモグラフィ行列（3×3）:\n"
        + "\n".join(matrix_rows)
        + "\n\n--- ホモグラフィ診断 ---\n"
        + "\n".join(hom_diag_lines)
        + "\n\n--- キャリブレーション診断 ---\n"
        + "\n".join(cal_diag_lines)
        + "\n\n変換元・変換先と単位:\n"
        + "補正後画像のピクセル座標 → 平面上のメートル座標\n\n"
        + "座標系・原点: 垂直平面上、左下を原点\n"
        + f"座標基準の画像解像度: {image_width} × {image_height} px\n"
        + f"基準画像: {metadata['image_file']}\n"
        + f"解像度合わせ: {alignment_text}\n\n"
        + "ホモグラフィ計算に使用したカメラマトリックス:\n"
        + camera_matrix_rows
        + "\nキャリブレーション元カメラマトリックス:\n"
        + calibration_matrix_rows
        + "\n歪み係数 (k1, k2, p1, p2, k3): "
        + ", ".join(str(float(value)) for value in distortion)
        + "\n\n画像上の選択点（補正後 px）:\n"
        + source_points
        + "\n平面上の対応点 (m):\n"
        + plane_points
        + f"\n平面サイズ: 幅 {metadata['plane_width_m']} m × 高さ {metadata['plane_height_m']} m\n"
        + "点の順序: " + " → ".join(metadata["point_order"]) + "\n"
        + "\n--- Python 連携サンプルコード ---\n"
        + "# 座標規約: OpenCV ピクセル中心原点 (0.0, 0.0) を基準としています\n"
        + "import cv2, numpy as np\n"
        + 'bundle = np.load("homography_bundle.npz", allow_pickle=False)\n'
        + 'H = bundle["homography_matrix"]               # (3, 3) float64\n'
        + 'K = bundle["camera_matrix"]                   # (3, 3) float64\n'
        + 'P = bundle["undistort_camera_matrix"]         # (3, 3) float64\n'
        + 'dist = bundle["distortion_coefficients"]      # (N,) float64\n'
        + "pts_raw = np.array([[[u, v]]], dtype=np.float64)  # 元画像(歪みあり)の座標\n"
        + "pts_undist = cv2.undistortPoints(pts_raw, K, dist, P=P)\n"
        + "pts_meter = cv2.perspectiveTransform(pts_undist, H)  # [[X_m, Y_m]]\n"
        + "# 正規化座標 (P=None) を使う場合:\n"
        + '# H_norm = bundle["homography_matrix_normalized"]\n'
        + "# pts_meter = cv2.perspectiveTransform(cv2.undistortPoints(pts_raw, K, dist), H_norm)\n"
    )


from collections import OrderedDict as _OrderedDict
import logging as _logging
import threading as _threading

_logger = _logging.getLogger(__name__)

# LRU cache for combined 1-pass undistort+homography fixed-point remap tables (CV_16SC2)
_REMAP_CACHE_MAX = 8
_REMAP_CACHE_LOCK = _threading.Lock()
_REMAP_CACHE: _OrderedDict[tuple[Any, ...], tuple[np.ndarray, np.ndarray]] = _OrderedDict()
_TILE_THRESHOLD_PX = 4096
_TILE_SIZE_PX = 1024


def _compute_warp_layout(
    proc_w: int,
    proc_h: int,
    matrix: np.ndarray,
    points: list[tuple[float, float]],
    width_m: float,
    height_m: float,
    *,
    target_mm_per_px: float | None = None,
    max_dimension: int = 8000,
) -> tuple[np.ndarray, int, int, float, bool] | None:
    """Compute final homography ``h_total`` (proc undistorted px -> out px) and output geometry."""
    if len(points) != 4 or width_m <= 0 or height_m <= 0 or proc_w <= 0 or proc_h <= 0:
        return None
    h = np.asarray(matrix, dtype=np.float64)
    if h.shape != (3, 3) or not np.isfinite(h).all():
        return None

    src_w = [float(h[2, 0] * u + h[2, 1] * v + h[2, 2]) for u, v in points]
    if min(src_w) < 0 and max(src_w) < 0:
        h = -h
        src_w = [-w for w in src_w]
    min_src_w = min(src_w)
    if min_src_w <= 1e-9:
        return None

    mm_per_px = target_mm_per_px
    if mm_per_px is None or not math.isfinite(mm_per_px) or mm_per_px <= 0.0:
        cu = float(max(0, proc_w - 1)) / 2.0
        cv_mid = float(max(0, proc_h - 1)) / 2.0
        mm_per_px = _local_mm_per_px(h, cu, cv_mid)
    if mm_per_px is None or not math.isfinite(mm_per_px) or mm_per_px <= 0.0:
        p_lb, p_rb = points[0], points[1]
        w_px_fallback = float(np.linalg.norm(np.array(p_rb) - np.array(p_lb)))
        if w_px_fallback <= 0:
            return None
        mm_per_px = (width_m / w_px_fallback) * 1000.0

    px_per_m = 1000.0 / float(mm_per_px)
    m_to_px = np.array(
        [[px_per_m, 0.0, 0.0], [0.0, -px_per_m, 0.0], [0.0, 0.0, 1.0]],
        dtype=np.float64,
    )
    h0 = m_to_px @ h
    w_px = width_m * px_per_m
    h_px = height_m * px_per_m

    img_corners = [
        (0.0, 0.0),
        (float(max(0, proc_w - 1)), 0.0),
        (float(max(0, proc_w - 1)), float(max(0, proc_h - 1))),
        (0.0, float(max(0, proc_h - 1))),
    ]
    min_img_w = min(float(h[2, 0] * u + h[2, 1] * v + h[2, 2]) for u, v in img_corners)

    use_plane_bounds = True
    x_min = x_max = y_min = y_max = 0.0
    if min_img_w > 0.05 * min_src_w:
        corners = np.float32([[0, 0], [proc_w, 0], [proc_w, proc_h], [0, proc_h]]).reshape(-1, 1, 2)
        transformed = cv2.perspectiveTransform(corners, h0)
        if np.isfinite(transformed).all():
            x_min_c, y_min_c = np.min(transformed[:, 0, :], axis=0)
            x_max_c, y_max_c = np.max(transformed[:, 0, :], axis=0)
            span_w_c = float(x_max_c - x_min_c)
            span_h_c = float(y_max_c - y_min_c)
            max_plane_dim = max(w_px, h_px)
            if (
                span_w_c > 0
                and span_h_c > 0
                and span_w_c <= max_plane_dim * 10.0
                and span_h_c <= max_plane_dim * 10.0
            ):
                x_min, x_max = float(x_min_c), float(x_max_c)
                y_min, y_max = float(y_min_c), float(y_max_c)
                use_plane_bounds = False

    if use_plane_bounds:
        margin_x = w_px * 0.2
        margin_y = h_px * 0.2
        x_min, x_max = -margin_x, w_px + margin_x
        y_min, y_max = -h_px - margin_y, margin_y

    span_w = float(x_max - x_min)
    span_h = float(y_max - y_min)
    if span_w <= 0 or span_h <= 0 or not np.isfinite(span_w) or not np.isfinite(span_h):
        return None

    downscale = min(1.0, float(max_dimension) / max(span_w, span_h))
    clamped = downscale < 1.0 - 1e-9
    out_w = max(1, int(round(span_w * downscale)))
    out_h = max(1, int(round(span_h * downscale)))
    actual_mm_per_px = float(mm_per_px) / downscale

    translation = np.array([[1.0, 0.0, -x_min], [0.0, 1.0, -y_min], [0.0, 0.0, 1.0]], dtype=np.float64)
    s_mat = np.array([[downscale, 0.0, 0.0], [0.0, downscale, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    h_total = s_mat @ translation @ h0
    return h_total, out_w, out_h, actual_mm_per_px, clamped


def _build_combined_remap_tile(
    x0: int,
    y0: int,
    tw: int,
    th: int,
    h_inv: np.ndarray,
    k_mat: np.ndarray,
    dist: np.ndarray,
    p_inv: np.ndarray,
    src_scale_x: float,
    src_scale_y: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Build fixed-point CV_16SC2 remap maps combining homography inverse + lens distortion."""
    xs = np.arange(x0, x0 + tw, dtype=np.float64)
    ys = np.arange(y0, y0 + th, dtype=np.float64)
    gx, gy = np.meshgrid(xs, ys)

    # Map output px -> undistorted proc px via H^-1
    denom = h_inv[2, 0] * gx + h_inv[2, 1] * gy + h_inv[2, 2]
    safe_denom = np.where(np.abs(denom) > 1e-12, denom, 1e-12)
    ux = (h_inv[0, 0] * gx + h_inv[0, 1] * gy + h_inv[0, 2]) / safe_denom
    uy = (h_inv[1, 0] * gx + h_inv[1, 1] * gy + h_inv[1, 2]) / safe_denom
    invalid = np.abs(denom) <= 1e-12

    # Undistorted proc px -> normalized undistorted ray via P^-1
    nx = p_inv[0, 0] * ux + p_inv[0, 1] * uy + p_inv[0, 2]
    ny = p_inv[1, 0] * ux + p_inv[1, 1] * uy + p_inv[1, 2]
    nw = p_inv[2, 0] * ux + p_inv[2, 1] * uy + p_inv[2, 2]
    safe_nw = np.where(np.abs(nw) > 1e-12, nw, 1e-12)
    nx = nx / safe_nw
    ny = ny / safe_nw

    # Project normalized 3D rays through distortion model (cv2.projectPoints supports 4/5/8/12/14 coeffs)
    pts_3d = np.empty((th * tw, 3), dtype=np.float64)
    pts_3d[:, 0] = nx.ravel()
    pts_3d[:, 1] = ny.ravel()
    pts_3d[:, 2] = 1.0
    zero_vec = np.zeros(3, dtype=np.float64)
    projected, _ = cv2.projectPoints(pts_3d, zero_vec, zero_vec, k_mat, dist)
    proj_xy = projected.reshape(th, tw, 2)
    map_x = (proj_xy[..., 0] * src_scale_x).astype(np.float32)
    map_y = (proj_xy[..., 1] * src_scale_y).astype(np.float32)
    if np.any(invalid):
        map_x[invalid] = -1.0
        map_y[invalid] = -1.0
    return cv2.convertMaps(map_x, map_y, cv2.CV_16SC2)


def _get_cached_combined_remap(
    src_w: int,
    src_h: int,
    out_w: int,
    out_h: int,
    k_mat: np.ndarray,
    dist: np.ndarray,
    p_mat: np.ndarray,
    h_total: np.ndarray,
    proc_w: int,
    proc_h: int,
) -> tuple[np.ndarray, np.ndarray]:
    key = (
        src_w,
        src_h,
        out_w,
        out_h,
        proc_w,
        proc_h,
        k_mat.tobytes(),
        dist.tobytes(),
        p_mat.tobytes(),
        h_total.tobytes(),
    )
    with _REMAP_CACHE_LOCK:
        cached = _REMAP_CACHE.get(key)
        if cached is not None:
            _REMAP_CACHE.move_to_end(key)
            return cached

    h_inv = np.linalg.inv(h_total)
    p_inv = np.linalg.inv(p_mat)
    sx = float(src_w) / float(proc_w)
    sy = float(src_h) / float(proc_h)
    maps = _build_combined_remap_tile(0, 0, out_w, out_h, h_inv, k_mat, dist, p_inv, sx, sy)
    with _REMAP_CACHE_LOCK:
        _REMAP_CACHE[key] = maps
        _REMAP_CACHE.move_to_end(key)
        while len(_REMAP_CACHE) > _REMAP_CACHE_MAX:
            _REMAP_CACHE.popitem(last=False)
    return maps


def warp_image_with_loaded_homography(
    image: np.ndarray,
    matrix: np.ndarray,
    metadata: dict[str, Any],
    *,
    target_mm_per_px: float | None = None,
    max_dimension: int = 8000,
) -> tuple[np.ndarray | None, dict[str, Any] | None]:
    """Undistort ``image`` and warp it with ``matrix`` in a single cached CV_16SC2 remap pass.

    Outputs larger than 4096 px are remapped in 1024x1024 tiles to cap peak RAM usage.
    """
    img_size_raw = metadata.get("image_size")
    k_raw = metadata.get("camera_matrix")
    dist_raw = metadata.get("distortion_coefficients_k1_k2_p1_p2_k3")
    pts_raw = metadata.get("image_points_undistorted_px")
    width_m = metadata.get("plane_width_m")
    height_m = metadata.get("plane_height_m")
    if (
        image is None
        or image.size == 0
        or not isinstance(img_size_raw, (list, tuple))
        or len(img_size_raw) < 2
        or k_raw is None
        or dist_raw is None
        or pts_raw is None
        or not isinstance(width_m, (int, float))
        or not isinstance(height_m, (int, float))
    ):
        return None, None

    try:
        proc_w, proc_h = int(img_size_raw[0]), int(img_size_raw[1])
        pts = [(float(p[0]), float(p[1])) for p in np.asarray(pts_raw, dtype=np.float64).reshape(-1, 2)]
        layout = _compute_warp_layout(
            proc_w,
            proc_h,
            matrix,
            pts,
            float(width_m),
            float(height_m),
            target_mm_per_px=target_mm_per_px,
            max_dimension=max_dimension,
        )
        if layout is None:
            return None, None
        h_total, out_w, out_h, actual_mm_per_px, clamped = layout

        k_mat = np.asarray(k_raw, dtype=np.float64)
        p_raw = metadata.get("undistort_camera_matrix")
        p_mat = np.asarray(p_raw, dtype=np.float64) if p_raw is not None else k_mat
        dist = np.asarray(dist_raw, dtype=np.float64).ravel()

        src_h, src_w = image.shape[:2]
        border_val = (28, 28, 30)

        if max(out_w, out_h) <= _TILE_THRESHOLD_PX:
            map1, map2 = _get_cached_combined_remap(
                src_w, src_h, out_w, out_h, k_mat, dist, p_mat, h_total, proc_w, proc_h
            )
            warped = cv2.remap(
                image,
                map1,
                map2,
                interpolation=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_CONSTANT,
                borderValue=border_val,
            )
        else:
            # Tiled remap keeps peak temporary map RAM under ~20 MB even for 8000x8000 outputs
            h_inv = np.linalg.inv(h_total)
            p_inv = np.linalg.inv(p_mat)
            sx = float(src_w) / float(proc_w)
            sy = float(src_h) / float(proc_h)
            channels = image.shape[2] if image.ndim == 3 else 1
            out_shape = (out_h, out_w, channels) if image.ndim == 3 else (out_h, out_w)
            warped = np.empty(out_shape, dtype=image.dtype)
            for y0 in range(0, out_h, _TILE_SIZE_PX):
                th = min(_TILE_SIZE_PX, out_h - y0)
                for x0 in range(0, out_w, _TILE_SIZE_PX):
                    tw = min(_TILE_SIZE_PX, out_w - x0)
                    t_map1, t_map2 = _build_combined_remap_tile(
                        x0, y0, tw, th, h_inv, k_mat, dist, p_inv, sx, sy
                    )
                    warped[y0 : y0 + th, x0 : x0 + tw] = cv2.remap(
                        image,
                        t_map1,
                        t_map2,
                        interpolation=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_CONSTANT,
                        borderValue=border_val,
                    )

        return warped, {
            "mm_per_px": actual_mm_per_px,
            "width_px": out_w,
            "height_px": out_h,
            "clamped": clamped,
        }
    except (cv2.error, MemoryError, np.linalg.LinAlgError) as exc:
        _logger.warning("warp_image_with_loaded_homography failed (%s); falling back to smaller preview", exc)
        if max_dimension > 2400:
            return warp_image_with_loaded_homography(
                image,
                matrix,
                metadata,
                target_mm_per_px=target_mm_per_px,
                max_dimension=2400,
            )
        return None, None
    except Exception as exc:
        _logger.warning("warp_image_with_loaded_homography unexpected error: %s", exc)
        return None, None


def format_matrix(matrix: np.ndarray, precision: str = ".8g") -> str:
    return "\n".join("[ " + ",  ".join(f"{value:{precision}}" for value in row) + " ]" for row in matrix)


def warp_full_image_with_scale(
    image: np.ndarray,
    matrix: np.ndarray,
    points: list[tuple[float, float]],
    width_m: float,
    height_m: float,
    *,
    target_mm_per_px: float | None = None,
    max_dimension: int = 8000,
) -> tuple[np.ndarray | None, dict[str, Any] | None]:
    """Warp the full image using the homography-derived physical scale (mm/px).

    Returns ``(warped_image, scale_info)`` where ``scale_info`` contains
    ``mm_per_px``, ``width_px``, ``height_px``, and ``clamped``.
    """
    if len(points) != 4 or width_m <= 0 or height_m <= 0 or image.size == 0:
        return None, None
    try:
        img_h, img_w = image.shape[:2]
        h = np.asarray(matrix, dtype=np.float64)
        if h.shape != (3, 3) or not np.isfinite(h).all():
            return None, None

        src_w = [float(h[2, 0] * u + h[2, 1] * v + h[2, 2]) for u, v in points]
        if min(src_w) < 0 and max(src_w) < 0:
            h = -h
            src_w = [-w for w in src_w]
        min_src_w = min(src_w)
        if min_src_w <= 1e-9:
            return None, None

        mm_per_px = target_mm_per_px
        if mm_per_px is None or not math.isfinite(mm_per_px) or mm_per_px <= 0.0:
            cu = float(max(0, img_w - 1)) / 2.0
            cv_mid = float(max(0, img_h - 1)) / 2.0
            mm_per_px = _local_mm_per_px(h, cu, cv_mid)
        if mm_per_px is None or not math.isfinite(mm_per_px) or mm_per_px <= 0.0:
            p_lb, p_rb = points[0], points[1]
            w_px_fallback = float(np.linalg.norm(np.array(p_rb) - np.array(p_lb)))
            if w_px_fallback <= 0:
                return None, None
            mm_per_px = (width_m / w_px_fallback) * 1000.0

        px_per_m = 1000.0 / float(mm_per_px)
        m_to_px = np.array(
            [[px_per_m, 0.0, 0.0], [0.0, -px_per_m, 0.0], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )
        h0 = m_to_px @ h
        w_px = width_m * px_per_m
        h_px = height_m * px_per_m

        img_corners = [
            (0.0, 0.0),
            (float(max(0, img_w - 1)), 0.0),
            (float(max(0, img_w - 1)), float(max(0, img_h - 1))),
            (0.0, float(max(0, img_h - 1))),
        ]
        min_img_w = min(float(h[2, 0] * u + h[2, 1] * v + h[2, 2]) for u, v in img_corners)

        use_plane_bounds = True
        x_min = x_max = y_min = y_max = 0.0
        if min_img_w > 0.05 * min_src_w:
            corners = np.float32([[0, 0], [img_w, 0], [img_w, img_h], [0, img_h]]).reshape(-1, 1, 2)
            transformed = cv2.perspectiveTransform(corners, h0)
            if np.isfinite(transformed).all():
                x_min_c, y_min_c = np.min(transformed[:, 0, :], axis=0)
                x_max_c, y_max_c = np.max(transformed[:, 0, :], axis=0)
                span_w_c = float(x_max_c - x_min_c)
                span_h_c = float(y_max_c - y_min_c)
                max_plane_dim = max(w_px, h_px)
                if (
                    span_w_c > 0
                    and span_h_c > 0
                    and span_w_c <= max_plane_dim * 10.0
                    and span_h_c <= max_plane_dim * 10.0
                ):
                    x_min, x_max = float(x_min_c), float(x_max_c)
                    y_min, y_max = float(y_min_c), float(y_max_c)
                    use_plane_bounds = False

        if use_plane_bounds:
            margin_x = w_px * 0.2
            margin_y = h_px * 0.2
            x_min, x_max = -margin_x, w_px + margin_x
            y_min, y_max = -h_px - margin_y, margin_y

        span_w = float(x_max - x_min)
        span_h = float(y_max - y_min)
        if span_w <= 0 or span_h <= 0 or not np.isfinite(span_w) or not np.isfinite(span_h):
            return None, None

        downscale = min(1.0, float(max_dimension) / max(span_w, span_h))
        clamped = downscale < 1.0 - 1e-9
        out_w = max(1, int(round(span_w * downscale)))
        out_h = max(1, int(round(span_h * downscale)))
        actual_mm_per_px = float(mm_per_px) / downscale

        translation = np.array([[1.0, 0.0, -x_min], [0.0, 1.0, -y_min], [0.0, 0.0, 1.0]], dtype=np.float64)
        s_mat = np.array([[downscale, 0.0, 0.0], [0.0, downscale, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        h_total = s_mat @ translation @ h0

        warped = cv2.warpPerspective(
            image,
            h_total,
            (out_w, out_h),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(28, 28, 30),
        )
        return warped, {
            "mm_per_px": actual_mm_per_px,
            "width_px": out_w,
            "height_px": out_h,
            "clamped": clamped,
        }
    except (cv2.error, MemoryError, np.linalg.LinAlgError) as exc:
        _logger.warning("warp_full_image_with_scale failed: %s", exc)
        return None, None
    except Exception as exc:
        _logger.warning("warp_full_image_with_scale unexpected error: %s", exc)
        return None, None


def warp_full_image_for_preview(
    image: np.ndarray,
    points: list[tuple[float, float]],
    width_m: float,
    height_m: float,
    *,
    max_dimension: int = 2400,
) -> np.ndarray | None:
    """Warp the full image according to homography defined by four corners.

    The four points correspond to: Left-Bottom, Right-Bottom, Right-Top, Left-Top.
    The output encompasses the entire transformed original image without clipping.
    """
    if len(points) != 4 or width_m <= 0 or height_m <= 0 or image.size == 0:
        return None
    try:
        p_lb, p_rb, p_rt, p_lt = points
        w_px = float(np.linalg.norm(np.array(p_rb) - np.array(p_lb)))
        if w_px <= 0:
            return None
        h_px = w_px * (height_m / width_m)

        src_pts = np.float32([p_lb, p_rb, p_rt, p_lt])
        dst_pts = np.float32([[0, h_px], [w_px, h_px], [w_px, 0], [0, 0]])
        h0 = cv2.getPerspectiveTransform(src_pts, dst_pts)
        if h0 is None or not np.isfinite(h0).all():
            return None
        h0 = np.asarray(h0, dtype=np.float64)

        src_w = [float(h0[2, 0] * u + h0[2, 1] * v + h0[2, 2]) for u, v in points]
        if min(src_w) < 0 and max(src_w) < 0:
            h0 = -h0
            src_w = [-w for w in src_w]
        min_src_w = min(src_w)
        if min_src_w <= 1e-9:
            return None

        img_h, img_w = image.shape[:2]
        img_corners = [
            (0.0, 0.0),
            (float(max(0, img_w - 1)), 0.0),
            (float(max(0, img_w - 1)), float(max(0, img_h - 1))),
            (0.0, float(max(0, img_h - 1))),
        ]
        min_img_w = min(float(h0[2, 0] * u + h0[2, 1] * v + h0[2, 2]) for u, v in img_corners)

        use_plane_bounds = True
        x_min = x_max = y_min = y_max = 0.0
        if min_img_w > 0.05 * min_src_w:
            corners = np.float32([[0, 0], [img_w, 0], [img_w, img_h], [0, img_h]]).reshape(-1, 1, 2)
            transformed = cv2.perspectiveTransform(corners, h0)
            if np.isfinite(transformed).all():
                x_min_c, y_min_c = np.min(transformed[:, 0, :], axis=0)
                x_max_c, y_max_c = np.max(transformed[:, 0, :], axis=0)
                span_w_c = float(x_max_c - x_min_c)
                span_h_c = float(y_max_c - y_min_c)
                max_plane_dim = max(w_px, h_px)
                if (
                    span_w_c > 0
                    and span_h_c > 0
                    and span_w_c <= max_plane_dim * 10.0
                    and span_h_c <= max_plane_dim * 10.0
                ):
                    x_min, x_max = float(x_min_c), float(x_max_c)
                    y_min, y_max = float(y_min_c), float(y_max_c)
                    use_plane_bounds = False

        if use_plane_bounds:
            margin_x = w_px * 0.2
            margin_y = h_px * 0.2
            x_min, x_max = -margin_x, w_px + margin_x
            y_min, y_max = -margin_y, h_px + margin_y

        span_w = float(x_max - x_min)
        span_h = float(y_max - y_min)
        if span_w <= 0 or span_h <= 0 or not np.isfinite(span_w) or not np.isfinite(span_h):
            return None

        scale = min(1.0, float(max_dimension) / max(span_w, span_h))
        out_w = max(1, int(round(span_w * scale)))
        out_h = max(1, int(round(span_h * scale)))

        # Pre-shrink very large inputs before warpPerspective for fast preview responsiveness
        src_img = image
        src_scale = 1.0
        if max(img_h, img_w) > max_dimension * 1.5 and scale < 0.75:
            src_scale = min(1.0, (float(max_dimension) * 1.25) / float(max(img_h, img_w)))
            src_img = cv2.resize(
                image,
                (max(1, int(round(img_w * src_scale))), max(1, int(round(img_h * src_scale)))),
                interpolation=cv2.INTER_AREA,
            )

        translation = np.array([[1.0, 0.0, -x_min], [0.0, 1.0, -y_min], [0.0, 0.0, 1.0]], dtype=np.float64)
        s_mat = np.array([[scale, 0.0, 0.0], [0.0, scale, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        inv_src = np.array([[1.0 / src_scale, 0.0, 0.0], [0.0, 1.0 / src_scale, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        h_total = s_mat @ translation @ h0 @ inv_src

        warped = cv2.warpPerspective(
            src_img,
            h_total,
            (out_w, out_h),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(28, 28, 30),
        )
        return warped
    except (cv2.error, MemoryError) as exc:
        _logger.warning("warp_full_image_for_preview failed: %s", exc)
        return None
    except Exception as exc:
        _logger.warning("warp_full_image_for_preview unexpected error: %s", exc)
        return None
