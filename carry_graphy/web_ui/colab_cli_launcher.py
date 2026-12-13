"""Google Colab CLI + OpenSSH port-forward launcher for Carry-Graphy."""

from __future__ import annotations

import hashlib
import os
import secrets
import shutil
import socket
import subprocess
import tarfile
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

from .colab_client import ColabClient

SUPPORTED_RUNTIMES: tuple[str, ...] = ("CPU", "T4", "L4", "A100", "H100")
DEFAULT_SESSION_NAME = "carry-graphy-worker"
REMOTE_APP_PORT = 8000
REMOTE_REPO_DIR = "/content/carry-graphy"
REMOTE_BUNDLE_PATH = "/content/carry_graphy_src.tar.gz"


def normalize_runtime_choice(runtime: str | None) -> str:
    candidate = str(runtime or "T4").strip().upper()
    return candidate if candidate in SUPPORTED_RUNTIMES else "T4"


def collect_bundle_source_files(base_dir: Path) -> list[tuple[Path, str]]:
    """Collect lightweight Python/server files for Colab upload (excludes frontend/.venv)."""
    root = Path(base_dir).resolve()
    files: list[tuple[Path, str]] = []
    fixed = [
        root / "carry_graphy" / "__init__.py",
        root / "carry_graphy" / "paths.py",
        root / "colab_server" / "requirements-colab.txt",
    ]
    for path in fixed:
        if path.is_file():
            files.append((path, path.relative_to(root).as_posix()))

    for folder in (root / "carry_graphy" / "core", root / "colab_server"):
        if folder.is_dir():
            for path in sorted(folder.glob("*.py")):
                if path.is_file():
                    files.append((path, path.relative_to(root).as_posix()))
    return files


