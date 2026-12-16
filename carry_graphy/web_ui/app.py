"""PyWebView window host for Carry-Graphy."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import webview

from ..paths import APP_DIR
from .api_bridge import CarryGraphyApi
from .image_server import ImageServer


def _missing_dist_html() -> str:
    return """<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <title>Carry-Graphy — ビルドが必要です</title>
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


def main(*, dev_server: bool = False, debug: bool = False) -> None:
    image_server = ImageServer()
    image_server.start()
    api = CarryGraphyApi(image_server=image_server)

    dev_env = os.environ.get("VITE_DEV_SERVER", "").strip()
    target_url: str | None = None
    html_content: str | None = None

    if dev_server or dev_env:
        target_url = dev_env if dev_env.startswith("http") else "http://localhost:5173"
    else:
        dist_index = APP_DIR / "frontend" / "dist" / "index.html"
        if dist_index.is_file():
            target_url = str(dist_index.resolve())
        else:
            html_content = _missing_dist_html()

    window = webview.create_window(
        title="Carry-Graphy — キャリブレーション & ホモグラフィ",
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

    api.start_background_warmup()
    try:
        webview.start(
            debug=debug,
            localization={
                "global.quitConfirmation": "キャリブレーション解析を実行中です。本当にアプリを閉じますか？",
            },
        )
    finally:
        api.shutdown()
