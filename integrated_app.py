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

from carry_graphy.core.calibration import (
    _calibration_analyze_frame_quality,
    _calibration_collect_candidates,
    _calibration_detect_charuco,
    _calibration_frame_score,
    _calibration_is_monotonic,
    _calibration_run_solver,
    _calibration_spatial_coverage,
    _CalibrationCandidate,
    _emit_calibration_progress,
    calibration_worker_entry as _calibration_worker_entry,
    run_calibration as _calibration_worker,
)
from carry_graphy.paths import APP_DIR, DEFAULT_RESULTS_DIR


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
        raise SystemExit(_calibration_worker_entry(sys.argv[2]))
    main()
