"""Reading and summarising camera calibration data files."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Any, Callable

import numpy as np

CALIBRATION_FILE_EXTENSIONS = (".npz", ".npy")

# Called when the companion JSON (same stem) is missing. Receives the data
# path and the default JSON path; returns a JSON path or None to give up.
MetadataResolver = Callable[[Path, Path], "Path | None"]


def distortion_from_metadata(metadata: dict[str, object]) -> np.ndarray | None:
    values = metadata.get("distortion_coefficients")
    if isinstance(values, dict):
        try:
            return np.asarray([values[key] for key in ("k1", "k2", "p1", "p2", "k3")], dtype=np.float64)
        except KeyError:
            return None
    for key in ("distortion_coefficients_k1_k2_p1_p2_k3", "opencv_distortion_vector"):
        if key in metadata:
            return np.asarray(metadata[key], dtype=np.float64).ravel()
    return None


def image_size_from_metadata(metadata: dict[str, object]) -> np.ndarray | None:
    for key in ("calibration_image_size", "image_size"):
        if key not in metadata:
            continue
        value = metadata[key]
        if isinstance(value, dict) and "width" in value and "height" in value:
            return np.asarray([value["width"], value["height"]], dtype=np.int64)
        size = np.asarray(value).ravel()
        if size.size >= 2:
            return size[:2]
    return None


def load_calibration_file(path: Path, resolve_metadata: MetadataResolver | None = None) -> dict[str, object]:
    """Load a calibration NPZ/NPY and validate it.

    Raises ``OSError``, ``EOFError``, ``ValueError``, ``KeyError``, ``TypeError``,
    ``json.JSONDecodeError`` or ``zipfile.BadZipFile`` on failure.
    """
    if path.suffix.lower() not in CALIBRATION_FILE_EXTENSIONS:
        raise ValueError("カメラ行列を含む .npz または .npy ファイルを選択してください。")

    metadata: dict[str, object] = {}
    metadata_path: Path | None = path.with_suffix(".json")
    rmse: float | None = None

    if path.suffix.lower() == ".npz":
        with np.load(path, allow_pickle=False) as archive:
            if "camera_matrix" not in archive.files:
                raise ValueError("NPZに camera_matrix がありません。カメラキャリブレーション結果を選択してください。")
            camera_matrix = np.asarray(archive["camera_matrix"], dtype=np.float64)
            distortion = None
            for key in ("distortion_coefficients", "distortion", "dist_coeffs"):
                if key in archive.files:
                    distortion = np.asarray(archive[key], dtype=np.float64).ravel()
                    break
            image_size = np.asarray(archive["image_size"]).ravel() if "image_size" in archive.files else None
            if "rmse" in archive.files:
                rmse_values = np.asarray(archive["rmse"], dtype=np.float64).ravel()
                if rmse_values.size != 1 or not np.isfinite(rmse_values[0]):
                    raise ValueError("NPZのrmseは有限値1個である必要があります。")
                rmse = float(rmse_values[0])
            if "metadata_json" in archive.files:
                try:
                    raw_meta = archive["metadata_json"]
                    meta_text = str(raw_meta.item() if raw_meta.shape == () else raw_meta.flat[0])
                    parsed_meta = json.loads(meta_text)
                    if isinstance(parsed_meta, dict):
                        metadata = parsed_meta
                except (ValueError, OSError):
                    pass
    else:
        camera_matrix = np.asarray(np.load(path, allow_pickle=False), dtype=np.float64)
        distortion = None
        image_size = None

    if distortion is None or image_size is None:
        assert metadata_path is not None
        if not metadata_path.is_file():
            metadata_path = resolve_metadata(path, metadata_path) if resolve_metadata else None
        if metadata_path is None:
            raise ValueError(
                "カメラの歪み係数とキャリブレーション解像度が必要です。"
                "対応するJSONを選択するか、camera_matrix・distortion_coefficients・image_sizeを含むNPZを指定してください。"
            )
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        if not isinstance(metadata, dict):
            raise ValueError(f"対応JSONの形式が不正です: {metadata_path}")
        if distortion is None:
            distortion = distortion_from_metadata(metadata)
        if image_size is None:
            image_size = image_size_from_metadata(metadata)
        if rmse is None and "rmse" in metadata:
            metadata_rmse = np.asarray(metadata["rmse"], dtype=np.float64).ravel()
            if metadata_rmse.size == 1 and np.isfinite(metadata_rmse[0]):
                rmse = float(metadata_rmse[0])

    if distortion is None or image_size is None:
        raise ValueError("入力データに歪み係数または画像解像度がありません。")
    if camera_matrix.shape != (3, 3) or not np.isfinite(camera_matrix).all():
        raise ValueError("カメラ行列は有限値の3×3配列である必要があります。")
    if camera_matrix[0, 0] <= 0 or camera_matrix[1, 1] <= 0:
        raise ValueError("カメラ行列のfxとfyは正の値である必要があります。選択したNPYがカメラ行列か確認してください。")
    if not np.allclose(camera_matrix[2], [0.0, 0.0, 1.0], atol=1e-6):
        raise ValueError(
            "選択したNPYはカメラマトリックスではないようです。"
            "ホモグラフィ行列ではなく、キャリブレーションのカメラマトリックスを選択してください。"
        )
    if distortion.size < 4 or not np.isfinite(distortion).all():
        raise ValueError("歪み係数は有限値の4係数以上（k1, k2, p1, p2[, k3, ...]）が必要です。")
    if distortion.size == 4:
        distortion = np.concatenate([distortion, np.zeros(1, dtype=np.float64)])
    width, height = int(image_size[0]), int(image_size[1])
    if width < 1 or height < 1:
        raise ValueError("キャリブレーション画像解像度が不正です。")
    return {
        "camera_matrix": camera_matrix,
        "distortion": np.asarray(distortion, dtype=np.float64),
        "width": width,
        "height": height,
        "rmse": rmse,
        "source": str(path),
        "metadata": metadata,
    }


def calibration_output_paths(output_dir: Path, suffix: str = "") -> tuple[Path, Path]:
    """Return ``(npz_path, summary_txt_path)`` for a calibration output folder."""
    return (
        output_dir / f"calibration{suffix}.npz",
        output_dir / f"calibration_summary{suffix}.txt",
    )


def resolve_calibration_output_plan(output_dir: Path) -> dict[str, Any]:
    """Check default calibration output files and propose the next free numbered suffix."""
    default_npz, default_txt = calibration_output_paths(output_dir, "")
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
        cand_npz, cand_txt = calibration_output_paths(output_dir, suffix)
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


def read_calibration_result(output: Path, filename: str = "calibration.npz") -> dict[str, object]:
    result_path = output / filename
    if not result_path.is_file():
        raise ValueError(f"結果ファイルがありません: {result_path}")
    return load_calibration_file(result_path)


def check_radial_monotonicity(
    camera_matrix: np.ndarray,
    distortion: np.ndarray,
    image_size: tuple[int, int],
    samples: int = 2048,
) -> tuple[bool, float, float]:
    """Check whether radial distortion remains strictly monotonic up to the farthest corner.

    Returns ``(is_monotonic, min_derivative, max_radius)``.
    """
    width, height = int(image_size[0]), int(image_size[1])
    fx, fy = float(camera_matrix[0, 0]), float(camera_matrix[1, 1])
    cx, cy = float(camera_matrix[0, 2]), float(camera_matrix[1, 2])
    corners = np.array(
        [[0.0, 0.0], [float(width - 1), 0.0], [0.0, float(height - 1)], [float(width - 1), float(height - 1)]],
        dtype=np.float64,
    )
    radii = np.sqrt(((corners[:, 0] - cx) / fx) ** 2 + ((corners[:, 1] - cy) / fy) ** 2)
    max_radius = float(np.max(radii))
    r = np.linspace(0.0, max_radius, samples)
    flat = np.asarray(distortion, dtype=np.float64).ravel()
    coeffs = np.zeros(max(8, len(flat)), dtype=np.float64)
    coeffs[: len(flat)] = flat
    k1, k2, _, _, k3, k4, k5, k6 = coeffs[:8]
    r2 = r * r
    r4 = r2 * r2
    r6 = r4 * r2
    numer = 1.0 + k1 * r2 + k2 * r4 + k3 * r6
    d_numer = 2.0 * k1 * r + 4.0 * k2 * r * r2 + 6.0 * k3 * r * r4
    if len(flat) >= 8 and (k4 != 0.0 or k5 != 0.0 or k6 != 0.0):
        denom = 1.0 + k4 * r2 + k5 * r4 + k6 * r6
        if float(np.min(denom)) <= 0.0:
            return False, float(np.min(denom)), max_radius
        d_denom = 2.0 * k4 * r + 4.0 * k5 * r * r2 + 6.0 * k6 * r * r4
        derivative = (numer / denom) + r * ((d_numer * denom - numer * d_denom) / (denom * denom))
    else:
        derivative = numer + r * d_numer
    minimum = float(np.min(derivative))
    return minimum > 0.0, minimum, max_radius


def _tangential_edge_max_shift_px(
    camera_matrix: np.ndarray,
    distortion: np.ndarray,
    width: int,
    height: int,
    samples_per_edge: int = 64,
) -> float:
    """Compute maximum tangential distortion displacement (px) along the 4 image borders."""
    fx, fy = float(camera_matrix[0, 0]), float(camera_matrix[1, 1])
    cx, cy = float(camera_matrix[0, 2]), float(camera_matrix[1, 2])
    coeffs = np.zeros(5, dtype=np.float64)
    flat = np.asarray(distortion, dtype=np.float64).ravel()
    coeffs[: min(5, len(flat))] = flat[:5]
    p1, p2 = float(coeffs[2]), float(coeffs[3])

    max_u = float(max(0, width - 1))
    max_v = float(max(0, height - 1))
    u_lin = np.linspace(0.0, max_u, samples_per_edge, dtype=np.float64)
    v_lin = np.linspace(0.0, max_v, samples_per_edge, dtype=np.float64)

    us = np.concatenate([u_lin, u_lin, np.zeros(samples_per_edge), np.full(samples_per_edge, max_u)])
    vs = np.concatenate([np.zeros(samples_per_edge), np.full(samples_per_edge, max_v), v_lin, v_lin])

    x = (us - cx) / fx
    y = (vs - cy) / fy
    r2 = x * x + y * y
    dx_t = 2.0 * p1 * x * y + p2 * (r2 + 2.0 * x * x)
    dy_t = p1 * (r2 + 2.0 * y * y) + 2.0 * p2 * x * y
    shifts = np.sqrt((fx * dx_t) ** 2 + (fy * dy_t) ** 2)
    return float(np.max(shifts))


def _tangential_coeff_status(value: float) -> str:
    mag = abs(value)
    if mag < 0.003:
        return "good"
    if mag <= 0.010:
        return "warn"
    return "danger"


def evaluate_calibration_diagnostics(
    camera_matrix: np.ndarray,
    distortion: np.ndarray,
    width: int,
    height: int,
    rmse: float | None = None,
) -> dict[str, Any]:
    """Compute calibration diagnostic metrics and 3-tier evaluations."""
    cm = np.asarray(camera_matrix, dtype=np.float64)
    coeffs = np.zeros(5, dtype=np.float64)
    flat = np.asarray(distortion, dtype=np.float64).ravel()
    coeffs[: min(5, len(flat))] = flat[:5]
    k1, k2, p1, p2, k3 = (float(v) for v in coeffs)

    fx, fy = float(cm[0, 0]), float(cm[1, 1])
    cx, cy = float(cm[0, 2]), float(cm[1, 2])
    w = max(1, int(width))
    h = max(1, int(height))

    hfov_deg = 2.0 * math.degrees(math.atan(w / (2.0 * fx)))

    # 1. Reprojection error (RMSE) relative to image width
    if isinstance(rmse, (int, float, np.number)) and math.isfinite(float(rmse)):
        rmse_val = float(rmse)
        rmse_pct = (rmse_val / float(w)) * 100.0
        if rmse_pct < 0.05:
            rmse_status, rmse_label = "good", "良好"
        elif rmse_pct <= 0.10:
            rmse_status, rmse_label = "warn", "やや大"
        else:
            rmse_status, rmse_label = "danger", "誤差大"
    else:
        rmse_val = None
        rmse_pct = None
        rmse_status, rmse_label = "neutral", "未記録"

    # 2. Focal length aspect ratio (fx / fy)
    aspect_ratio = fx / fy
    aspect_diff_pct = (aspect_ratio - 1.0) * 100.0
    if 0.99 <= aspect_ratio <= 1.01:
        aspect_status, aspect_label = "good", "良好"
    elif 0.97 <= aspect_ratio <= 1.03:
        aspect_status, aspect_label = "warn", "やや偏り"
    else:
        aspect_status, aspect_label = "danger", "比率異常"

    # 3. Principal point offset from image center (0-indexed pixel-center convention: (w - 1)/2)
    dx_px = cx - ((w - 1) / 2.0)
    dy_px = cy - ((h - 1) / 2.0)
    dx_pct = (dx_px / float(w)) * 100.0
    dy_pct = (dy_px / float(h)) * 100.0
    max_pp_pct = max(abs(dx_pct), abs(dy_pct))
    if max_pp_pct <= 3.0:
        pp_status, pp_label = "good", "良好"
    elif max_pp_pct <= 6.0:
        pp_status, pp_label = "warn", "ややズレ"
    else:
        pp_status, pp_label = "danger", "大きくズレ"

    # 4. Radial distortion monotonicity
    is_monotonic, min_deriv, max_radius = check_radial_monotonicity(cm, coeffs, (w, h))
    if min_deriv >= 0.20:
        mono_status, mono_label = "good", "良好"
    elif min_deriv > 0.0:
        mono_status, mono_label = "warn", "端で急変"
    else:
        mono_status, mono_label = "danger", "折り返し発生"

    # 5. Tangential distortion max shift along image borders
    max_shift_px = _tangential_edge_max_shift_px(cm, coeffs, w, h, samples_per_edge=64)
    shift_pct = (max_shift_px / float(w)) * 100.0
    if shift_pct < 0.50:
        shift_status, shift_label = "good", "良好"
    elif shift_pct <= 1.50:
        shift_status, shift_label = "warn", "やや大"
    else:
        shift_status, shift_label = "danger", "歪み大"

    return {
        "hfov_deg": hfov_deg,
        "rmse": {
            "px": rmse_val,
            "width_ratio_pct": rmse_pct,
            "status": rmse_status,
            "label": rmse_label,
        },
        "focal_aspect": {
            "ratio": aspect_ratio,
            "diff_pct": aspect_diff_pct,
            "status": aspect_status,
            "label": aspect_label,
        },
        "principal_point": {
            "dx_px": dx_px,
            "dy_px": dy_px,
            "dx_pct": dx_pct,
            "dy_pct": dy_pct,
            "max_abs_pct": max_pp_pct,
            "status": pp_status,
            "label": pp_label,
        },
        "radial_monotonicity": {
            "is_monotonic": is_monotonic,
            "min_derivative": min_deriv,
            "max_radius": max_radius,
            "status": mono_status,
            "label": mono_label,
        },
        "tangential_shift": {
            "max_shift_px": max_shift_px,
            "width_ratio_pct": shift_pct,
            "status": shift_status,
            "label": shift_label,
        },
        "tangential_coeffs": {
            "p1": p1,
            "p2": p2,
            "p1_status": _tangential_coeff_status(p1),
            "p2_status": _tangential_coeff_status(p2),
        },
        "distortion_named": {
            "k1": k1,
            "k2": k2,
            "p1": p1,
            "p2": p2,
            "k3": k3,
        },
    }


def write_calibration_summary(
    output: Path,
    data: dict[str, object],
    filename: str = "calibration_summary.txt",
    extra_metadata: dict[str, Any] | None = None,
) -> Path:
    camera_matrix = np.asarray(data["camera_matrix"], dtype=np.float64)
    distortion = np.asarray(data["distortion"], dtype=np.float64).ravel()
    width = int(data["width"])
    height = int(data["height"])
    rmse_raw = data.get("rmse")
    rmse_val = (
        float(rmse_raw)
        if isinstance(rmse_raw, (int, float, np.number)) and np.isfinite(rmse_raw)
        else None
    )
    diag = evaluate_calibration_diagnostics(camera_matrix, distortion, width, height, rmse_val)

    rmse_info = diag["rmse"]
    if rmse_info["px"] is not None:
        rmse_line = (
            f"再投影誤差 (RMSE): {rmse_info['width_ratio_pct']:.4f}% "
            f"({rmse_info['px']:.4f} px) [{rmse_info['label']}]"
        )
    else:
        rmse_line = "再投影誤差 (RMSE): 未記録"

    focal_info = diag["focal_aspect"]
    pp_info = diag["principal_point"]
    mono_info = diag["radial_monotonicity"]
    shift_info = diag["tangential_shift"]
    p_info = diag["tangential_coeffs"]
    status_ja = {"good": "良好", "warn": "注意", "danger": "異常"}

    matrix_rows = [
        "[ " + ",  ".join(str(float(value)) for value in row) + " ]"
        for row in camera_matrix
    ]
    distortion_lines = [
        f"k1: {float(distortion[0]):.6f}",
        f"k2: {float(distortion[1]):.6f}",
        f"p1: {float(distortion[2]):.6f} [{status_ja[p_info['p1_status']]}]",
        f"p2: {float(distortion[3]):.6f} [{status_ja[p_info['p2_status']]}]",
        f"k3: {float(distortion[4]):.6f}",
    ]
    diagnostic_lines = [
        f"理論水平画角 (HFOV): {diag['hfov_deg']:.2f}°",
        (
            f"焦点距離の縦横比 (fx/fy): {focal_info['ratio']:.5f} "
            f"(ズレ {focal_info['diff_pct']:+.2f}%) [{focal_info['label']}]"
        ),
        (
            f"主点の中心ズレ: 横 {pp_info['dx_pct']:+.2f}% ({pp_info['dx_px']:+.1f} px), "
            f"縦 {pp_info['dy_pct']:+.2f}% ({pp_info['dy_px']:+.1f} px) [{pp_info['label']}]"
        ),
        (
            f"放射歪みの単調性: 最小微分値 {mono_info['min_derivative']:.4f} "
            f"(r_max={mono_info['max_radius']:.3f}) [{mono_info['label']}]"
        ),
        (
            f"接線歪みの画面端シフト量: {shift_info['width_ratio_pct']:.3f}% "
            f"({shift_info['max_shift_px']:.2f} px) [{shift_info['label']}]"
        ),
    ]
    text = (
        f"解像度（横 × 縦）: {width} × {height} px\n"
        + rmse_line
        + "\n\n診断指標:\n"
        + "\n".join(diagnostic_lines)
        + "\n\nカメラマトリックス:\n"
        + "\n".join(matrix_rows)
        + "\n\n歪み係数:\n"
        + "\n".join(distortion_lines)
        + "\n"
    )
    if extra_metadata is None and isinstance(data.get("metadata"), dict):
        extra_metadata = data.get("metadata")  # type: ignore[assignment]
    if extra_metadata:
        board_info = extra_metadata.get("board") if isinstance(extra_metadata.get("board"), dict) else {}
        indices = extra_metadata.get("selected_frame_indices")
        indices_text = ", ".join(str(i) for i in indices) if isinstance(indices, list) else "-"
        meta_lines = [
            f"実行日時: {extra_metadata.get('timestamp', '-')}",
            f"動画ファイル: {extra_metadata.get('video_file', '-')}",
            f"採用フレーム数: {extra_metadata.get('selected_count', '-')} / 候補 {extra_metadata.get('candidate_count', '-')}",
            f"採用フレーム番号: {indices_text}",
            f"和集合カバレッジ: {float(extra_metadata.get('union_coverage', 0.0)) * 100:.1f}%",
            f"k3固定 (CALIB_FIX_K3): {'有効' if extra_metadata.get('k3_fixed') else '無効'}",
            f"単調性フォールバック: {'使用' if extra_metadata.get('fallback_used') else '未使用'}",
            f"OpenCV バージョン: {extra_metadata.get('opencv_version', '-')}",
        ]
        if board_info:
            meta_lines.append(
                f"ボード仕様: {board_info.get('squares_x')}×{board_info.get('squares_y')}, "
                f"マス {board_info.get('square_length')}mm, マーカー {board_info.get('marker_length')}mm, "
                f"{board_info.get('dictionary')}"
            )
        text += "\n実験メタデータ:\n" + "\n".join(meta_lines) + "\n"
    summary_path = output / filename
    tmp_path = output / f".{filename}.{os.getpid()}.tmp"
    try:
        tmp_path.write_text(text, encoding="utf-8")
        os.replace(tmp_path, summary_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    return summary_path


def rmse_quality(rmse: object, width: int | None = None) -> str | None:
    """Classify a reprojection error: 'good', 'fair', 'poor' or None if unknown."""
    if not isinstance(rmse, (int, float, np.number)) or not np.isfinite(rmse):
        return None
    val = float(rmse)
    if width is not None and width > 0:
        pct = (val / float(width)) * 100.0
        if pct < 0.05:
            return "good"
        if pct <= 0.10:
            return "fair"
        return "poor"
    if val < 1.5:
        return "good"
    if val < 2.0:
        return "fair"
    return "poor"
