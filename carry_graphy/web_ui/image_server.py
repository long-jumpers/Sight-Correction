"""Local ephemeral HTTP/1.1 image & static frontend server for PyWebView."""

from __future__ import annotations

import errno
import mimetypes
import os
import secrets
import threading
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import TYPE_CHECKING, Tuple
from urllib.parse import parse_qs, unquote, urlparse

if TYPE_CHECKING:
    import numpy as np

# Default LRU RAM ceiling for encoded in-memory images (128 MB)
DEFAULT_MAX_CACHE_BYTES = 128 * 1024 * 1024
_DISCONNECT_WINERRORS = {10053, 10054}

_MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
}


def _guess_mime(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in _MIME_OVERRIDES:
        return _MIME_OVERRIDES[ext]
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


def _is_client_disconnect(exc: BaseException) -> bool:
    if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
        return True
    if isinstance(exc, OSError):
        if getattr(exc, "winerror", None) in _DISCONNECT_WINERRORS:
            return True
        if exc.errno in (errno.EPIPE, errno.ECONNRESET, errno.ECONNABORTED):
            return True
    return False


class ImageServer:
    """Serves encoded images (LRU RAM-capped, PNG level 1) and static UI assets over HTTP/1.1 Keep-Alive."""

    def __init__(
        self,
        *,
        static_dir: Path | str | None = None,
        max_cache_bytes: int = DEFAULT_MAX_CACHE_BYTES,
    ) -> None:
        self._token = secrets.token_urlsafe(16)
        self._lock = threading.Lock()
        self._images: OrderedDict[str, Tuple[bytes, str, int]] = OrderedDict()
        self._cache_bytes = 0
        self._max_cache_bytes = max(4 * 1024 * 1024, int(max_cache_bytes))
        self._static_dir: Path | None = Path(static_dir).resolve() if static_dir else None
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._port = 0

    @property
    def port(self) -> int:
        return self._port

    @property
    def token(self) -> str:
        return self._token

    def set_static_dir(self, static_dir: Path | str | None) -> None:
        self._static_dir = Path(static_dir).resolve() if static_dir else None

    def base_url(self) -> str:
        port = self.start()
        return f"http://127.0.0.1:{port}"

    def start(self) -> int:
        if self._server is not None:
            return self._port

        parent = self

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def _safe_write(self, data: bytes) -> None:
                try:
                    self.wfile.write(data)
                except OSError as exc:
                    if not _is_client_disconnect(exc):
                        raise

            def _send_bytes(
                self,
                status: int,
                body: bytes,
                content_type: str,
                cache_control: str,
                *,
                cors: bool = False,
                head_only: bool = False,
                etag: str | None = None,
            ) -> None:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", cache_control)
                self.send_header("Connection", "keep-alive")
                if etag:
                    self.send_header("ETag", etag)
                if cors:
                    self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                if not head_only and body:
                    self._safe_write(body)

            def _handle_image(self, parsed_path: str, query_str: str, *, head_only: bool) -> None:
                query = parse_qs(query_str)
                if query.get("token", [""])[0] != parent._token:
                    self.send_error(403)
                    return
                name = unquote(parsed_path[len("/img/"):])
                data = parent.get_encoded(name)
                if data is None:
                    self.send_error(404)
                    return
                raw_bytes, mime = data
                self._send_bytes(
                    200,
                    raw_bytes,
                    mime,
                    "no-store",
                    cors=True,
                    head_only=head_only,
                )

            def _handle_static(self, parsed_path: str, *, head_only: bool) -> bool:
                static_root = parent._static_dir
                if static_root is None or not static_root.is_dir():
                    return False

                rel = unquote(parsed_path).lstrip("/")
                if not rel:
                    rel = "index.html"
                candidate = (static_root / rel).resolve()
                try:
                    candidate.relative_to(static_root)
                except ValueError:
                    self.send_error(403)
                    return True

                if not candidate.is_file():
                    # SPA fallback for extension-less routes
                    if "." not in Path(rel).name:
                        index_file = static_root / "index.html"
                        if index_file.is_file():
                            candidate = index_file
                        else:
                            return False
                    else:
                        return False

                try:
                    stat = candidate.stat()
                    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
                    if self.headers.get("If-None-Match") == etag:
                        self.send_response(304)
                        self.send_header("ETag", etag)
                        self.send_header("Connection", "keep-alive")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return True
                    body = candidate.read_bytes()
                except OSError:
                    self.send_error(404)
                    return True

                is_hashed_asset = rel.startswith("assets/")
                cache_control = "public, max-age=31536000, immutable" if is_hashed_asset else "no-cache"
                self._send_bytes(
                    200,
                    body,
                    _guess_mime(candidate),
                    cache_control,
                    cors=False,
                    head_only=head_only,
                    etag=etag,
                )
                return True

            def _dispatch(self, *, head_only: bool) -> None:
                parsed = urlparse(self.path)
                try:
                    if parsed.path.startswith("/img/"):
                        self._handle_image(parsed.path, parsed.query, head_only=head_only)
                        return
                    if self._handle_static(parsed.path, head_only=head_only):
                        return
                    self.send_error(404)
                except OSError as exc:
                    if not _is_client_disconnect(exc):
                        raise

            def do_GET(self) -> None:  # noqa: N802
                self._dispatch(head_only=False)

            def do_HEAD(self) -> None:  # noqa: N802
                self._dispatch(head_only=True)

            def log_message(self, format: str, *args: object) -> None:
                return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.daemon_threads = True
        self._port = int(self._server.server_address[1])
        self._thread = threading.Thread(
            target=self._server.serve_forever, daemon=True, name="CarryGraphyImageServer"
        )
        self._thread.start()
        return self._port

    def _evict_locked(self) -> None:
        while self._cache_bytes > self._max_cache_bytes and len(self._images) > 1:
            _, evicted = self._images.popitem(last=False)
            self._cache_bytes -= len(evicted[0])

    def set_image(
        self,
        name: str,
        bgr_image: np.ndarray,
        *,
        ext: str = ".png",
        png_compression: int = 1,
    ) -> str:
        import cv2

        port = self.start()
        ext_lower = ext.lower()
        params: list[int] = []
        if ext_lower == ".png":
            params = [cv2.IMWRITE_PNG_COMPRESSION, max(0, min(9, int(png_compression)))]
        elif ext_lower in {".jpg", ".jpeg"}:
            params = [cv2.IMWRITE_JPEG_QUALITY, 92]
        ok, encoded = cv2.imencode(ext, bgr_image, params)
        if not ok:
            raise RuntimeError(f"画像のエンコードに失敗しました: {name}")
        raw_bytes = encoded.tobytes()
        mime = "image/jpeg" if ext_lower in {".jpg", ".jpeg"} else "image/png"
        with self._lock:
            prev = self._images.pop(name, None)
            if prev is not None:
                self._cache_bytes -= len(prev[0])
                rev = prev[2] + 1
            else:
                rev = 1
            self._images[name] = (raw_bytes, mime, rev)
            self._cache_bytes += len(raw_bytes)
            self._evict_locked()
        return f"http://127.0.0.1:{port}/img/{name}?token={self._token}&v={rev}"

    def set_encoded_bytes(self, name: str, raw_bytes: bytes, mime: str = "image/png") -> str:
        port = self.start()
        with self._lock:
            prev = self._images.pop(name, None)
            if prev is not None:
                self._cache_bytes -= len(prev[0])
                rev = prev[2] + 1
            else:
                rev = 1
            self._images[name] = (raw_bytes, mime, rev)
            self._cache_bytes += len(raw_bytes)
            self._evict_locked()
        return f"http://127.0.0.1:{port}/img/{name}?token={self._token}&v={rev}"

    def get_image_url_if_cached(self, name: str) -> str | None:
        if self._server is None:
            return None
        with self._lock:
            entry = self._images.get(name)
            if entry is None:
                return None
            self._images.move_to_end(name)
            rev = entry[2]
        return f"http://127.0.0.1:{self._port}/img/{name}?token={self._token}&v={rev}"

    def get_encoded(self, name: str) -> Tuple[bytes, str] | None:
        with self._lock:
            entry = self._images.get(name)
            if entry is None:
                return None
            self._images.move_to_end(name)
            return entry[0], entry[1]

    def cache_size_bytes(self) -> int:
        with self._lock:
            return self._cache_bytes

    def clear_images(self) -> None:
        with self._lock:
            self._images.clear()
            self._cache_bytes = 0

    def stop(self) -> None:
        server = self._server
        self._server = None
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:
                pass
