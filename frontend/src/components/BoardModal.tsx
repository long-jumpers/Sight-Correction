import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { BoardForm, CalibrationForm, waitForApi } from "../api/bridge";
import { useModalPresence } from "../hooks/useModalPresence";
import { NumericParamInput } from "./NumericParamInput";
import { ScrollablePathInput } from "./ScrollablePath";

interface BoardModalProps {
  open: boolean;
  calibration: CalibrationForm;
  fallbackCalibration: CalibrationForm;
  board: BoardForm;
  fallbackBoard: BoardForm;
  dictionaries: string[];
  onChangeCalibration: (patch: Partial<CalibrationForm>) => void;
  onChangeBoard: (patch: Partial<BoardForm>) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onClose: () => void;
}

export const BoardModal: React.FC<BoardModalProps> = React.memo(({
  open,
  calibration,
  fallbackCalibration,
  board,
  fallbackBoard,
  dictionaries,
  onChangeCalibration,
  onChangeBoard,
  onNotify,
  onClose,
}) => {
  const [busy, setBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const { rendered, visible } = useModalPresence(open, 190);

  useEffect(() => {
    setPreviewUrl("");
    setPreviewSize(null);
  }, [
    calibration.squares_x,
    calibration.squares_y,
    calibration.square_length,
    calibration.marker_length,
    calibration.dictionary,
    board.dpi,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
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
  }, [open, busy, onClose]);

  if (!rendered) return null;

  const handlePickOutput = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("save_board", board.output, "charuco_board.png");
    if (res.ok && !res.cancelled && res.path) {
      onChangeBoard({ output: res.path });
    } else if (!res.ok && res.error) {
      onNotify(res.error, "warning");
    }
  };

  const handleGenerate = async () => {
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.generate_board({
        squares_x: calibration.squares_x,
        squares_y: calibration.squares_y,
        square_length: calibration.square_length,
        marker_length: calibration.marker_length,
        dictionary: calibration.dictionary,
        dpi: board.dpi,
        output: board.output,
      });
      if (!res.ok) {
        onNotify(res.error || "ボード生成に失敗しました。", "danger", "入力エラー");
        return;
      }
      if (res.output_path) onChangeBoard({ output: res.output_path });
      setPreviewUrl(res.preview_url || "");
      setPreviewSize({ w: res.width_px || 0, h: res.height_px || 0 });
      onNotify(`${res.width_px} × ${res.height_px} px で書き出しました`, "success", "ボード作成完了");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={[
        "fixed inset-0 z-50 flex items-center justify-center p-6 transition-[opacity,backdrop-filter,background-color] duration-200 ease-out",
        visible ? "bg-slate-900/25 backdrop-blur-sm opacity-100" : "bg-slate-900/0 backdrop-blur-none opacity-0",
      ].join(" ")}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        className={[
          "glass-modal rounded-3xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
        ].join(" ")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-white/60 flex items-center justify-between">
          <div>
            <h2 className="text-[17px] font-bold text-slate-900">ChArUco ボード作成</h2>
            <p className="text-[12px] text-slate-600 mt-0.5">
              キャリブレーション用の印刷向け PNG ボードを生成します
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600"
            aria-label="閉じる"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <label className="text-[12px] font-medium text-slate-700">
              横のマス数
              <NumericParamInput
                value={calibration.squares_x}
                fallbackValue={fallbackCalibration.squares_x}
                integerOnly
                onValueChange={(nextValue) => onChangeCalibration({ squares_x: nextValue })}
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
            <label className="text-[12px] font-medium text-slate-700">
              縦のマス数
              <NumericParamInput
                value={calibration.squares_y}
                fallbackValue={fallbackCalibration.squares_y}
                integerOnly
                onValueChange={(nextValue) => onChangeCalibration({ squares_y: nextValue })}
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
            <label className="text-[12px] font-medium text-slate-700">
              マス一辺の長さ (mm)
              <NumericParamInput
                value={calibration.square_length}
                fallbackValue={fallbackCalibration.square_length}
                onValueChange={(nextValue) => onChangeCalibration({ square_length: nextValue })}
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
            <label className="text-[12px] font-medium text-slate-700">
              マーカー一辺の長さ (mm)
              <NumericParamInput
                value={calibration.marker_length}
                fallbackValue={fallbackCalibration.marker_length}
                onValueChange={(nextValue) => onChangeCalibration({ marker_length: nextValue })}
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
            <label className="text-[12px] font-medium text-slate-700">
              ArUco 辞書
              <select
                value={calibration.dictionary}
                onChange={(e) => onChangeCalibration({ dictionary: e.target.value })}
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              >
                {dictionaries.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[12px] font-medium text-slate-700">
              解像度 (DPI)
              <NumericParamInput
                value={board.dpi}
                fallbackValue={fallbackBoard.dpi}
                integerOnly
                onValueChange={(nextValue) => onChangeBoard({ dpi: nextValue })}
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
          </div>

          <div>
            <div className="text-[12px] font-medium text-slate-700 mb-1">出力 PNG パス</div>
            <div className="flex items-center gap-2 rounded-xl glass-subtle px-3 py-1.5">
              <ScrollablePathInput
                value={board.output}
                onChange={(e) => onChangeBoard({ output: e.target.value })}
                className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handlePickOutput()}
                className="btn-compact shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
              >
                <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
                参照
              </button>
            </div>
          </div>

          {previewUrl && (
            <div className="rounded-2xl glass-subtle p-4 flex flex-col items-center">
              <img
                src={previewUrl}
                alt="生成された ChArUco ボード"
                className="max-h-60 w-auto rounded-lg border border-white/80 bg-white shadow-sm"
              />
              {previewSize && (
                <div className="text-[11px] font-mono text-slate-600 mt-2">
                  {previewSize.w} × {previewSize.h} px
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/60 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-white/55 hover:bg-white/80 text-[13px] font-medium text-slate-700"
          >
            閉じる
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGenerate()}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-50"
          >
            {busy ? "生成中..." : "ボードを生成する"}
          </button>
        </div>
      </div>
    </div>
  );
});
