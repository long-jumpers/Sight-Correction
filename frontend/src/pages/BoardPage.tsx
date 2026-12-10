import React, { useState } from "react";
import { BoardForm, CalibrationForm, waitForApi } from "../api/bridge";
import { PathDropField } from "../components/PathDropField";
import { PropertyRow } from "../components/PropertyRow";

interface BoardPageProps {
  calibration: CalibrationForm;
  board: BoardForm;
  dictionaries: string[];
  onChangeCalibration: (patch: Partial<CalibrationForm>) => void;
  onChangeBoard: (patch: Partial<BoardForm>) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onNext: () => void;
}

export const BoardPage: React.FC<BoardPageProps> = ({
  calibration,
  board,
  dictionaries,
  onChangeCalibration,
  onChangeBoard,
  onNotify,
  onNext,
}) => {
  const [busy, setBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number; path: string } | null>(null);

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
        onNotify(res.error || "ボード生成に失敗しました。", "danger", "入力を確認してください");
        return;
      }
      if (res.output_path) onChangeBoard({ output: res.output_path });
      setPreviewUrl(res.preview_url || "");
      setPreviewSize({
        w: res.width_px || 0,
        h: res.height_px || 0,
        path: res.output_path || board.output,
      });
      onNotify(`${res.width_px} × ${res.height_px} px で書き出しました`, "success", "ボードを作成しました");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="max-w-[820px]">
          <h1 className="text-[22px] font-semibold tracking-tight text-ink-primary">
            ChArUco ボードを作成する（任意）
          </h1>
          <p className="text-[14px] text-ink-secondary leading-relaxed mt-1.5 max-w-[68ch]">
            印刷用ボード PNG を生成します。すでにボードをお持ちの場合は、右下の「キャリブレーションへ進む」からそのまま開始できます。
          </p>

          <div className="mt-7 border-t border-hairline">
            <PropertyRow label="横のマス数" hint="列数（例: 7）">
              <input
                type="text"
                value={calibration.squares_x}
                onChange={(e) => onChangeCalibration({ squares_x: e.target.value })}
                className="w-36 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="縦のマス数" hint="行数（例: 5）">
              <input
                type="text"
                value={calibration.squares_y}
                onChange={(e) => onChangeCalibration({ squares_y: e.target.value })}
                className="w-36 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="マス一辺の長さ (mm)" hint="実測値（例: 30）">
              <input
                type="text"
                value={calibration.square_length}
                onChange={(e) => onChangeCalibration({ square_length: e.target.value })}
                className="w-36 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="マーカー一辺 (mm)" hint="マスより小さく設定">
              <input
                type="text"
                value={calibration.marker_length}
                onChange={(e) => onChangeCalibration({ marker_length: e.target.value })}
                className="w-36 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="ArUco 辞書" hint="撮影時の設定と揃えます">
              <select
                value={calibration.dictionary}
                onChange={(e) => onChangeCalibration({ dictionary: e.target.value })}
                className="w-56 rounded-md border border-hairline bg-paper px-2.5 py-1.5 text-[13px] font-mono focus:outline-none focus:border-optic"
              >
                {dictionaries.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </PropertyRow>

            <PropertyRow label="出力解像度 (DPI)" hint="印刷用は 300 推奨">
              <input
                type="text"
                value={board.dpi}
                onChange={(e) => onChangeBoard({ dpi: e.target.value })}
                className="w-36 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="出力 PNG パス">
              <PathDropField
                value={board.output}
                onChange={(v) => onChangeBoard({ output: v })}
                onBrowse={handlePickOutput}
                acceptDrop={false}
                placeholder="charuco_board.png の保存先"
              />
            </PropertyRow>
          </div>

          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGenerate()}
              className="px-4 py-2 rounded-md border border-hairline-strong bg-rail hover:bg-[#ECEBE6] text-[13px] font-medium text-ink-primary disabled:opacity-50 transition-colors duration-100"
            >
              {busy ? "生成中..." : "ボードを生成する"}
            </button>
            {previewSize && (
              <span className="text-[12px] font-mono text-ink-secondary tabular-nums">
                {previewSize.w} × {previewSize.h} px
              </span>
            )}
          </div>

          {previewUrl && (
            <div className="mt-6 rounded-lg border border-hairline bg-rail p-4">
              <img
                src={previewUrl}
                alt="生成された ChArUco ボード"
                className="max-h-[340px] w-auto mx-auto rounded border border-hairline bg-white"
              />
            </div>
          )}
        </div>
      </div>

      <footer className="h-[68px] shrink-0 border-t border-hairline px-10 flex items-center justify-end bg-paper">
        <button
          type="button"
          onClick={onNext}
          className="px-5 py-2 rounded-md bg-optic hover:bg-optic-hover text-white text-[13px] font-medium transition-colors duration-100"
        >
          キャリブレーションへ進む
        </button>
      </footer>
    </div>
  );
};
