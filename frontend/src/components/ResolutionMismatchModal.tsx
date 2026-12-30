import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, X } from "lucide-react";
import { useModalPresence } from "../hooks/useModalPresence";

export type ResolutionMismatchMode = "calibration" | "reference" | "center_crop";

export interface ResolutionMismatchInfo {
  imageSize: [number, number];
  calibrationSize: [number, number];
  aspectRatioMismatch: boolean;
}

interface ResolutionMismatchModalProps {
  open: boolean;
  info: ResolutionMismatchInfo | null;
  selectedChoice: string;
  busy?: boolean;
  onSelect: (mode: ResolutionMismatchMode) => void;
  onCancel: () => void;
}

export const ResolutionMismatchModal: React.FC<ResolutionMismatchModalProps> = React.memo(({
  open,
  info,
  selectedChoice,
  busy = false,
  onSelect,
  onCancel,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const lastInfoRef = useRef<ResolutionMismatchInfo | null>(info);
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
        "fixed inset-0 z-50 flex items-center justify-center p-6 bg-slate-900/30 transition-opacity duration-200 ease-out",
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
        style={{ willChange: "transform, opacity" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-white/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-700 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <h2 className="text-[16px] font-bold text-slate-900 truncate">
              基準画像とキャリブレーションの解像度が異なります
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
            基準画像とキャリブレーションデータの解像度が一致していません。どちらの解像度に合わせて補正を行うか選択してください。
          </p>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl bg-blue-50/70 border border-blue-400/35 px-3.5 py-2.5">
              <div className="text-[11px] font-semibold text-blue-900 mb-1">
                基準画像
              </div>
              <div className="text-[14px] font-mono font-bold text-blue-950 tabular-nums">
                {activeInfo.imageSize[0]} × {activeInfo.imageSize[1]} px
              </div>
            </div>

            <div className="rounded-xl bg-amber-50/75 border border-amber-400/40 px-3.5 py-2.5">
              <div className="text-[11px] font-semibold text-amber-900 mb-1">
                キャリブレーション
              </div>
              <div className="text-[14px] font-mono font-bold text-amber-950 tabular-nums">
                {activeInfo.calibrationSize[0]} × {activeInfo.calibrationSize[1]} px
              </div>
            </div>
          </div>

          {activeInfo.aspectRatioMismatch && (
            <div className="rounded-xl bg-rose-50/80 border border-rose-400/45 px-3.5 py-2.5 text-[12px] text-rose-800 leading-relaxed">
              <span className="font-bold">※ アスペクト比が異なります</span>（例: 16:9 動画と 4:3 写真）。通常の拡大・縮小では歪みが破綻するため、「センサー中央クロップ（アスペクト比維持）」を推奨します。
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/60 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="whitespace-nowrap px-4 py-2 rounded-xl bg-white/60 hover:bg-white/85 text-[13px] font-semibold text-slate-700 border border-white/80 disabled:opacity-45"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onSelect("reference")}
            className={[
              "whitespace-nowrap px-3.5 py-2 rounded-xl text-[12px] font-semibold border disabled:opacity-45",
              selectedChoice === "reference" && !activeInfo.aspectRatioMismatch
                ? "bg-gradient-to-r from-blue-600 to-indigo-600 text-white border-transparent shadow-sm"
                : "bg-white/80 hover:bg-white text-slate-800 border-slate-300/70",
            ].join(" ")}
          >
            基準画像の解像度
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onSelect("calibration")}
            className={[
              "whitespace-nowrap px-3.5 py-2 rounded-xl text-[12px] font-semibold border disabled:opacity-45",
              !activeInfo.aspectRatioMismatch && selectedChoice !== "reference"
                ? "bg-gradient-to-r from-blue-600 to-indigo-600 text-white border-transparent shadow-sm"
                : "bg-amber-500/15 hover:bg-amber-500/25 text-amber-900 border-amber-500/40",
            ].join(" ")}
          >
            キャリブレーション解像度
          </button>
          {activeInfo.aspectRatioMismatch && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelect("center_crop")}
              className="whitespace-nowrap px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[12px] font-semibold shadow-sm disabled:opacity-45"
            >
              センサー中央クロップ（推奨）
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
});
