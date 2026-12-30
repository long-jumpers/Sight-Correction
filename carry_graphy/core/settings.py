"""Persistent user settings (last used values, paths and window geometry)."""

from __future__ import annotations

import atexit
import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

SETTINGS_VERSION = 1
SETTINGS_ENV = "SICO_SETTINGS"
LEGACY_SETTINGS_ENV = "CARRY_GRAPHY_SETTINGS"
_SAVE_DEBOUNCE_SEC = 0.30


def _config_base_dir() -> Path:
    if sys.platform.startswith("win"):
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")


def default_settings_path() -> Path:
    override = os.environ.get(SETTINGS_ENV) or os.environ.get(LEGACY_SETTINGS_ENV)
    if override:
        return Path(override).expanduser()
    return _config_base_dir() / "sico" / "settings.json"


def _legacy_settings_path() -> Path:
    return _config_base_dir() / "carry-graphy" / "settings.json"


class SettingsStore:
    """Small JSON-backed store with 300ms debounced async saves and safe sync flush on exit."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = path or default_settings_path()
        self.data: dict[str, Any] = {}
        self.last_error: str | None = None
        self._lock = threading.Lock()
        self._pending_payload: dict[str, Any] | None = None
        self._timer: threading.Timer | None = None
        atexit.register(self.flush)

    def load(self) -> dict[str, Any]:
        with self._lock:
            target = self.path
            if not target.exists():
                legacy = _legacy_settings_path()
                if self.path == default_settings_path() and legacy.exists():
                    target = legacy
            try:
                raw = json.loads(target.read_text(encoding="utf-8"))
            except FileNotFoundError:
                raw = {}
            except (OSError, ValueError) as exc:
                self.last_error = f"設定ファイルを読み込めませんでした: {exc}"
                raw = {}
            if not isinstance(raw, dict) or raw.get("version") not in (None, SETTINGS_VERSION):
                raw = {}
            self.data = raw
            return self.data

    def _write_payload_locked(self, payload: dict[str, Any]) -> bool:
        temp_path = self.path.with_name(f".{self.path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(temp_path, self.path)
        except OSError as exc:
            temp_path.unlink(missing_ok=True)
            self.last_error = f"設定ファイルを保存できませんでした: {exc}"
            return False
        self.data = payload
        return True

    def save(self, data: dict[str, Any], *, sync: bool = True) -> bool:
        payload = dict(data)
        payload["version"] = SETTINGS_VERSION
        with self._lock:
            self.data = payload
            if sync:
                if self._timer is not None:
                    self._timer.cancel()
                    self._timer = None
                self._pending_payload = None
                return self._write_payload_locked(payload)
            self._pending_payload = payload
            if self._timer is not None:
                self._timer.cancel()
            timer = threading.Timer(_SAVE_DEBOUNCE_SEC, self.flush)
            timer.daemon = True
            self._timer = timer
            timer.start()
            return True

    def save_debounced(self, data: dict[str, Any]) -> bool:
        """Schedule a 300ms debounced background save (flushed synchronously on exit)."""
        return self.save(data, sync=False)

    def flush(self) -> bool:
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            payload = self._pending_payload
            self._pending_payload = None
            if payload is None:
                return True
            return self._write_payload_locked(payload)


def get_section(data: dict[str, Any], key: str) -> dict[str, Any]:
    value = data.get(key)
    return value if isinstance(value, dict) else {}
