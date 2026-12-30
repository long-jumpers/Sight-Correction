import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";
import { useModalPresence } from "../hooks/useModalPresence";
import { ScrollablePathText } from "./ScrollablePath";

export interface ConflictModalInfo {
  title?: string;
  description?: string;
  existingLabel?: string;
  nextLabel?: string;
  outputDir: string;
  existingFiles: string[];
  nextFiles: string[];
}

interface OverwriteConflictModalProps {
  open: boolean;
  info: ConflictModalInfo | null;
  busy?: boolean;
  zIndexClass?: string;
  onOverwrite: () => void;
  onRename: () => void;
  onCancel: () => void;
}

export const OverwriteConflictModal: React.FC<OverwriteConflictModalProps> = React.memo(({
  open,
  info,
  busy = false,
  zIndexClass = "z-50",
  onOverwrite,
  onRename,
  onCancel,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const lastInfoRef = useRef<ConflictModalInfo | null>(info);
  if (info) {
    lastInfoRef.current = info;
  }
  const activeInfo = info ?? lastInfoRef.current;
  const { rendered, visible } = useModalPresence(open && info !== null, 190);

  useEffect(() => {
    if (!open || !info) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onCancel();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, info, busy, onCancel]);

  if (!rendered || !activeInfo) return null;

  return createPortal(
    <div
      className={[
        `fixed inset-0 ${zIndexClass} flex items-center justify-center p-6 bg-slate-900/35 transition-opacity duration-200 ease-out`,
        visible ? "opacity-100" : "opacity-0",
      ].join(" ")}
      onClick={() => !busy && onCancel()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        className={[
          "glass-modal rounded-3xl w-full max-w-lg flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
        ].join(" ")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-white/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-700 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <h2 className="text-[16px] font-bold text-slate-900 truncate">
              {activeInfo.title || "出力先に既存ファイルがあります"}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600 disabled:opacity-45"
            aria-label="閉じる"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-[13px] text-slate-700 leading-relaxed">
            {activeInfo.description ||
              "指定した出力フォルダに同名のファイルがすでに存在します。上書きするか、連番を付けて別名で保存するか選択してください。"}
          </p>

          <div className="rounded-xl glass-subtle px-3 py-2 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500">出力フォルダ</div>
            <ScrollablePathText
              text={activeInfo.outputDir}
              className="text-[12px] font-mono text-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5">
            <div className="rounded-xl bg-amber-50/75 border border-amber-400/40 px-3.5 py-2.5">
              <div className="text-[11px] font-semibold text-amber-900 mb-1.5">
                {activeInfo.existingLabel || "既存のファイル（上書き対象）"}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeInfo.existingFiles.map((name) => (
                  <span
                    key={name}
                    className="px-2 py-0.5 rounded-lg bg-white/85 border border-amber-300/60 text-[11px] font-mono text-amber-950"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>

            <div className="rounded-xl bg-blue-50/70 border border-blue-400/35 px-3.5 py-2.5">
              <div className="text-[11px] font-semibold text-blue-900 mb-1.5">
                {activeInfo.nextLabel || "連番で保存する場合の出力ファイル"}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeInfo.nextFiles.map((name) => (
                  <span
                    key={name}
                    className="px-2 py-0.5 rounded-lg bg-white/85 border border-blue-300/50 text-[11px] font-mono text-blue-950"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-white/60 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 rounded-xl bg-white/60 hover:bg-white/85 text-[13px] font-semibold text-slate-700 border border-white/80 disabled:opacity-45"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onOverwrite}
            className="px-4 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-900 border border-amber-500/40 text-[13px] font-semibold disabled:opacity-45"
          >
            上書き
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onRename}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-45"
          >
            連番で保存
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
});
