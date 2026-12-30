"""Lightweight GitHub Releases update checker and Inno Setup launcher."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable
from urllib.parse import unquote

from ..version import APP_VERSION, GITHUB_REPO, INSTALLER_ASSET_NAME

_TAG_IN_URL_RE = re.compile(r"/releases/tag/([^/?#]+)")


def parse_semver(version_text: str) -> tuple[int, ...]:
    """Parse version strings like 'v1.2.0' or '1.2' into an integer tuple."""
    cleaned = str(version_text or "").strip().lstrip("vV")
    nums = [int(m) for m in re.findall(r"\d+", cleaned.split("-", 1)[0])]
    return tuple(nums) if nums else (0,)


def is_newer_version(latest: str, current: str) -> bool:
    """Return True if ``latest`` is strictly newer than ``current``."""
    lat = parse_semver(latest)
    cur = parse_semver(current)
    width = max(len(lat), len(cur))
    lat_p = lat + (0,) * (width - len(lat))
    cur_p = cur + (0,) * (width - len(cur))
    return lat_p > cur_p


def check_latest_release(
    current_version: str = APP_VERSION,
    repo: str = GITHUB_REPO,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """Check GitHub Releases using the rate-limit-free /releases/latest redirect.

    Never raises; returns ``{"ok": False, "available": False, ...}`` on network error.
    """
    headers = {"User-Agent": f"SiCo/{current_version}"}
    latest_url = f"https://github.com/{repo}/releases/latest"
    try:
        req = urllib.request.Request(latest_url, headers=headers, method="HEAD")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            final_url = str(resp.geturl() or "")
    except urllib.error.HTTPError as exc:
        # Some proxies reject HEAD; retry once with GET
        if exc.code in (403, 405):
            try:
                req = urllib.request.Request(latest_url, headers=headers, method="GET")
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    final_url = str(resp.geturl() or "")
            except Exception:
                return {"ok": False, "available": False, "current_version": current_version}
        else:
            return {"ok": False, "available": False, "current_version": current_version}
    except Exception:
        return {"ok": False, "available": False, "current_version": current_version}

    match = _TAG_IN_URL_RE.search(final_url)
    if not match:
        return {"ok": True, "available": False, "current_version": current_version}

    tag = unquote(match.group(1)).strip()
    latest_ver = tag.lstrip("vV")
    if not is_newer_version(latest_ver, current_version):
        return {
            "ok": True,
            "available": False,
            "current_version": current_version,
            "latest_version": latest_ver,
        }

    release_url = f"https://github.com/{repo}/releases/tag/{tag}"
    download_url = f"https://github.com/{repo}/releases/download/{tag}/{INSTALLER_ASSET_NAME}"
    asset_size = 0
    notes = ""

    # Optional enrichment via GitHub REST API (gracefully skipped if rate-limited)
    api_url = f"https://api.github.com/repos/{repo}/releases/tags/{tag}"
    try:
        api_req = urllib.request.Request(
            api_url,
            headers={**headers, "Accept": "application/vnd.github+json"},
            method="GET",
        )
        with urllib.request.urlopen(api_req, timeout=4.0) as api_resp:
            data = json.loads(api_resp.read().decode("utf-8", errors="replace"))
        if isinstance(data, dict):
            notes = str(data.get("body") or "").strip()
            assets = data.get("assets")
            if isinstance(assets, list):
                for asset in assets:
                    if not isinstance(asset, dict):
                        continue
                    name = str(asset.get("name") or "")
                    if name.lower() == INSTALLER_ASSET_NAME.lower():
                        dl = str(asset.get("browser_download_url") or "").strip()
                        if dl.startswith("https://"):
                            download_url = dl
                        asset_size = int(asset.get("size") or 0)
                        break
    except Exception:
        pass

    return {
        "ok": True,
        "available": True,
        "current_version": current_version,
        "latest_version": latest_ver,
        "tag": tag,
        "release_url": release_url,
        "download_url": download_url,
        "asset_size": asset_size,
        "notes": notes,
        "can_auto_install": bool(getattr(sys, "frozen", False)),
    }


def download_and_launch_installer(
    download_url: str,
    *,
    cancel_event: threading.Event,
    progress_cb: Callable[[int, int], None],
    expected_size: int = 0,
) -> Path | None:
    """Download ``SiCo-Setup.exe`` to temp and launch it silently for in-place update.

    Returns the launched installer path, or ``None`` if cancelled.
    """
    update_dir = Path(tempfile.gettempdir()) / "sico_update"
    update_dir.mkdir(parents=True, exist_ok=True)
    part_path = update_dir / f"{INSTALLER_ASSET_NAME}.part"
    final_path = update_dir / INSTALLER_ASSET_NAME

    headers = {"User-Agent": f"SiCo/{APP_VERSION}"}
    req = urllib.request.Request(download_url, headers=headers, method="GET")
    downloaded = 0
    last_emit = 0.0

    try:
        with urllib.request.urlopen(req, timeout=20.0) as resp:
            header_len = resp.headers.get("Content-Length")
            total = int(header_len) if header_len and header_len.isdigit() else int(expected_size or 0)
            with open(part_path, "wb") as fp:
                while True:
                    if cancel_event.is_set():
                        return None
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    fp.write(chunk)
                    downloaded += len(chunk)
                    now = time.monotonic()
                    if now - last_emit >= 0.12 or (total > 0 and downloaded >= total):
                        progress_cb(downloaded, total)
                        last_emit = now
        if cancel_event.is_set():
            return None
        os.replace(part_path, final_path)
    except Exception:
        part_path.unlink(missing_ok=True)
        raise
    else:
        part_path.unlink(missing_ok=True)

    creationflags = (
        getattr(subprocess, "DETACHED_PROCESS", 0)
        | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    )
    subprocess.Popen(
        [str(final_path), "/SILENT", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS"],
        close_fds=True,
        creationflags=creationflags,
    )
    return final_path
