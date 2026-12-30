"""FastAPI entrypoint exposing Google Colab remote calibration endpoints."""

from __future__ import annotations

import asyncio
from collections import deque
from functools import lru_cache
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from carry_graphy.core.calibration import CalibrationCancelledError, run_calibration

SSE_KEEPALIVE_SECONDS = 12.0
MAX_JOB_EVENTS = 2000
_CLEANUP_INTERVAL_SEC = 30.0


class _ColabJobCancelled(Exception):
    """Raised inside progress callback when a job is cancelled remotely."""


class VideoCheckRequest(BaseModel):
    sha256: str = Field(..., min_length=64, max_length=64)
    filename: str = ""
    size: int = 0


class JobCreateRequest(BaseModel):
    video_sha256: str = Field(..., min_length=64, max_length=64)
    config: dict[str, Any] = Field(default_factory=dict)


@dataclass
class _JobRecord:
    job_id: str
    video_path: Path
    output_dir: Path
    config: dict[str, Any]
    status: str = "queued"
    created_at: float = field(default_factory=time.time)
    cancelled: bool = False
    cancel_event: threading.Event = field(default_factory=threading.Event)
    events: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=MAX_JOB_EVENTS))
    subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any] | None]]] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def push_event(self, payload: dict[str, Any]) -> None:
        with self.lock:
            self.events.append(payload)
            subs = list(self.subscribers)
        for loop, q in subs:
            try:
                loop.call_soon_threadsafe(q.put_nowait, payload)
            except Exception:
                pass

    def close_subscribers(self) -> None:
        with self.lock:
            subs = list(self.subscribers)
            self.subscribers.clear()
        for loop, q in subs:
            try:
                loop.call_soon_threadsafe(q.put_nowait, None)
            except Exception:
                pass


@lru_cache(maxsize=1)
def _detect_gpu_name() -> str:
    """Cached GPU detection (avoids spawning nvidia-smi on every /health request)."""
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip().splitlines()[0].strip()
    except Exception:
        pass
    return "CPU"


