"""HTTP / SSE client for communicating with the Google Colab FastAPI worker."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

import requests


class ColabCancelledError(Exception):
    """Raised when a remote Colab transfer or execution is cancelled locally."""


def normalize_server_url(server_url: str) -> str:
    """Validate and normalize Colab server base URL (without trailing slash)."""
    raw = str(server_url or "").strip().rstrip("/")
    if not raw:
        raise ValueError("Colab サーバー URL が空です。")
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"無効な URL 形式です（http:// または https:// で始めてください）: {server_url}")
    if parsed.scheme == "http" and (parsed.hostname or "").lower().endswith(".trycloudflare.com"):
        raw = "https://" + raw[len("http://"):]
    return raw


def compute_file_sha256(
    file_path: Path,
    cancel_event: threading.Event | None = None,
    chunk_size: int = 1024 * 1024,
) -> str:
    """Stream SHA-256 hex digest of a local video file with optional cooperative cancellation."""
    hasher = hashlib.sha256()
    with Path(file_path).open("rb") as fh:
        while True:
            if cancel_event is not None and cancel_event.is_set():
                raise ColabCancelledError("SHA-256 計算中に中断されました。")
            block = fh.read(chunk_size)
            if not block:
                break
            hasher.update(block)
    return hasher.hexdigest().lower()


class ColabClient:
    """Synchronous REST + SSE client for Google Colab calibration worker endpoints."""

    def __init__(
        self,
        server_url: str,
        api_token: str,
        *,
        session: Any | None = None,
    ) -> None:
        self.base_url = normalize_server_url(server_url)
        self.api_token = str(api_token or "").strip()
        self._session = session if session is not None else requests.Session()

    def _headers(self) -> dict[str, str]:
        if not self.api_token:
            raise ValueError("API トークンが設定されていません。")
        return {"Authorization": f"Bearer {self.api_token}"}

    def _url(self, path: str) -> str:
        return f"{self.base_url}{path}"

    @staticmethod
    def _raise_for_status(resp: Any) -> None:
        status_code = getattr(resp, "status_code", 200)
        if status_code < 400:
            return
        detail = ""
        try:
            payload = resp.json()
            if isinstance(payload, dict) and payload.get("detail"):
                detail = str(payload["detail"])
        except Exception:
            pass
        try:
            resp.raise_for_status()
        except requests.HTTPError as exc:
            if status_code in (401, 403):
                msg = f"HTTP {status_code}: {detail or exc}（URL または API トークンを確認してください）"
                raise requests.HTTPError(msg, response=getattr(exc, "response", resp)) from exc
            if detail:
                raise requests.HTTPError(f"HTTP {status_code}: {detail}", response=getattr(exc, "response", resp)) from exc
            raise

    def check_health(self, timeout: float = 10.0) -> dict[str, Any]:
        started = time.perf_counter()
        resp = self._session.get(self._url("/health"), headers=self._headers(), timeout=timeout)
        self._raise_for_status(resp)
        data = dict(resp.json())
        data["latency_ms"] = round((time.perf_counter() - started) * 1000.0, 1)
        return data

    def ensure_video_uploaded(
        self,
        video_path: Path,
        *,
        cancel_event: threading.Event | None = None,
        progress_cb: Callable[[dict[str, object]], None] | None = None,
        log_cb: Callable[[str], None] | None = None,
        chunk_size: int = 8 * 1024 * 1024,
    ) -> tuple[str, bool]:
        """Ensure video exists on Colab by SHA-256 check, uploading chunks only if absent."""
        vpath = Path(video_path)
        size = vpath.stat().st_size
        if progress_cb:
            progress_cb({"stage": "upload", "overall": 0, "detail": "動画ハッシュを確認中...", "indeterminate": True})
        sha256 = compute_file_sha256(vpath, cancel_event=cancel_event)

        check_resp = self._session.post(
            self._url("/videos/check"),
            headers=self._headers(),
            json={"sha256": sha256, "filename": vpath.name, "size": size},
            timeout=20.0,
        )
        self._raise_for_status(check_resp)
        if bool(check_resp.json().get("exists")):
            if log_cb:
                log_cb(f"Colab キャッシュヒット: アップロードをスキップしました ({vpath.name})")
            return sha256, True

        total_chunks = max(1, (size + chunk_size - 1) // chunk_size)
        if log_cb:
            size_mb = size / (1024 * 1024)
            log_cb(f"Colab へ動画を送信中: {vpath.name} ({size_mb:.2f} MB, {total_chunks} チャンク)")

        with vpath.open("rb") as fh:
            for idx in range(total_chunks):
                if cancel_event is not None and cancel_event.is_set():
                    raise ColabCancelledError("動画アップロード中に中断されました。")
                chunk = fh.read(chunk_size)
                resp = self._session.post(
                    self._url("/videos/upload_chunk"),
                    headers=self._headers(),
                    data={
                        "sha256": sha256,
                        "filename": vpath.name,
                        "chunk_index": str(idx),
                        "total_chunks": str(total_chunks),
                    },
                    files={"file": (vpath.name, chunk, "application/octet-stream")},
                    timeout=120.0,
                )
                self._raise_for_status(resp)
                if progress_cb:
                    pct = round(100.0 * (idx + 1) / total_chunks, 1)
                    progress_cb({
                        "stage": "upload",
                        "overall": round(pct * 0.1, 1),
                        "detail": f"Colab へ動画送信中 ({idx + 1} / {total_chunks})",
                        "indeterminate": False,
                        "phase": pct,
                    })
        return sha256, False

    def run_calibration_job(
        self,
        video_path: Path,
        config: dict[str, object],
        output_dir: Path,
        *,
        output_filename: str = "calibration.npz",
        cancel_event: threading.Event | None = None,
        progress_cb: Callable[[dict[str, object]], None] | None = None,
        log_cb: Callable[[str], None] | None = None,
    ) -> Path:
        """Upload video if needed, run remote calibration via SSE, and save calibration.npz."""
        sha256, _ = self.ensure_video_uploaded(
            video_path, cancel_event=cancel_event, progress_cb=progress_cb, log_cb=log_cb
        )
        if cancel_event is not None and cancel_event.is_set():
            raise ColabCancelledError("実行開始前に中断されました。")

        job_resp = self._session.post(
            self._url("/jobs"),
            headers=self._headers(),
            json={"video_sha256": sha256, "config": dict(config)},
            timeout=30.0,
        )
        self._raise_for_status(job_resp)
        job_id = str(job_resp.json()["job_id"])
        if log_cb:
            log_cb(f"Colab ジョブ開始: {job_id}")

        with self._session.get(
            self._url(f"/jobs/{job_id}/events"),
            headers=self._headers(),
            stream=True,
            timeout=(15.0, 600.0),
        ) as sse_resp:
            self._raise_for_status(sse_resp)
            for raw_line in sse_resp.iter_lines(decode_unicode=True):
                if cancel_event is not None and cancel_event.is_set():
                    try:
                        self._session.post(self._url(f"/jobs/{job_id}/cancel"), headers=self._headers(), timeout=5.0)
                    except Exception:
                        pass
                    raise ColabCancelledError("Colab 解析が中断されました。")
                if not raw_line or raw_line.startswith(":"):
                    continue
                if not raw_line.startswith("data:"):
                    continue
                payload_str = raw_line[len("data:"):].strip()
                if not payload_str:
                    continue
                event = json.loads(payload_str)
                ev_type = event.get("type")
                if ev_type == "progress" and progress_cb and isinstance(event.get("progress"), dict):
                    progress_cb(event["progress"])
                elif ev_type == "log" and log_cb and event.get("line"):
                    log_cb(str(event["line"]))
                elif ev_type == "cancelled":
                    raise ColabCancelledError("Colab 側で解析が中断されました。")
                elif ev_type == "error":
                    raise RuntimeError(str(event.get("error") or "Colab 解析エラー"))
                elif ev_type == "done":
                    break

        if progress_cb:
            progress_cb({"stage": "download", "overall": 99.5, "detail": "結果ファイルを取得中...", "indeterminate": True})

        out_dir = Path(output_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        npz_name = Path(output_filename or "calibration.npz").name or "calibration.npz"
        npz_path = out_dir / npz_name
        res_resp = self._session.get(self._url(f"/jobs/{job_id}/result"), headers=self._headers(), timeout=60.0)
        self._raise_for_status(res_resp)
        npz_path.write_bytes(res_resp.content)
        return npz_path
