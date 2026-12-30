"""PyWebView window host for SiCo."""

from __future__ import annotations

import ctypes
import json
import os
from pathlib import Path
from typing import Any

from ..paths import APP_DIR
from .image_server import ImageServer


def _missing_dist_html() -> str:
    return """<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <title>SiCo — ビルドが必要です</title>
  <style>
    body { font-family: "Yu Gothic UI", "Segoe UI", sans-serif; background: #FFFFFF; color: #1F2328;
           display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .box { border: 1px solid #E8E7E3; border-radius: 10px; padding: 32px 36px; max-width: 560px; background: #F7F7F5; }
    h2 { margin: 0 0 12px; font-size: 18px; }
    pre { background: #FFFFFF; border: 1px solid #E8E7E3; padding: 12px; border-radius: 6px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="box">
    <h2>フロントエンドのビルドが必要です</h2>
    <p><code>frontend/dist/index.html</code> が見つかりませんでした。</p>
    <pre>cd frontend
npm install
npm run build</pre>
  </div>
</body>
</html>"""


def _set_windows_app_id(app_id: str = "SiCo.App.1") -> None:
    """Assign a dedicated Windows AppUserModelID so the taskbar separates Sight-Correction from pythonw."""
    if os.name != "nt":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(app_id)
    except Exception:
        pass


def _apply_windows_window_icons(
    window: webview.Window, icon_path: Path
) -> list[int]:
    """Explicitly apply crisp 48x48 and 24x24 icons to the native WinForms HWND."""
    if os.name != "nt" or not icon_path.is_file():
        return []
    handles: list[int] = []
    try:
        native = getattr(window, "native", None)
        if native is None:
            return []
        hwnd = int(native.Handle.ToInt64())
        user32 = ctypes.windll.user32
        user32.LoadImageW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_wchar_p,
            ctypes.c_uint,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        user32.LoadImageW.restype = ctypes.c_void_p
        user32.SendMessageW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_size_t,
            ctypes.c_void_p,
        ]
        user32.SendMessageW.restype = ctypes.c_ssize_t

        image_icon = 1
        lr_loadfromfile = 0x0010
        wm_seticon = 0x0080
        icon_small = 0
        icon_big = 1

        hicon_big = user32.LoadImageW(
            None, str(icon_path), image_icon, 48, 48, lr_loadfromfile
        )
        if hicon_big:
            handles.append(int(hicon_big))
            user32.SendMessageW(hwnd, wm_seticon, icon_big, hicon_big)

        hicon_small = user32.LoadImageW(
            None, str(icon_path), image_icon, 24, 24, lr_loadfromfile
        )
        if hicon_small:
            handles.append(int(hicon_small))
            user32.SendMessageW(hwnd, wm_seticon, icon_small, hicon_small)
    except Exception:
        pass
    return handles


def _destroy_windows_icons(handles: list[int]) -> None:
    if os.name != "nt" or not handles:
        return
    try:
        user32 = ctypes.windll.user32
        user32.DestroyIcon.argtypes = [ctypes.c_void_p]
        for h in handles:
            if h:
                user32.DestroyIcon(h)
    except Exception:
        pass


def _get_webview_storage_path() -> str:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    udf = Path(base) / "Sight-Correction" / "WebView2"
    try:
        udf.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    return str(udf)


def main(*, dev_server: bool = False, debug: bool = False) -> None:
    _set_windows_app_id()

    # Lazy import heavy GUI/CV modules so startup overhead stays minimal
    import webview
    from .api_bridge import CarryGraphyApi

    dev_env = os.environ.get("VITE_DEV_SERVER", "").strip()
    dist_dir = APP_DIR / "frontend" / "dist"
    dist_index = dist_dir / "index.html"

    use_dev_server = bool(dev_server or dev_env)
    image_server = ImageServer(static_dir=None if use_dev_server else dist_dir)
    image_server.start()
    api = CarryGraphyApi(image_server=image_server)

    target_url: str | None = None
    html_content: str | None = None

    if use_dev_server:
        target_url = dev_env if dev_env.startswith("http") else "http://localhost:5173"
    elif dist_index.is_file():
        # Serve production UI over the same local HTTP/1.1 origin as /img/* (eliminates file:// cross-origin boundary)
        target_url = f"{image_server.base_url()}/"
    else:
        html_content = _missing_dist_html()

    window = webview.create_window(
        title="SiCo — キャリブレーション & ホモグラフィ",
        url=target_url,
        html=html_content,
        js_api=api,
        width=1280,
        height=860,
        min_size=(1120, 740),
        maximized=True,
        background_color="#FFFFFF",
        text_select=True,
        confirm_close=False,
    )
    api.set_window(window)

    def _on_dom_drop(event: Any) -> None:
        try:
            data_transfer = (event or {}).get("dataTransfer") or {}
            files = data_transfer.get("files") or []
            dropped_paths: list[str] = []
            for item in files:
                if not isinstance(item, dict):
                    continue
                raw_path = item.get("pywebviewFullPath") or item.get("path") or ""
                if raw_path:
                    dropped_paths.append(str(Path(raw_path).resolve()))
            if dropped_paths:
                payload = json.dumps({"paths": dropped_paths}, ensure_ascii=False)
                window.evaluate_js(
                    f"window.dispatchEvent(new CustomEvent('pywebview:files-dropped', {{ detail: {payload} }}));"
                )
        except Exception:
            pass

    def _on_loaded() -> None:
        try:
            from webview.dom import DOMEventHandler

            doc = window.dom.document
            if hasattr(doc.events, "drop"):
                doc.events.drop += DOMEventHandler(_on_dom_drop, True, False)
        except Exception:
            pass

    window.events.loaded += _on_loaded

    def _on_closing() -> None:
        window.confirm_close = api.is_calibration_running()

    window.events.closing += _on_closing

    icon_path = APP_DIR / "assets" / "sight-correction.ico"
    icon_handles: list[int] = []

    def _on_shown() -> None:
        icon_handles.extend(_apply_windows_window_icons(window, icon_path))

    window.events.shown += _on_shown

    storage_path = _get_webview_storage_path()
    try:
        webview.start(
            debug=debug,
            private_mode=False,
            storage_path=storage_path,
            icon=str(icon_path) if icon_path.is_file() else None,
            localization={
                "global.quitConfirmation": "キャリブレーション解析を実行中です。本当にアプリを閉じますか？",
            },
        )
    finally:
        _destroy_windows_icons(icon_handles)
        api.shutdown()
