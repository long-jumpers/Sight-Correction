# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for SiCo (Windows onedir package)."""

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()

datas = [
    (str(ROOT / "frontend" / "dist"), "frontend/dist"),
    (str(ROOT / "assets"), "assets"),
    (str(ROOT / "colab"), "colab"),
]

datas += collect_data_files("webview")
# Include static_ffmpeg binaries ONCE (do not manually append static_ffmpeg/bin again)
datas += collect_data_files("static_ffmpeg")

hiddenimports = [
    "cv2",
    "numpy",
    "requests",
    "av",
    "static_ffmpeg",
    "webview",
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
    "webview.platforms.win32",
    "clr",
    "pythonnet",
]

# Filter webview submodules to Windows-relevant modules only (exclude macOS/Linux/GTK/QT/Android).
_EXCLUDED_WEBVIEW_PREFIXES = (
    "webview.platforms.cocoa",
    "webview.platforms.gtk",
    "webview.platforms.qt",
    "webview.platforms.android",
    "webview.platforms.cef",
    "webview.platforms.mshtml",
)
for _mod in collect_submodules("webview"):
    if not _mod.startswith(_EXCLUDED_WEBVIEW_PREFIXES):
        if _mod not in hiddenimports:
            hiddenimports.append(_mod)

a = Analysis(
    [str(ROOT / "integrated_app.py")],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter.test",
        "unittest",
        "pydoc",
        "doctest",
        "test",
    ],
    noarchive=False,
    optimize=1,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="SiCo",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ROOT / "assets" / "sight-correction.ico"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="SiCo",
)
