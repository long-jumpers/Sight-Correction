import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ExternalLink, Loader2, X } from "lucide-react";
import { AppUpdateInfo, subscribeUpdateEvents, waitForApi } from "../api/bridge";
import { useModalPresence } from "../hooks/useModalPresence";

interface UpdateModalProps {
  open: boolean;
  info: AppUpdateInfo | null;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onClose: () => void;
}

function formatMb(bytes: number): string {
  return (Math.max(0, bytes) / (1024 * 1024)).toFixed(1);
}

export const UpdateModal: React.FC<UpdateModalProps> = React.memo(({
  open,
  info,
  onNotify,
  onClose,
}) => {
  const { rendered, visible } = useModalPresence(open && info !== null, 190);
  const [downloading, setDownloading] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    return subscribeUpdateEvents((ev) => {
      if (ev.type === "progress") {
        setDownloading(true);
        setDownloaded(ev.downloaded ?? 0);
        setTotal(ev.total ?? 0);
      } else if (ev.type === "launching") {
        setDownloading(false);
        setLaunching(true);
      } else if (ev.type === "cancelled") {
        setDownloading(false);
        setDownloaded(0);
        setTotal(0);
      } else if (ev.type === "error") {
        setDownloading(false);
        setLaunching(false);
        setErrorMsg(ev.error || "アップデートに失敗しました。");
        onNotify(ev.error || "アップデートに失敗しました。", "danger");
      }
    });
  }, [onNotify]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !launching) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, launching, onClose]);

  const handleStart = useCallback(async () => {
    setErrorMsg("");
    try {
      const api = await waitForApi();
      const res = await api.start_app_update();
      if (!res.ok) {
        setErrorMsg(res.error || "アップデートを開始できませんでした。");
        onNotify(res.error || "アップデートを開始できませんでした。", "warning");
        return;
      }
      if (res.opened_browser) {
        onClose();
        return;
      }
      if (res.started) {
        setDownloading(true);
        setDownloaded(0);
        setTotal(info?.asset_size ?? 0);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "アップデートに失敗しました。";
      setErrorMsg(msg);
      onNotify(msg, "danger");
    }
  }, [info?.asset_size, onNotify, onClose]);

  const handleCancel = useCallback(async () => {
    try {
      const api = await waitForApi();
      await api.cancel_app_update();
    } catch {
      // ignore
    }
  }, []);

  const handleOpenRelease = useCallback(async () => {
    const url = info?.release_url;
    if (!url) return;
    try {
      const api = await waitForApi();
      await api.open_external_url(url);
    } catch {
      // ignore
    }
  }, [info?.release_url]);

  if (!rendered || !info) return null;

  const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;

  return createPortal(
    <div
      className={[
        "fixed inset-0 z-50 flex items-center justify-center p-6 bg-slate-900/35 transition-opacity duration-200 ease-out",
        visible ? "opacity-100" : "opacity-0 pointer-events-none",
      ].join(" ")}
      onClick={(e) => {
        if (e.target === e.currentTarget && !launching) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="アップデート"
        className={[
          "glass-modal rounded-3xl w-full max-w-lg flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "opacity-100 translate-y-0 scale-100" : "opacity-0 translate-y-3 scale-[0.98]",
        ].join(" ")}
      >
        <div className="px-6 py-4 border-b border-white/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-blue-500/15 text-blue-600 flex items-center justify-center shrink-0">
              <ArrowDownToLine className="w-4 h-4" />
            </div>
            <h2 className="text-[16px] font-bold text-slate-900 truncate">
              新しいバージョンがあります
            </h2>
          </div>
          <button
            type="button"
            disabled={launching}
            onClick={onClose}
            aria-label="閉じる"
            className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600 disabled:opacity-45"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 rounded-xl glass-subtle px-4 py-2.5">
            <span className="text-[12px] font-medium text-slate-600">バージョン</span>
            <span className="text-[13px] font-mono font-bold text-slate-900 tabular-nums">
              v{info.current_version} → <span className="text-blue-600">v{info.latest_version}</span>
            </span>
          </div>

          {info.notes && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-500">リリースノート</div>
              <div className="max-h-48 overflow-y-auto rounded-xl glass-subtle px-3.5 py-2.5 text-[12px] text-slate-700 leading-relaxed whitespace-pre-wrap select-text">
                {info.notes}
              </div>
            </div>
          )}

          {(downloading || launching) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  {launching ? "インストーラーを起動して再起動しています..." : "ダウンロード中..."}
                </span>
                {!launching && (
                  <span className="tabular-nums">
                    {total > 0
                      ? `${formatMb(downloaded)} / ${formatMb(total)} MB (${pct}%)`
                      : `${formatMb(downloaded)} MB`}
                  </span>
                )}
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-900/10 overflow-hidden p-[1px]">
                <div
                  className="h-full rounded-full progress-gradient-running transition-[width] duration-200 ease-out"
                  style={{ width: launching ? "100%" : `${pct}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl bg-rose-50/80 border border-rose-300/60 px-3.5 py-2 text-[12px] text-rose-800">
              {errorMsg}
            </div>
          )}

          {!info.can_auto_install && (
            <p className="text-[12px] text-slate-500 leading-relaxed">
              ソースコード版で実行中のため、自動上書き更新は無効です。GitHub Releases から最新版を確認してください。
            </p>
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/60 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void handleOpenRelease()}
            className="btn-inline inline-flex items-center gap-1 text-[12px] font-medium text-slate-600"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            リリースページ
          </button>

          <div className="flex items-center gap-2">
            {downloading ? (
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="px-4 py-2 rounded-xl bg-white/70 hover:bg-white text-[13px] font-semibold text-slate-700 border border-white/80"
              >
                キャンセル
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={launching}
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-white/60 hover:bg-white/85 text-[13px] font-semibold text-slate-700 border border-white/80 disabled:opacity-45"
                >
                  あとで
                </button>
                <button
                  type="button"
                  disabled={launching}
                  onClick={() => void handleStart()}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-50"
                >
                  {info.can_auto_install ? (
                    <>
                      <ArrowDownToLine className="w-4 h-4" />
                      今すぐアップデート
                    </>
                  ) : (
                    <>
                      <ExternalLink className="w-4 h-4" />
                      GitHub を開く
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
});
