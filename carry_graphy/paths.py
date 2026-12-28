"""Shared filesystem locations."""

from __future__ import annotations

import sys
from pathlib import Path

IS_FROZEN = bool(getattr(sys, "frozen", False))

if IS_FROZEN:
    _EXEC_DIR = Path(sys.executable).resolve().parent
    APP_DIR = Path(getattr(sys, "_MEIPASS", _EXEC_DIR)).resolve()
    ENTRY_SCRIPT = Path(sys.executable).resolve()
    DEFAULT_RESULTS_DIR = Path.home() / "Documents" / "Sight-Correction" / "統合結果"
else:
    APP_DIR = Path(__file__).resolve().parent.parent
    ENTRY_SCRIPT = APP_DIR / "integrated_app.py"
    DEFAULT_RESULTS_DIR = APP_DIR / "統合結果"
