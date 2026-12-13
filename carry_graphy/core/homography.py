"""Homography creation, persistence and resolution alignment."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

import cv2
import numpy as np

POINT_LABELS = ("左下", "右下", "右上", "左上")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff")
HOMOGRAPHY_FILE_EXTENSIONS = (".npy", ".npz")
HOMOGRAPHY_BUNDLE_FILENAME = "homography_bundle.npz"


def homography_output_paths(output_dir: Path, suffix: str = "") -> tuple[Path, Path, Path]:
    """Return ``(npy_path, txt_path, bundle_npz_path)`` for a homography output folder."""
    return (
        output_dir / f"homography_matrix{suffix}.npy",
        output_dir / f"homography_matrix{suffix}.txt",
        output_dir / f"homography_bundle{suffix}.npz",
    )


def resolve_homography_output_plan(output_dir: Path) -> dict[str, Any]:
    """Check default homography output files and propose the next free numbered suffix."""
    default_npy, default_txt, default_npz = homography_output_paths(output_dir, "")
    existing = [p.name for p in (default_npy, default_txt, default_npz) if p.exists()]
    idx = 2
    while True:
        suffix = f"_{idx}"
        cand_npy, cand_txt, cand_npz = homography_output_paths(output_dir, suffix)
        if not cand_npy.exists() and not cand_txt.exists() and not cand_npz.exists():
            break
        idx += 1
    return {
        "output_dir": str(output_dir),
        "has_conflict": bool(existing),
        "existing_files": existing,
        "default_files": [default_npy.name, default_txt.name, default_npz.name],
        "next_suffix": f"_{idx}",
        "next_files": [cand_npy.name, cand_txt.name, cand_npz.name],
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
        candidate = output_path.parent / f"homography_matrix{suffix}.txt"
        if candidate.is_file():
            return candidate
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


def save_image_color(path: Path, image: np.ndarray) -> Path:
    """Write a BGR image to a path that may contain non-ASCII characters on Windows."""
    path.parent.mkdir(parents=True, exist_ok=True)
    suffix = path.suffix if path.suffix else ".png"
    ok, encoded = cv2.imencode(suffix, image)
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

def load_homography_file(path: Path) -> tuple[np.ndarray, bool]:
    """Return ``(matrix, has_embedded_metadata)`` from a NPY/NPZ file."""
    has_embedded_metadata = False
    if path.suffix.lower() == ".npy":
        loaded_array = np.load(path, allow_pickle=False)
        if loaded_array.dtype.names and "homography_matrix" in loaded_array.dtype.names:
            matrix = np.asarray(loaded_array["homography_matrix"], dtype=np.float64)
            if "metadata_json" in loaded_array.dtype.names:
                raw_metadata = loaded_array["metadata_json"]
                metadata_text = str(raw_metadata.item() if raw_metadata.shape == () else raw_metadata.flat[0])
                metadata = json.loads(metadata_text)
                if not isinstance(metadata, dict):
                    raise ValueError("NPY内の設定情報の形式が正しくありません。")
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
                metadata = json.loads(metadata_text)
                if isinstance(metadata, dict):
                    has_embedded_metadata = True
    else:
        raise ValueError(".npy または .npz のホモグラフィ行列を選択してください。")
    if matrix.shape != (3, 3) or not np.isfinite(matrix).all():
        raise ValueError("ホモグラフィ行列は有限値の3×3配列である必要があります。")
    return matrix, has_embedded_metadata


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
) -> dict[str, Any]:
    undistort_k = undistort_camera_matrix if undistort_camera_matrix is not None else camera_matrix
    return {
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


def save_homography(output_path: Path, matrix: np.ndarray, metadata: dict[str, Any]) -> Path:
    """Write the plain (3, 3) NPY, readable TXT, and unified NPZ bundle atomically. Returns the TXT path."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    metadata_text = json.dumps(metadata, ensure_ascii=False, separators=(",", ":"))
    matrix_f64 = np.asarray(matrix, dtype=np.float64)

    tmp_npy = output_path.with_name(f".{output_path.name}.{os.getpid()}.tmp.npy")
    try:
        np.save(tmp_npy, matrix_f64, allow_pickle=False)
        os.replace(tmp_npy, output_path)
    except Exception:
        tmp_npy.unlink(missing_ok=True)
        raise

    text_path = output_path.with_suffix(".txt")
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

    bundle_path = homography_bundle_path(output_path)
    tmp_npz = bundle_path.with_name(f".{bundle_path.name}.{os.getpid()}.tmp.npz")
    try:
        np.savez(
            tmp_npz,
            homography_matrix=matrix_f64,
            homography_matrix_inv=np.asarray(matrix_inv, dtype=np.float64),
            homography_matrix_normalized=np.asarray(matrix_normalized, dtype=np.float64),
            image_points_undistorted_px=np.asarray(metadata["image_points_undistorted_px"], dtype=np.float64),
            plane_points_m=np.asarray(metadata["plane_points_m"], dtype=np.float64),
            plane_size_m=np.asarray([metadata["plane_width_m"], metadata["plane_height_m"]], dtype=np.float64),
            image_size=np.asarray(metadata["image_size"], dtype=np.int32),
            camera_matrix=np.asarray(metadata["camera_matrix"], dtype=np.float64),
            undistort_camera_matrix=undistort_k,
            calibration_camera_matrix=np.asarray(metadata["calibration_camera_matrix"], dtype=np.float64),
            distortion_coefficients=np.asarray(metadata["distortion_coefficients_k1_k2_p1_p2_k3"], dtype=np.float64).ravel(),
            calibration_image_size=np.asarray(metadata["calibration_image_size"], dtype=np.int32),
            metadata_json=np.asarray(metadata_text, dtype=str),
        )
        os.replace(tmp_npz, bundle_path)
    except Exception:
        tmp_npz.unlink(missing_ok=True)
        raise
    return text_path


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
    return (
        "ホモグラフィ行列（3×3）:\n"
        + "\n".join(matrix_rows)
        + "\n\n変換元・変換先と単位:\n"
        + "補正後画像のピクセル座標 → 平面上のメートル座標\n\n"
        + "座標系・原点: 垂直平面上、左下を原点\n"
        + f"座標基準の画像解像度: {image_width} × {image_height} px\n"
        + f"基準画像: {metadata['image_file']}\n"
        + f"解像度合わせ: {alignment_text}\n\n"
        + "キャリブレーション時の画像解像度: "
        + f"{metadata['calibration_image_size'][0]} × {metadata['calibration_image_size'][1]} px\n"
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
        + 'H = np.load("homography_matrix.npy", allow_pickle=False)  # (3, 3) float64\n'
        + 'bundle = np.load("homography_bundle.npz", allow_pickle=False)\n'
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


def format_matrix(matrix: np.ndarray, precision: str = ".8g") -> str:
    return "\n".join("[ " + ",  ".join(f"{value:{precision}}" for value in row) + " ]" for row in matrix)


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

        translation = np.array([[1.0, 0.0, -x_min], [0.0, 1.0, -y_min], [0.0, 0.0, 1.0]], dtype=np.float64)
        s_mat = np.array([[scale, 0.0, 0.0], [0.0, scale, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        h_total = s_mat @ translation @ h0

        warped = cv2.warpPerspective(
            image,
            h_total,
            (out_w, out_h),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(28, 28, 30),
        )
        return warped
    except Exception:
        return None
