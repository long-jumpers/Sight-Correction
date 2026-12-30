"""ChArUco board image generation."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import struct
import zlib

import cv2
import numpy as np

MAX_BOARD_PIXELS = 60_000_000
BOARD_MARGIN_PX = 50


class BoardInputError(ValueError):
    """Invalid board settings entered by the user."""


class BoardSizeError(ValueError):
    """The requested board would produce an excessively large image."""


@dataclass(frozen=True)
class BoardSpec:
    squares_x: int
    squares_y: int
    square_length: float
    marker_length: float
    dictionary: str
    dpi: int

    def as_tuple(self) -> tuple[int, int, float, float, str, int]:
        return (
            self.squares_x, self.squares_y, self.square_length,
            self.marker_length, self.dictionary, self.dpi,
        )


def parse_board_spec(values: dict[str, str]) -> BoardSpec:
    try:
        squares_x = int(values["squares_x"])
        squares_y = int(values["squares_y"])
        square_length = float(values["square_length"])
        marker_length = float(values["marker_length"])
        dpi = int(values["dpi"])
    except ValueError:
        raise BoardInputError("ボード設定を確認してください。数値を入力する欄に文字が入っています。") from None
    if not np.isfinite([square_length, marker_length]).all():
        raise BoardInputError("マスとマーカーの長さには有限の数値を入力してください。")
    if squares_x < 2 or squares_y < 2:
        raise BoardInputError("ボードのマス数は横・縦ともに2以上にしてください。")
    if not 0 < marker_length < square_length:
        raise BoardInputError("マーカーの一辺は、マスの一辺より短くしてください。")
    if not 72 <= dpi <= 2400:
        raise BoardInputError("解像度は72〜2400 dpiで指定してください。")
    return BoardSpec(squares_x, squares_y, square_length, marker_length, values["dictionary"], dpi)


def board_pixel_size(spec: BoardSpec) -> tuple[int, int]:
    pixel_width = spec.squares_x * spec.square_length * spec.dpi / 25.4
    pixel_height = spec.squares_y * spec.square_length * spec.dpi / 25.4
    if (
        not np.isfinite([pixel_width, pixel_height]).all()
        or pixel_width < 1
        or pixel_height < 1
        or pixel_width * pixel_height > MAX_BOARD_PIXELS
    ):
        raise BoardSizeError("指定した設定ではボード画像が大きすぎます。dpiまたはボード寸法を小さくしてください。")
    return int(round(pixel_width)), int(round(pixel_height))


def generate_board_image(spec: BoardSpec, *, max_preview_dim: int | None = None) -> np.ndarray:
    """Render the board (with a white margin). Raises cv2.error / ValueError."""
    if max_preview_dim is not None and max_preview_dim > 0:
        pw = spec.squares_x * spec.square_length * spec.dpi / 25.4
        ph = spec.squares_y * spec.square_length * spec.dpi / 25.4
        if not np.isfinite([pw, ph]).all() or pw < 1 or ph < 1:
            raise BoardSizeError("指定した設定ではボード画像が大きすぎます。dpiまたはボード寸法を小さくしてください。")
        scale = min(1.0, float(max_preview_dim) / max(pw, ph))
        image_width = max(16, int(round(pw * scale)))
        image_height = max(16, int(round(ph * scale)))
        margin = max(8, int(round(BOARD_MARGIN_PX * scale)))
    else:
        image_width, image_height = board_pixel_size(spec)
        margin = BOARD_MARGIN_PX
    if not hasattr(cv2, "aruco"):
        raise ValueError("OpenCV ArUcoモジュールがありません。opencv-contrib-pythonを確認してください。")
    dictionary_id = getattr(cv2.aruco, spec.dictionary, None)
    if dictionary_id is None:
        raise ValueError(f"不明なArUco辞書です: {spec.dictionary}")
    dictionary = cv2.aruco.getPredefinedDictionary(dictionary_id)
    board = cv2.aruco.CharucoBoard(
        (spec.squares_x, spec.squares_y), spec.square_length, spec.marker_length, dictionary
    )
    image = board.generateImage((image_width, image_height))
    return cv2.copyMakeBorder(
        image,
        margin, margin, margin, margin,
        cv2.BORDER_CONSTANT, value=[255, 255, 255],
    )


def _inject_png_phys(png_bytes: bytes, dpi: int) -> bytes:
    """Insert a PNG pHYs chunk right after IHDR so printers honor the target DPI."""
    sig = b"\x89PNG\r\n\x1a\n"
    if not png_bytes.startswith(sig) or len(png_bytes) < 33:
        return png_bytes
    ihdr_len = struct.unpack(">I", png_bytes[8:12])[0]
    insert_at = 8 + 4 + 4 + ihdr_len + 4
    if insert_at > len(png_bytes):
        return png_bytes
    ppm = max(1, int(round(float(dpi) / 0.0254)))
    payload = struct.pack(">IIB", ppm, ppm, 1)
    crc = zlib.crc32(b"pHYs" + payload) & 0xFFFFFFFF
    phys_chunk = struct.pack(">I", len(payload)) + b"pHYs" + payload + struct.pack(">I", crc)
    return png_bytes[:insert_at] + phys_chunk + png_bytes[insert_at:]


def _write_png_with_phys(output: Path, png_buf: memoryview | bytes, dpi: int) -> None:
    """Stream PNG buffer to temp file with an injected pHYs chunk (avoids full byte concatenation copies)."""
    sig = b"\x89PNG\r\n\x1a\n"
    raw_head = bytes(png_buf[:33])
    insert_at = -1
    if raw_head.startswith(sig) and len(raw_head) >= 33:
        ihdr_len = struct.unpack(">I", raw_head[8:12])[0]
        cand = 8 + 4 + 4 + ihdr_len + 4
        if cand <= len(png_buf):
            insert_at = cand

    tmp_path = output.parent / f".{output.name}.{os.getpid()}.tmp"
    try:
        with open(tmp_path, "wb") as fp:
            if insert_at < 0:
                fp.write(png_buf)
            else:
                ppm = max(1, int(round(float(dpi) / 0.0254)))
                payload = struct.pack(">IIB", ppm, ppm, 1)
                crc = zlib.crc32(b"pHYs" + payload) & 0xFFFFFFFF
                phys_chunk = struct.pack(">I", len(payload)) + b"pHYs" + payload + struct.pack(">I", crc)
                fp.write(png_buf[:insert_at])
                fp.write(phys_chunk)
                fp.write(png_buf[insert_at:])
        os.replace(tmp_path, output)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def save_board_image(spec: BoardSpec, output: Path) -> np.ndarray:
    if output.suffix.lower() != ".png":
        raise BoardInputError("ボード画像の保存先は .png にしてください。")
    board_pixel_size(spec)  # validate size before heavy work
    image = generate_board_image(spec)
    output.parent.mkdir(parents=True, exist_ok=True)
    ok, encoded = cv2.imencode(".png", image, [cv2.IMWRITE_PNG_COMPRESSION, 1])
    if not ok:
        raise OSError(f"画像を保存できませんでした: {output}")
    _write_png_with_phys(output, memoryview(encoded), spec.dpi)
    return image
