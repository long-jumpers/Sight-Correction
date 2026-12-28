# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for Sight-Correction (Windows onedir package)."""

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()

datas = [
    (str(ROOT / "frontend" / "dist"), "frontend/dist"),
    (str(ROOT / "assets"), "assets"),
    (str(ROOT / "colab"), "colab"),
]

# Include pre-extracted static-ffmpeg binaries (ffmpeg.exe / ffprobe.exe)
try:
    import static_ffmpeg

    sf_bin = Path(static_ffmpeg.__file__).resolve().parent / "bin"
    if sf_bin.is_dir():
        datas.append((str(sf_bin), "static_ffmpeg/bin"))
except Exception:
    pass

datas += collect_data_files("webview")
datas += collect_data_files("static_ffmpeg")

hiddenimports = [
    "cv2",
    "numpy",
    "requests",
    "av",
    "static_ffmpeg",
    "webview",
    "clr",
    "pythonnet",
]
hiddenimports += collect_submodules("webview")

a = Analysis(
    [str(ROOT / "integrated_app.py")],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Sight-Correction",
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
    name="Sight-Correction",
)
