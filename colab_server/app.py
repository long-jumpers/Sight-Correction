"""FastAPI entrypoint exposing Google Colab remote calibration endpoints."""

from __future__ import annotations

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
    events: list[dict[str, Any]] = field(default_factory=list)
    cond: threading.Condition = field(default_factory=threading.Condition)

    def push_event(self, payload: dict[str, Any]) -> None:
        with self.cond:
            self.events.append(payload)
            self.cond.notify_all()


def _detect_gpu_name() -> str:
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
    upload_locks: dict[str, threading.Lock] = {}
    upload_locks_guard = threading.Lock()

    def _get_upload_lock(sha256: str) -> threading.Lock:
        with upload_locks_guard:
            lock = upload_locks.get(sha256)
            if lock is None:
                lock = threading.Lock()
                upload_locks[sha256] = lock
            return lock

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

    def _cleanup_stale_state(max_age_sec: float = 3600.0, max_terminal_jobs: int = 20) -> None:
        now = time.time()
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

    @app.post("/videos/upload_chunk", dependencies=[Depends(_require_auth)])
    async def upload_chunk(
        sha256: str = Form(...),
        filename: str = Form(...),
        chunk_index: int = Form(...),
        total_chunks: int = Form(...),
        file: UploadFile = File(...),
    ) -> dict[str, Any]:
        clean = sha256.strip().lower()
        _cleanup_stale_state()
        if not re.fullmatch(r"[0-9a-f]{64}", clean):
            raise HTTPException(status_code=400, detail="Invalid sha256 digest")
        raw_suffix = Path(filename).suffix.lower()
        suffix = raw_suffix if re.fullmatch(r"\.[a-z0-9]{1,8}", raw_suffix) else ".mp4"
        final_path = videos_dir / f"{clean}{suffix}"
        part_path = videos_dir / f"{clean}{suffix}.part"
        data = await file.read()

        with _get_upload_lock(clean):
            mode = "wb" if chunk_index == 0 else "ab"
            with part_path.open(mode) as fh:
                fh.write(data)
            completed = chunk_index + 1 >= total_chunks
            if completed:
                hasher = hashlib.sha256()
                with part_path.open("rb") as fh:
                    for block in iter(lambda: fh.read(1024 * 1024), b""):
                        hasher.update(block)
                if hasher.hexdigest().lower() != clean:
                    part_path.unlink(missing_ok=True)
                    raise HTTPException(status_code=400, detail="Uploaded file SHA-256 mismatch")
                if final_path.exists():
                    final_path.unlink()
                shutil.move(str(part_path), str(final_path))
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

        threading.Thread(target=_runner, daemon=True, name=f"ColabCalib-{job_id}").start()
        return {"job_id": job_id}

    @app.get("/jobs/{job_id}/events", dependencies=[Depends(_require_auth)])
    def job_events(job_id: str) -> StreamingResponse:
        with jobs_lock:
            record = jobs.get(job_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Job not found")

        def _stream():
            idx = 0
            while True:
                batch: list[dict[str, Any]] = []
                terminal = False
                with record.cond:
                    while idx >= len(record.events) and record.status in ("queued", "running"):
                        notified = record.cond.wait(timeout=SSE_KEEPALIVE_SECONDS)
                        if not notified:
                            break
                    if idx < len(record.events):
                        batch = record.events[idx:]
                        idx = len(record.events)
                    terminal = record.status in ("done", "error", "cancelled") and idx >= len(record.events)

                if not batch and not terminal:
                    yield ": keepalive\n\n"
                for ev in batch:
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                if terminal:
                    break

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