def create_app(
    *,
    work_dir: Path | str | None = None,
    api_token: str | None = None,
) -> FastAPI:
    resolved_token = (
        api_token
        or os.environ.get("COLAB_API_TOKEN", "").strip()
        or secrets.token_urlsafe(24)
    )
    resolved_work = Path(work_dir or os.environ.get("COLAB_WORK_DIR", "/content/colab_work"))
    videos_dir = resolved_work / "videos"
    jobs_dir = resolved_work / "jobs"
    videos_dir.mkdir(parents=True, exist_ok=True)
    jobs_dir.mkdir(parents=True, exist_ok=True)

    jobs: dict[str, _JobRecord] = {}
    jobs_lock = threading.Lock()
    job_semaphore = threading.Semaphore(1)
    upload_locks: dict[str, threading.Lock] = {}
    upload_hashers: dict[str, Any] = {}
    upload_locks_guard = threading.Lock()
    last_cleanup_at = 0.0

    def _get_upload_lock(sha256: str) -> threading.Lock:
        with upload_locks_guard:
            lock = upload_locks.get(sha256)
            if lock is None:
                lock = threading.Lock()
                upload_locks[sha256] = lock
            return lock

    def _release_upload_state(sha256: str) -> None:
        with upload_locks_guard:
            upload_locks.pop(sha256, None)
            upload_hashers.pop(sha256, None)

    def _require_auth(authorization: str | None = Header(default=None)) -> None:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing Bearer token")
        token = authorization[len("Bearer "):].strip()
        if not secrets.compare_digest(token, resolved_token):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid API token")

    def _find_cached_video(sha256: str) -> Path | None:
        clean = sha256.lower()
        for path in videos_dir.glob(f"{clean}.*"):
            if not path.name.endswith(".part") and path.is_file():
                return path
        return None

    def _cleanup_stale_state(
        max_age_sec: float = 3600.0,
        max_terminal_jobs: int = 20,
        *,
        force: bool = False,
    ) -> None:
        nonlocal last_cleanup_at
        now = time.time()
        if not force and (now - last_cleanup_at) < _CLEANUP_INTERVAL_SEC:
            return
        last_cleanup_at = now
        for part in videos_dir.glob("*.part"):
            try:
                if now - part.stat().st_mtime > max_age_sec:
                    part.unlink(missing_ok=True)
            except OSError:
                pass
        stale_dirs: list[Path] = []
        with jobs_lock:
            terminal = [
                (jid, rec)
                for jid, rec in jobs.items()
                if rec.status in ("done", "error", "cancelled")
            ]
            terminal.sort(key=lambda pair: pair[1].created_at, reverse=True)
            for idx, (jid, rec) in enumerate(terminal):
                if idx >= max_terminal_jobs or (now - rec.created_at > max_age_sec):
                    jobs.pop(jid, None)
                    stale_dirs.append(rec.output_dir)
        for d in stale_dirs:
            shutil.rmtree(d, ignore_errors=True)

    app = FastAPI(title="Carry-Graphy Colab Worker")

    @app.get("/health", dependencies=[Depends(_require_auth)])
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "cpu_count": os.cpu_count() or 1,
            "gpu": _detect_gpu_name(),
        }

    @app.post("/videos/check", dependencies=[Depends(_require_auth)])
    def check_video(req: VideoCheckRequest) -> dict[str, Any]:
        found = _find_cached_video(req.sha256)
        exists = bool(found is not None and (req.size <= 0 or found.stat().st_size == req.size))
        return {"exists": exists, "filename": found.name if found else ""}

    def _write_chunk_sync(
        clean: str,
        suffix: str,
        chunk_index: int,
        total_chunks: int,
        data: bytes,
    ) -> bool:
        final_path = videos_dir / f"{clean}{suffix}"
        part_path = videos_dir / f"{clean}{suffix}.part"
        lock = _get_upload_lock(clean)
        completed = False
        try:
            with lock:
                if chunk_index == 0:
                    hasher = hashlib.sha256()
                    with upload_locks_guard:
                        upload_hashers[clean] = hasher
                    mode = "wb"
                else:
                    with upload_locks_guard:
                        hasher = upload_hashers.get(clean)
                    if hasher is None:
                        hasher = hashlib.sha256()
                        if part_path.is_file():
                            with part_path.open("rb") as existing_fh:
                                for block in iter(lambda: existing_fh.read(1024 * 1024), b""):
                                    hasher.update(block)
                        with upload_locks_guard:
                            upload_hashers[clean] = hasher
                    mode = "ab"
                with part_path.open(mode) as fh:
                    fh.write(data)
                hasher.update(data)
                completed = chunk_index + 1 >= total_chunks
                if completed:
                    digest = hasher.hexdigest().lower()
                    if digest != clean:
                        part_path.unlink(missing_ok=True)
                        raise HTTPException(status_code=400, detail="Uploaded file SHA-256 mismatch")
                    if final_path.exists():
                        final_path.unlink()
                    shutil.move(str(part_path), str(final_path))
        finally:
            if completed:
                _release_upload_state(clean)
        return completed

    @app.post("/videos/upload_chunk", dependencies=[Depends(_require_auth)])
    async def upload_chunk(
        sha256: str = Form(...),
        filename: str = Form(...),
        chunk_index: int = Form(...),
        total_chunks: int = Form(...),
        file: UploadFile = File(...),
    ) -> dict[str, Any]:
        clean = sha256.strip().lower()
        if not re.fullmatch(r"[0-9a-f]{64}", clean):
            raise HTTPException(status_code=400, detail="Invalid sha256 digest")
        raw_suffix = Path(filename).suffix.lower()
        suffix = raw_suffix if re.fullmatch(r"\.[a-z0-9]{1,8}", raw_suffix) else ".mp4"
        data = await file.read()
        await asyncio.to_thread(_cleanup_stale_state)
        completed = await asyncio.to_thread(
            _write_chunk_sync, clean, suffix, chunk_index, total_chunks, data
        )
        return {"ok": True, "completed": completed, "chunk_index": chunk_index}

    @app.post("/jobs", dependencies=[Depends(_require_auth)])
    def create_job(req: JobCreateRequest) -> dict[str, Any]:
        _cleanup_stale_state()
        video_path = _find_cached_video(req.video_sha256)
        if video_path is None:
            raise HTTPException(status_code=404, detail="Video not found on Colab cache")

        job_id = uuid.uuid4().hex[:12]
        out_dir = jobs_dir / job_id
        out_dir.mkdir(parents=True, exist_ok=True)
        cfg = dict(req.config)
        cfg["video"] = str(video_path)
        cfg["output"] = str(out_dir)
        cfg["cpu_mode"] = "max"

        record = _JobRecord(job_id=job_id, video_path=video_path, output_dir=out_dir, config=cfg)
        with jobs_lock:
            jobs[job_id] = record

        def _runner() -> None:
            # Serialize concurrent calibration jobs to prevent thread oversubscription & OOM
            with job_semaphore:
                if record.cancelled:
                    record.status = "cancelled"
                    record.push_event({"type": "cancelled"})
                    record.close_subscribers()
                    return
                record.status = "running"
                record.push_event({"type": "log", "line": f"Colab 解析を開始します: {video_path.name}"})

                def _progress_cb(progress: dict[str, object]) -> None:
                    if record.cancelled:
                        raise _ColabJobCancelled()
                    record.push_event({"type": "progress", "progress": progress})

                try:
                    summary = run_calibration(cfg, _progress_cb, cancel_event=record.cancel_event)
                    if record.cancelled:
                        record.status = "cancelled"
                        record.push_event({"type": "cancelled"})
                        return
                    record.status = "done"
                    record.push_event({"type": "done", "summary": summary})
                except (_ColabJobCancelled, CalibrationCancelledError):
                    record.status = "cancelled"
                    record.push_event({"type": "cancelled"})
                except Exception as exc:
                    record.status = "error"
                    record.push_event({"type": "error", "error": str(exc)})
                finally:
                    record.close_subscribers()

        threading.Thread(target=_runner, daemon=True, name=f"ColabCalib-{job_id}").start()
        return {"job_id": job_id}

    @app.get("/jobs/{job_id}/events", dependencies=[Depends(_require_auth)])
    async def job_events(job_id: str) -> StreamingResponse:
        with jobs_lock:
            record = jobs.get(job_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Job not found")

        loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

        async def _stream():
            with record.lock:
                snapshot = list(record.events)
                is_terminal = record.status in ("done", "error", "cancelled")
                if not is_terminal:
                    record.subscribers.append((loop, q))
            try:
                for ev in snapshot:
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                if is_terminal:
                    return
                while True:
                    try:
                        ev = await asyncio.wait_for(q.get(), timeout=SSE_KEEPALIVE_SECONDS)
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
                        continue
                    if ev is None:
                        break
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
            finally:
                with record.lock:
                    record.subscribers = [(l, x) for (l, x) in record.subscribers if x is not q]

        return StreamingResponse(_stream(), media_type="text/event-stream")

    @app.post("/jobs/{job_id}/cancel", dependencies=[Depends(_require_auth)])
    def cancel_job(job_id: str) -> dict[str, Any]:
        with jobs_lock:
            record = jobs.get(job_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Job not found")
        record.cancelled = True
        record.cancel_event.set()
        return {"ok": True}

    @app.get("/jobs/{job_id}/result", dependencies=[Depends(_require_auth)])
    def get_result(job_id: str) -> FileResponse:
        with jobs_lock:
            record = jobs.get(job_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Job not found")
        npz_name = Path(str(record.config.get("output_filename") or "calibration.npz")).name or "calibration.npz"
        npz_path = record.output_dir / npz_name
        if not npz_path.is_file():
            raise HTTPException(status_code=404, detail=f"{npz_name} not ready")
        return FileResponse(path=str(npz_path), filename=npz_name, media_type="application/octet-stream")

    return app
