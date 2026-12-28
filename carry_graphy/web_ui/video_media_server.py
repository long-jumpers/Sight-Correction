"""Local HTTP server for Range video streaming, live push frame stream, and RAM cache API."""

from __future__ import annotations

import json
import mimetypes
import queue
import re
import struct
import subprocess
import tempfile
import threading
import uuid
from fractions import Fraction
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .ffmpeg_locator import ensure_ffmpeg_paths
from .video_frame_cache import (
    DEFAULT_SCRUB_JPEG_QSCALE,
    DEFAULT_SCRUB_MAX_DIM,
    FrameCache,
)

_CREATION_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)

_MIME_OVERRIDES = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
}

_IGNORED_SOCKET_ERRORS = (
    BrokenPipeError,
    ConnectionAbortedError,
    ConnectionResetError,
    TimeoutError,
)


def _parse_fps(rate_str: str | None) -> tuple[float, str]:
    if not rate_str or rate_str == "0/0":
        return 30.0, "30"
    try:
        frac = Fraction(rate_str)
        if frac <= 0:
            return 30.0, "30"
        return float(frac), f"{frac.numerator}/{frac.denominator}"
    except (ValueError, ZeroDivisionError):
        return 30.0, "30"


def probe_video_metadata(file_path: str) -> dict[str, Any]:
    """Inspect video metadata using ffprobe, with PyAV / OpenCV fallback."""
    path = Path(file_path)
    if not path.is_file():
        raise FileNotFoundError(f"動画ファイルが見つかりません: {file_path}")

    resolved = path.resolve()
    file_size = resolved.stat().st_size

    # 1. Primary: ffprobe (most accurate for GoPro / high-fps MP4)
    try:
        _, ffprobe_path = ensure_ffmpeg_paths()
        cmd = [
            ffprobe_path,
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(resolved),
        ]
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=_CREATION_FLAGS,
            check=False,
            timeout=10.0,
        )
        if proc.returncode == 0 and proc.stdout:
            data = json.loads(proc.stdout)
            streams = data.get("streams", [])
            fmt = data.get("format", {})
            video_stream = next(
                (s for s in streams if s.get("codec_type") == "video"), None
            )
            if video_stream is not None:
                audio_stream = next(
                    (s for s in streams if s.get("codec_type") == "audio"), None
                )
                has_audio = audio_stream is not None
                audio_codec = (
                    str(audio_stream.get("codec_name") or "").strip().lower()
                    if audio_stream is not None
                    else ""
                )

                raw_rate = video_stream.get("r_frame_rate")
                if not raw_rate or raw_rate == "0/0":
                    raw_rate = video_stream.get("avg_frame_rate")
                fps, fps_str = _parse_fps(raw_rate)

                duration = 0.0
                for cand in (video_stream.get("duration"), fmt.get("duration")):
                    if cand is not None:
                        try:
                            val = float(cand)
                            if val > 0:
                                duration = val
                                break
                        except (TypeError, ValueError):
                            pass

                total_frames = 0
                nb_frames = video_stream.get("nb_frames")
                if nb_frames is not None:
                    try:
                        total_frames = int(nb_frames)
                    except (TypeError, ValueError):
                        total_frames = 0

                if total_frames <= 0 and duration > 0:
                    total_frames = max(1, round(duration * fps))
                elif duration <= 0 and total_frames > 0:
                    duration = total_frames / fps

                return {
                    "file_path": str(resolved),
                    "file_name": resolved.name,
                    "file_size": file_size,
                    "width": int(video_stream.get("width") or 0),
                    "height": int(video_stream.get("height") or 0),
                    "fps": fps,
                    "fps_str": fps_str,
                    "duration": duration,
                    "total_frames": max(1, total_frames),
                    "codec_name": str(video_stream.get("codec_name") or ""),
                    "has_audio": has_audio,
                    "audio_codec": audio_codec,
                }
    except Exception:
        pass

    # 2. Fallback: PyAV
    try:
        import av  # type: ignore[import-not-found]

        container = av.open(str(resolved))
        try:
            stream = container.streams.video[0]
            rate = stream.average_rate or stream.base_rate
            if rate is not None and float(rate) > 0:
                fps = float(rate)
                fps_str = f"{rate.numerator}/{rate.denominator}"
            else:
                fps, fps_str = 30.0, "30"
            duration = (
                float(stream.duration * stream.time_base)
                if stream.duration and stream.time_base
                else (float(container.duration) / 1_000_000.0 if container.duration else 0.0)
            )
            total_frames = int(stream.frames or 0)
            if total_frames <= 0 and duration > 0:
                total_frames = max(1, round(duration * fps))
            elif duration <= 0 and total_frames > 0:
                duration = total_frames / fps
            audio_streams = list(container.streams.audio)
            has_audio = len(audio_streams) > 0
            audio_codec = (
                str(audio_streams[0].codec_context.name or "").strip().lower()
                if has_audio
                else ""
            )
            return {
                "file_path": str(resolved),
                "file_name": resolved.name,
                "file_size": file_size,
                "width": int(stream.codec_context.width or 0),
                "height": int(stream.codec_context.height or 0),
                "fps": fps,
                "fps_str": fps_str,
                "duration": duration,
                "total_frames": max(1, total_frames),
                "codec_name": str(stream.codec_context.name or ""),
                "has_audio": has_audio,
                "audio_codec": audio_codec,
            }
        finally:
            container.close()
    except Exception:
        pass

    # 3. Final fallback: OpenCV
    import cv2

    cap = cv2.VideoCapture(str(resolved))
    if not cap.isOpened():
        raise RuntimeError(f"動画を開けませんでした: {resolved}")
    try:
        fps_val = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        fps = fps_val if fps_val > 0 else 30.0
        frac = Fraction(fps).limit_denominator(1_000_000)
        fps_str = f"{frac.numerator}/{frac.denominator}"
        total_frames = max(1, int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 1))
        width = max(0, int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0))
        height = max(0, int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0))
        duration = total_frames / fps if fps > 0 else 0.0
        return {
            "file_path": str(resolved),
            "file_name": resolved.name,
            "file_size": file_size,
            "width": width,
            "height": height,
            "fps": fps,
            "fps_str": fps_str,
            "duration": duration,
            "total_frames": total_frames,
            "codec_name": "",
            "has_audio": False,
            "audio_codec": "",
        }
    finally:
        cap.release()


