"""Local ephemeral HTTP image server for PyWebView."""

from __future__ import annotations

import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import TYPE_CHECKING, Dict, Tuple
from urllib.parse import parse_qs, urlparse

if TYPE_CHECKING:
    import numpy as np


class ImageServer:
    """Serves encoded images from memory over 127.0.0.1 with a random session token."""

    def __init__(self) -> None:
        self._token = secrets.token_urlsafe(16)
        self._lock = threading.Lock()
        self._images: Dict[str, Tuple[bytes, str, int]] = {}
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._port = 0

    def start(self) -> int:
        if self._server is not None:
            return self._port

        parent = self

        class _Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if not parsed.path.startswith("/img/"):
                    self.send_error(404)
                    return
                query = parse_qs(parsed.query)
                if query.get("token", [""])[0] != parent._token:
                    self.send_error(403)
                    return
                name = parsed.path[len("/img/"):]
                data = parent.get_encoded(name)
                if data is None:
                    self.send_error(404)
                    return
                raw_bytes, mime = data
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(raw_bytes)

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

    def set_image(self, name: str, bgr_image: np.ndarray, *, ext: str = ".png") -> str:
        import cv2

        port = self.start()
        ok, encoded = cv2.imencode(ext, bgr_image)
        if not ok:
            raise RuntimeError(f"画像のエンコードに失敗しました: {name}")
        mime = "image/jpeg" if ext.lower() in {".jpg", ".jpeg"} else "image/png"
        with self._lock:
            prev = self._images.get(name)
            rev = (prev[2] + 1) if prev is not None else 1
            self._images[name] = (encoded.tobytes(), mime, rev)
        return f"http://127.0.0.1:{port}/img/{name}?token={self._token}&v={rev}"

    def get_encoded(self, name: str) -> Tuple[bytes, str] | None:
        with self._lock:
            entry = self._images.get(name)
            if entry is None:
                return None
            return entry[0], entry[1]

    def stop(self) -> None:
        server = self._server
        self._server = None
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:
                pass
