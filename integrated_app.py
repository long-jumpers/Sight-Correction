#!/usr/bin/env python3
"""Single-window workflow for camera calibration and homography creation.

The implementation lives in the :mod:`carry_graphy` package:
- ``carry_graphy.core``: calibration engine, ChArUco board generation,
  homography math/IO, and persistent settings.
- ``carry_graphy.web_ui``: PyWebView host, JS API bridge, local image server,
  and Google Colab hybrid launcher.
"""

from __future__ import annotations

import sys
from typing import Any

from carry_graphy.paths import APP_DIR, DEFAULT_RESULTS_DIR

_CALIBRATION_EXPORTS = {
    "_CalibrationCandidate": "_CalibrationCandidate",
    "_calibration_analyze_frame_quality": "_calibration_analyze_frame_quality",
    "_calibration_collect_candidates": "_calibration_collect_candidates",
    "_calibration_detect_charuco": "_calibration_detect_charuco",
    "_calibration_frame_score": "_calibration_frame_score",
    "_calibration_is_monotonic": "_calibration_is_monotonic",
    "_calibration_run_solver": "_calibration_run_solver",
    "_calibration_spatial_coverage": "_calibration_spatial_coverage",
    "_calibration_worker": "run_calibration",
    "_calibration_worker_entry": "calibration_worker_entry",
    "_emit_calibration_progress": "_emit_calibration_progress",
}


def __getattr__(name: str) -> Any:
    target = _CALIBRATION_EXPORTS.get(name)
    if target is not None:
        from carry_graphy.core import calibration as _cal

        return getattr(_cal, target)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def main() -> None:
    from carry_graphy.web_ui.app import main as _web_main

    _web_main(dev_server=("--dev" in sys.argv), debug=("--debug" in sys.argv))


__all__ = [
    "APP_DIR",
    "DEFAULT_RESULTS_DIR",
    "_CalibrationCandidate",
    "_calibration_analyze_frame_quality",
    "_calibration_collect_candidates",
    "_calibration_detect_charuco",
    "_calibration_frame_score",
    "_calibration_is_monotonic",
    "_calibration_run_solver",
    "_calibration_spatial_coverage",
    "_calibration_worker",
    "_calibration_worker_entry",
    "_emit_calibration_progress",
    "main",
]


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--calibration-worker":
        from carry_graphy.core.calibration import calibration_worker_entry

        raise SystemExit(calibration_worker_entry(sys.argv[2]))
    if len(sys.argv) == 2 and sys.argv[1] == "--calibration-worker-daemon":
        from carry_graphy.core.calibration import calibration_worker_daemon_entry

        raise SystemExit(calibration_worker_daemon_entry())
    main()