class _QuietThreadingHTTPServer(ThreadingHTTPServer):
    """ThreadingHTTPServer that suppresses normal browser keep-alive disconnects."""

    daemon_threads = True

    def handle_error(self, request: object, client_address: object) -> None:
        import sys

        _, exc, _ = sys.exc_info()
        if isinstance(exc, _IGNORED_SOCKET_ERRORS):
            return
        if isinstance(exc, OSError) and getattr(exc, "winerror", None) in (
            10053,
            10054,
            10038,
        ):
            return
        super().handle_error(request, client_address)


class VideoMediaServer:
    """Daemon ThreadingHTTPServer supporting HTTP Range video and high-quality RAM frame push."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._register_lock = threading.Lock()
        self._tokens: dict[str, Path] = {}
        self._frame_caches: dict[str, FrameCache] = {}
        self._audio_data: dict[str, tuple[bytes, str]] = {}
        self._audio_events: dict[str, threading.Event] = {}
        self._active_signature: tuple[str, int, int] | None = None
        self._active_token: str | None = None
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._port: int = 0

    def start(self) -> int:
        if self._server is not None:
            return self._port

        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            timeout = 10.0

            def log_message(self, format: str, *args: object) -> None:
                return

            def send_error(
                self, code: int, message: str | None = None, explain: str | None = None
            ) -> None:
                body = (message or HTTPStatus(code).phrase).encode("utf-8", errors="replace")
                self.send_response(code, message)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                if self.command != "HEAD":
                    try:
                        self.wfile.write(body)
                    except (_IGNORED_SOCKET_ERRORS, OSError):
                        pass

            def handle(self) -> None:
                try:
                    super().handle()
                except _IGNORED_SOCKET_ERRORS:
                    return
                except OSError as exc:
                    if getattr(exc, "winerror", None) in (10053, 10054, 10038):
                        return
                    raise

            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if parsed.path == "/health":
                    _send_bytes(self, "text/plain", b"ok")
                    return

                params = parse_qs(parsed.query)
                token = (params.get("token") or [""])[0]
                file_path = parent.get_path(token)
                if file_path is None or not file_path.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND, "Video token not found")
                    return

                if parsed.path == "/video":
                    parent._serve_video(self, file_path)
                    return

                if parsed.path == "/audio":
                    parent._serve_audio(self, token)
                    return

                if parsed.path == "/stream":
                    parent._serve_stream(self, token)
                    return

                if parsed.path == "/frame":
                    frame_str = (params.get("frame") or ["0"])[0]
                    try:
                        frame_idx = max(0, int(frame_str))
                    except ValueError:
                        frame_idx = 0
                    parent._serve_frame(self, token, frame_idx)
                    return

                if parsed.path == "/prefetch":
                    center_str = (params.get("center") or ["0"])[0]
                    dir_str = (params.get("dir") or ["1"])[0]
                    stride_str = (params.get("stride") or ["1"])[0]
                    dragging_str = (params.get("dragging") or ["0"])[0]
                    try:
                        center = max(0, int(center_str))
                    except ValueError:
                        center = 0
                    try:
                        direction = -1 if int(dir_str) < 0 else 1
                    except ValueError:
                        direction = 1
                    try:
                        stride = max(1, min(120, abs(int(stride_str)) or 1))
                    except ValueError:
                        stride = 1
                    is_dragging = dragging_str in ("1", "true")
                    parent._serve_prefetch(
                        self, token, center, direction, stride, is_dragging
                    )
                    return

                if parsed.path == "/fine":
                    frame_str = (params.get("frame") or ["0"])[0]
                    dir_str = (params.get("dir") or ["1"])[0]
                    try:
                        frame_idx = max(0, int(frame_str))
                    except ValueError:
                        frame_idx = 0
                    try:
                        direction = -1 if int(dir_str) < 0 else 1
                    except ValueError:
                        direction = 1
                    parent._serve_fine(self, token, frame_idx, direction)
                    return

                if parsed.path == "/frames_batch":
                    start_str = (params.get("start") or ["0"])[0]
                    count_str = (params.get("count") or ["120"])[0]
                    try:
                        start_frame = max(0, int(start_str))
                    except ValueError:
                        start_frame = 0
                    try:
                        count = max(1, min(1500, int(count_str)))
                    except ValueError:
                        count = 120
                    parent._serve_frames_batch(self, token, start_frame, count)
                    return

                if parsed.path == "/frames_stride":
                    start_str = (params.get("start") or ["0"])[0]
                    step_str = (params.get("step") or ["1"])[0]
                    count_str = (params.get("count") or ["60"])[0]
                    try:
                        start_frame = max(0, int(start_str))
                    except ValueError:
                        start_frame = 0
                    try:
                        step = int(step_str)
                        if step == 0:
                            step = 1
                    except ValueError:
                        step = 1
                    try:
                        count = max(1, min(200, int(count_str)))
                    except ValueError:
                        count = 60
                    parent._serve_frames_stride(
                        self, token, start_frame, step, count
                    )
                    return

                if parsed.path == "/drag_map":
                    parent._serve_drag_map(self, token)
                    return

                if parsed.path == "/cache_stats":
                    parent._serve_cache_stats(self, token)
                    return

                self.send_error(HTTPStatus.NOT_FOUND, "Unknown endpoint")

            def do_HEAD(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if parsed.path not in ("/video", "/audio"):
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                params = parse_qs(parsed.query)
                token = (params.get("token") or [""])[0]
                if parsed.path == "/audio":
                    audio = parent._wait_for_audio(token, timeout=8.0)
                    if audio is None:
                        self.send_error(HTTPStatus.NOT_FOUND)
                        return
                    data, ctype = audio
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    return
                file_path = parent.get_path(token)
                if file_path is None or not file_path.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                size = file_path.stat().st_size
                ctype = _guess_mime(file_path)
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(size))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()

        self._server = _QuietThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._port = int(self._server.server_address[1])
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            daemon=True,
            name="CarryGraphyVideoMediaServer",
        )
        self._thread.start()
        return self._port

    @property
    def base_url(self) -> str:
        port = self.start()
        return f"http://127.0.0.1:{port}"

    def register_video(
        self,
        file_path: str,
        total_frames: int = 1,
        fps: float = 30.0,
        fps_str: str | None = None,
        width: int = 0,
        height: int = 0,
        codec_name: str = "",
        has_audio: bool = False,
        audio_codec: str = "",
    ) -> str:
        """Register video and start prefetching; reuses active cache for the same unchanged file."""
        self.start()
        path_obj = Path(file_path).resolve()
        stat = path_obj.stat()
        sig = (str(path_obj).lower(), int(stat.st_mtime_ns), int(stat.st_size))

        with self._register_lock:
            with self._lock:
                if (
                    self._active_signature == sig
                    and self._active_token is not None
                    and self._active_token in self._frame_caches
                ):
                    return self._active_token

            token = uuid.uuid4().hex
            cache = FrameCache(
                max_dim=DEFAULT_SCRUB_MAX_DIM,
                jpeg_qscale=DEFAULT_SCRUB_JPEG_QSCALE,
                auto_start=True,
            )
            cache.open(
                path_obj,
                total_frames=max(1, total_frames),
                fps=fps,
                fps_str=fps_str,
                width=width,
                height=height,
                codec_name=codec_name,
            )

            old_caches: list[FrameCache] = []
            old_events: list[threading.Event] = []
            audio_event: threading.Event | None = None
            if has_audio:
                audio_event = threading.Event()
            with self._lock:
                old_caches = list(self._frame_caches.values())
                old_events = list(self._audio_events.values())
                self._frame_caches.clear()
                self._tokens.clear()
                self._audio_data.clear()
                self._audio_events.clear()
                self._tokens[token] = path_obj
                self._frame_caches[token] = cache
                if audio_event is not None:
                    self._audio_events[token] = audio_event
                self._active_signature = sig
                self._active_token = token

            for ev in old_events:
                ev.set()
            for old_cache in old_caches:
                old_cache.close()

            if audio_event is not None:
                threading.Thread(
                    target=self._extract_audio_worker,
                    args=(token, path_obj, audio_codec, audio_event),
                    daemon=True,
                    name="CarryGraphyAudioExtract",
                ).start()
            return token

    def _extract_audio_worker(
        self,
        token: str,
        file_path: Path,
        audio_codec: str,
        done_event: threading.Event,
    ) -> None:
        tmp_path: Path | None = None
        try:
            ffmpeg_path, _ = ensure_ffmpeg_paths()
            fd, tmp_name = tempfile.mkstemp(prefix="sc_audio_", suffix=".m4a")
            import os

            os.close(fd)
            tmp_path = Path(tmp_name)

            codec = (audio_codec or "").strip().lower()
            commands: list[list[str]] = []
            if codec in ("aac", "mp3", "opus"):
                commands.append(
                    [
                        ffmpeg_path,
                        "-y",
                        "-nostdin",
                        "-loglevel",
                        "error",
                        "-i",
                        str(file_path),
                        "-vn",
                        "-sn",
                        "-dn",
                        "-c:a",
                        "copy",
                        "-movflags",
                        "+faststart",
                        str(tmp_path),
                    ]
                )
            commands.append(
                [
                    ffmpeg_path,
                    "-y",
                    "-nostdin",
                    "-loglevel",
                    "error",
                    "-i",
                    str(file_path),
                    "-vn",
                    "-sn",
                    "-dn",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-movflags",
                    "+faststart",
                    str(tmp_path),
                ]
            )

            extracted: bytes | None = None
            for cmd in commands:
                proc = subprocess.run(
                    cmd,
                    capture_output=True,
                    creationflags=_CREATION_FLAGS,
                    timeout=30.0,
                    check=False,
                )
                if proc.returncode == 0 and tmp_path.is_file() and tmp_path.stat().st_size > 0:
                    extracted = tmp_path.read_bytes()
                    break

            if extracted:
                with self._lock:
                    if token in self._tokens:
                        self._audio_data[token] = (extracted, "audio/mp4")
        except Exception:
            pass
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except Exception:
                    pass
            done_event.set()

    def _wait_for_audio(
        self, token: str, timeout: float = 8.0
    ) -> tuple[bytes, str] | None:
        with self._lock:
            hit = self._audio_data.get(token)
            if hit is not None:
                return hit
            ev = self._audio_events.get(token)
        if ev is not None:
            ev.wait(timeout=timeout)
        with self._lock:
            return self._audio_data.get(token)

    def get_session_urls(self, token: str) -> dict[str, str]:
        base = self.base_url
        return {
            "video_url": f"{base}/video?token={token}",
            "audio_url": f"{base}/audio?token={token}",
            "stream_url": f"{base}/stream?token={token}",
            "frame_url_template": f"{base}/frame?token={token}&frame={{frame}}",
            "prefetch_url_template": f"{base}/prefetch?token={token}&center={{center}}",
            "fine_url_template": f"{base}/fine?token={token}&frame={{frame}}",
            "batch_url_template": (
                f"{base}/frames_batch?token={token}&start={{start}}&count={{count}}"
            ),
            "stride_url_template": (
                f"{base}/frames_stride?token={token}&start={{start}}&step={{step}}&count={{count}}"
            ),
            "drag_map_url": f"{base}/drag_map?token={token}",
            "stats_url_template": f"{base}/cache_stats?token={token}",
        }

    def get_path(self, token: str) -> Path | None:
        with self._lock:
            return self._tokens.get(token)

    def get_cache(self, token: str) -> FrameCache | None:
        with self._lock:
            return self._frame_caches.get(token)

    def pause_all(self) -> None:
        with self._lock:
            caches = list(self._frame_caches.values())
        for cache in caches:
            cache.pause()

    def resume_all(self) -> None:
        with self._lock:
            caches = list(self._frame_caches.values())
        for cache in caches:
            cache.resume()

    def stop(self) -> None:
        with self._lock:
            caches = list(self._frame_caches.values())
            events = list(self._audio_events.values())
            self._frame_caches.clear()
            self._tokens.clear()
            self._audio_data.clear()
            self._audio_events.clear()
            self._active_signature = None
            self._active_token = None
            server = self._server
            self._server = None
        for ev in events:
            ev.set()
        for cache in caches:
            cache.close()
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:
                pass

    def _serve_audio(self, handler: BaseHTTPRequestHandler, token: str) -> None:
        audio = self._wait_for_audio(token, timeout=8.0)
        if audio is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Audio not available")
            return
        data, content_type = audio
        total_size = len(data)
        range_header = handler.headers.get("Range")

        start = 0
        end = total_size - 1
        status = HTTPStatus.OK

        if range_header:
            match = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if match:
                start_str, end_str = match.groups()
                if start_str == "" and end_str != "":
                    suffix_len = int(end_str)
                    start = max(0, total_size - suffix_len)
                    end = total_size - 1
                else:
                    start = int(start_str) if start_str else 0
                    end = int(end_str) if end_str else total_size - 1

                if start >= total_size or end < start:
                    handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    handler.send_header("Content-Range", f"bytes */{total_size}")
                    handler.send_header("Content-Length", "0")
                    handler.end_headers()
                    return
                end = min(end, total_size - 1)
                status = HTTPStatus.PARTIAL_CONTENT

        length = max(0, end - start + 1)
        handler.send_response(status)
        handler.send_header("Content-Type", content_type)
        handler.send_header("Accept-Ranges", "bytes")
        handler.send_header("Content-Length", str(length))
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Access-Control-Allow-Origin", "*")
        if status == HTTPStatus.PARTIAL_CONTENT:
            handler.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
        handler.end_headers()
        if length == 0:
            return
        try:
            handler.wfile.write(data[start : end + 1])
        except (_IGNORED_SOCKET_ERRORS, OSError):
            return

    def _serve_video(self, handler: BaseHTTPRequestHandler, file_path: Path) -> None:
        file_size = file_path.stat().st_size
        content_type = _guess_mime(file_path)
        range_header = handler.headers.get("Range")

        start = 0
        end = file_size - 1
        status = HTTPStatus.OK

        if range_header:
            match = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
            if match:
                start_str, end_str = match.groups()
                if start_str == "" and end_str != "":
                    suffix_len = int(end_str)
                    start = max(0, file_size - suffix_len)
                    end = file_size - 1
                else:
                    start = int(start_str) if start_str else 0
                    end = int(end_str) if end_str else file_size - 1

                if start >= file_size or end < start:
                    handler.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    handler.send_header("Content-Range", f"bytes */{file_size}")
                    handler.send_header("Content-Length", "0")
                    handler.end_headers()
                    return
                end = min(end, file_size - 1)
                status = HTTPStatus.PARTIAL_CONTENT

        length = max(0, end - start + 1)
        handler.send_response(status)
        handler.send_header("Content-Type", content_type)
        handler.send_header("Accept-Ranges", "bytes")
        handler.send_header("Content-Length", str(length))
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Access-Control-Allow-Origin", "*")
        if status == HTTPStatus.PARTIAL_CONTENT:
            handler.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        handler.end_headers()

        if length == 0:
            return

        chunk_size = 256 * 1024
        remaining = length
        try:
            with open(file_path, "rb") as fp:
                fp.seek(start)
                while remaining > 0:
                    data = fp.read(min(chunk_size, remaining))
                    if not data:
                        break
                    handler.wfile.write(data)
                    remaining -= len(data)
        except _IGNORED_SOCKET_ERRORS:
            return

    def _serve_stream(self, handler: BaseHTTPRequestHandler, token: str) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return

        sub_q = cache.subscribe()
        handler.send_response(HTTPStatus.OK)
        handler.send_header("Content-Type", "application/octet-stream")
        handler.send_header("Transfer-Encoding", "chunked")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.send_header("X-Accel-Buffering", "no")
        handler.end_headers()

        def write_chunk(payload: bytes) -> None:
            header = f"{len(payload):x}\r\n".encode("ascii")
            handler.wfile.write(header)
            handler.wfile.write(payload)
            handler.wfile.write(b"\r\n")
            handler.wfile.flush()

        heartbeat = struct.pack("<IIB", 0xFFFFFFFF, 0, 0)
        try:
            for idx, jpg, kind in cache.get_initial_burst(120):
                pkt = struct.pack("<IIB", idx, len(jpg), kind) + jpg
                write_chunk(pkt)

            while True:
                try:
                    item = sub_q.get(timeout=2.0)
                except queue.Empty:
                    write_chunk(heartbeat)
                    continue
                if item is None:
                    handler.wfile.write(b"0\r\n\r\n")
                    handler.wfile.flush()
                    return
                idx, jpg, kind = item
                pkt = struct.pack("<IIB", idx, len(jpg), kind) + jpg
                write_chunk(pkt)
        except (*_IGNORED_SOCKET_ERRORS, OSError):
            return
        finally:
            cache.unsubscribe(sub_q)

    def _serve_frame(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
        frame_idx: int,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        jpg_bytes = cache.get_frame(frame_idx)
        if jpg_bytes is not None:
            _send_bytes(handler, "image/jpeg", jpg_bytes)
            return
        handler.send_response(HTTPStatus.NO_CONTENT)
        handler.send_header("Content-Length", "0")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.end_headers()

    def _serve_prefetch(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
        center: int,
        direction: int,
        stride: int,
        is_dragging: bool,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        stats = cache.request_motion(
            center, direction=direction, stride=stride, is_dragging=is_dragging
        )
        _send_bytes(handler, "application/json", json.dumps(stats).encode("utf-8"))

    def _serve_fine(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
        frame_idx: int,
        direction: int = 1,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        cache.request_fine(frame_idx, direction=direction)
        _send_bytes(handler, "application/json", b'{"ok":true}')

    def _serve_frames_batch(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
        start_frame: int,
        count: int,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        _send_bytes(
            handler,
            "application/octet-stream",
            _pack_items(cache.get_cached_batch(start_frame, count)),
        )

    def _serve_frames_stride(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
        start_frame: int,
        step: int,
        count: int,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        _send_bytes(
            handler,
            "application/octet-stream",
            _pack_items(cache.get_cached_stride(start_frame, step, count)),
        )

    def _serve_drag_map(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        _send_bytes(
            handler,
            "application/octet-stream",
            _pack_items(cache.get_drag_map()),
        )

    def _serve_cache_stats(
        self,
        handler: BaseHTTPRequestHandler,
        token: str,
    ) -> None:
        cache = self.get_cache(token)
        if cache is None:
            handler.send_error(HTTPStatus.NOT_FOUND, "Cache not found")
            return
        body = json.dumps(cache.get_stats()).encode("utf-8")
        _send_bytes(handler, "application/json", body)


def _pack_items(items: list[tuple[int, bytes]]) -> bytes:
    chunks = [struct.pack("<I", len(items))]
    for idx, data in items:
        chunks.append(struct.pack("<II", idx, len(data)))
        chunks.append(data)
    return b"".join(chunks)


def _send_bytes(
    handler: BaseHTTPRequestHandler, content_type: str, data: bytes
) -> None:
    handler.send_response(HTTPStatus.OK)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.end_headers()
    try:
        handler.wfile.write(data)
    except (_IGNORED_SOCKET_ERRORS, OSError):
        return


def _guess_mime(file_path: Path) -> str:
    ext = file_path.suffix.lower()
    if ext in _MIME_OVERRIDES:
        return _MIME_OVERRIDES[ext]
    guessed, _ = mimetypes.guess_type(str(file_path))
    return guessed or "application/octet-stream"