def build_source_bundle(base_dir: Path, dest_path: Path) -> str:
    """Create a .tar.gz source bundle and return its SHA-256 hex digest."""
    entries = collect_bundle_source_files(base_dir)
    dest = Path(dest_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(dest, "w:gz") as tar:
        for src, rel in entries:
            tar.add(src, arcname=rel)
    hasher = hashlib.sha256()
    with dest.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _allocate_free_local_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class ColabCliLauncher:
    """Manages `colab` CLI sessions and OpenSSH port-forwarding to Colab."""

    def __init__(self, base_dir: Path) -> None:
        self.base_dir = Path(base_dir).resolve()
        self._lock = threading.Lock()
        self._ssh_proc: subprocess.Popen[str] | None = None
        self._local_port: int | None = None
        self._api_token: str = ""
        self._runtime: str = "T4"
        self._last_health: dict[str, Any] | None = None
        self._last_error: str = ""

    def _find_executable(self, name: str) -> str:
        found = shutil.which(name)
        if found:
            return found
        if os.name == "nt":
            for candidate in (
                Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "OpenSSH" / f"{name}.exe",
                Path.home() / ".local" / "bin" / f"{name}.exe",
            ):
                if candidate.is_file():
                    return str(candidate)
        return ""

    def _ssh_key_path(self) -> Path | None:
        ssh_dir = Path.home() / ".ssh"
        for name in ("id_ed25519", "id_rsa"):
            p = ssh_dir / name
            if p.is_file():
                return p
        return None

    def check_prereqs(self) -> dict[str, Any]:
        colab_bin = self._find_executable("colab")
        ssh_bin = self._find_executable("ssh")
        key_path = self._ssh_key_path()
        return {
            "has_colab_cli": bool(colab_bin),
            "colab_path": colab_bin,
            "has_ssh": bool(ssh_bin),
            "ssh_path": ssh_bin,
            "has_ssh_key": key_path is not None,
            "ssh_key_path": str(key_path) if key_path else "",
        }

    def is_running(self) -> bool:
        with self._lock:
            return self._ssh_proc is not None and self._ssh_proc.poll() is None and self._local_port is not None

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            running = self._ssh_proc is not None and self._ssh_proc.poll() is None and self._local_port is not None
            server_url = f"http://127.0.0.1:{self._local_port}" if running and self._local_port else ""
            return {
                "connected": running,
                "server_url": server_url,
                "api_token": self._api_token if running else "",
                "runtime": self._runtime,
                "last_health": self._last_health,
                "last_error": self._last_error,
                "prereqs": self.check_prereqs(),
            }

    def ensure_started(
        self,
        *,
        runtime: str = "T4",
        high_mem: bool = False,
        log_cb: Callable[[str], None] | None = None,
    ) -> dict[str, Any]:
        chosen = normalize_runtime_choice(runtime)
        if self.is_running() and chosen == self._runtime and self._local_port and self._api_token:
            url = f"http://127.0.0.1:{self._local_port}"
            try:
                health = ColabClient(url, self._api_token).check_health(timeout=4.0)
                with self._lock:
                    self._last_health = health
                    self._last_error = ""
                return self.get_status()
            except Exception:
                self.stop()

        prereqs = self.check_prereqs()
        if not prereqs["has_colab_cli"]:
            msg = "Google Colab CLI (`colab`) が見つかりません。ノートブック手動接続を使うか、colab CLI をインストールしてください。"
            with self._lock:
                self._last_error = msg
            raise RuntimeError(msg)
        if not prereqs["has_ssh"]:
            msg = "OpenSSH クライアント (`ssh`) が見つかりません。"
            with self._lock:
                self._last_error = msg
            raise RuntimeError(msg)

        colab_bin = str(prereqs["colab_path"])
        ssh_bin = str(prereqs["ssh_path"])
        if log_cb:
            log_cb(f"Colab セッション ({chosen}) を確認・起動しています...")

        create_cmd = [colab_bin, "ssh", "--name", DEFAULT_SESSION_NAME]
        if chosen != "CPU":
            create_cmd.extend(["--gpu", chosen])
        if high_mem and chosen != "L4":
            create_cmd.append("--high-mem")

        with tempfile.TemporaryDirectory() as td:
            bundle_path = Path(td) / "carry_graphy_src.tar.gz"
            build_source_bundle(self.base_dir, bundle_path)
            token = secrets.token_urlsafe(24)
            local_port = _allocate_free_local_port()

            ssh_args = [
                ssh_bin,
                "-o", "StrictHostKeyChecking=accept-new",
                "-o", "ExitOnForwardFailure=yes",
                "-N",
                "-L", f"127.0.0.1:{local_port}:127.0.0.1:{REMOTE_APP_PORT}",
                DEFAULT_SESSION_NAME,
            ]
            # Ensure session exists / start remote worker via colab ssh
            bootstrap = (
                f"pkill -f 'uvicorn colab_server.app:create_app' || true; sleep 0.5; "
                f"mkdir -p {REMOTE_REPO_DIR} && "
                f"tar -xzf {REMOTE_BUNDLE_PATH} -C {REMOTE_REPO_DIR} && "
                f"pip install -q -r {REMOTE_REPO_DIR}/colab_server/requirements-colab.txt && "
                f"cd {REMOTE_REPO_DIR} && COLAB_API_TOKEN={token} COLAB_WORK_DIR=/content/colab_work "
                f"nohup uvicorn colab_server.app:create_app --factory --host 127.0.0.1 --port {REMOTE_APP_PORT} "
                f"</dev/null > /tmp/carry_graphy_colab.log 2>&1 &"
            )
            scp_bin = self._find_executable("scp")
            if not scp_bin:
                raise RuntimeError("`scp` コマンドが見つかりません。")

            res = subprocess.run(create_cmd + ["--dry-run"], capture_output=True, text=True, timeout=30)
            if res.returncode != 0:
                res2 = subprocess.run(create_cmd, capture_output=True, text=True, timeout=180)
                if res2.returncode != 0:
                    err = (res2.stderr or res2.stdout or "Colab セッション起動に失敗しました").strip()
                    with self._lock:
                        self._last_error = err
                    raise RuntimeError(err)

            up = subprocess.run([scp_bin, str(bundle_path), f"{DEFAULT_SESSION_NAME}:{REMOTE_BUNDLE_PATH}"], capture_output=True, text=True, timeout=60)
            if up.returncode != 0:
                raise RuntimeError(f"ソースバンドル転送に失敗しました: {(up.stderr or up.stdout).strip()}")

            boot = subprocess.run([ssh_bin, DEFAULT_SESSION_NAME, bootstrap], capture_output=True, text=True, timeout=180)
            if boot.returncode != 0:
                raise RuntimeError(f"Colab サーバー起動に失敗しました: {(boot.stderr or boot.stdout).strip()}")

            tunnel_proc = subprocess.Popen(ssh_args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with self._lock:
                self._ssh_proc = tunnel_proc
                self._local_port = local_port
                self._api_token = token
                self._runtime = chosen

        url = f"http://127.0.0.1:{local_port}"
        deadline = time.monotonic() + 30.0
        last_exc: Exception | None = None
        while time.monotonic() < deadline:
            if tunnel_proc.poll() is not None:
                raise RuntimeError("SSH トンネルが予期せず終了しました。")
            try:
                health = ColabClient(url, token).check_health(timeout=3.0)
                with self._lock:
                    self._last_health = health
                    self._last_error = ""
                return self.get_status()
            except Exception as exc:
                last_exc = exc
                time.sleep(0.8)

        self.stop()
        raise RuntimeError(f"Colab サーバーの応答待機がタイムアウトしました: {last_exc}")

    def stop(self) -> dict[str, Any]:
        with self._lock:
            proc = self._ssh_proc
            self._ssh_proc = None
            self._local_port = None
            self._api_token = ""
            self._last_health = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        return self.get_status()

    def shutdown(self) -> None:
        self.stop()
