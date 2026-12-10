import React, { useRef, useState } from "react";
import { RotateCcw, Undo2 } from "lucide-react";
import { HomographyCompletion, HomographyForm, waitForApi } from "../api/bridge";
import { isQuadValid, POINT_LABELS, PointCanvas } from "../components/PointCanvas";

interface PointPageProps {
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  homography: HomographyForm;
  points: [number, number][];
  loupeEnabled: boolean;
  onChangePoints: (pts: [number, number][]) => void;
  onToggleLoupe: (enabled: boolean) => void;
  onSaved: (completion: HomographyCompletion) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBack: () => void;
}

export const PointPage: React.FC<PointPageProps> = ({
  imageUrl,
  imageWidth,
  imageHeight,
  homography,
  points,
  loupeEnabled,
  onChangePoints,
  onToggleLoupe,
  onSaved,
  onNotify,
  onBack,
}) => {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [zoomLabel, setZoomLabel] = useState("100%");
  const [busy, setBusy] = useState(false);
  const zoomCommandRef = useRef<((factor: number | "fit") => void) | null>(null);

  const valid = isQuadValid(points);
  const canSave = points.length === 4 && valid && !busy;

  const statusMessage =
    points.length < 4
      ? `次に「${points.length + 1} / 4 : ${POINT_LABELS[points.length]}」をクリックしてください`
      : !valid
      ? "四角形が交差しているか面積が小さすぎます。頂点をドラッグして修正してください。"
      : "四隅の選択が完了しました。微調整後「行列を算出して保存」を押してください。";

  const handleSave = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.compute_and_save_homography(
        points,
        homography.width,
        homography.height,
        homography.output
      );
      if (!res.ok || !res.matrix) {
        onNotify(res.error || "ホモグラフィ行列の保存に失敗しました。", "danger");
        return;
      }
      onSaved({
        loaded: false,
        has_embedded_metadata: true,
        matrix: res.matrix,
        matrix_text: res.matrix_text || "",
        output_path: res.output_path || homography.output,
        txt_path: res.txt_path || "",
        txt_exists: Boolean(res.txt_exists),
        bundle_path: res.bundle_path || "",
        bundle_exists: Boolean(res.bundle_exists),
        warped_preview_url: res.warped_preview_url || "",
      });
      onNotify(".npy / .txt / homography_bundle.npz を保存しました", "success", "保存完了");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Compact top inspection bar */}
      <div className="h-12 shrink-0 border-b border-hairline px-6 flex items-center justify-between bg-paper">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[13px] font-semibold text-ink-primary">四隅の選択</span>
          <span
            className={`text-[12px] truncate ${
              points.length === 4 && !valid
                ? "text-[#B91C1C]"
                : points.length === 4
                ? "text-[#15803D]"
                : "text-ink-secondary"
            }`}
          >
            {statusMessage}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[12px] font-mono tabular-nums text-ink-secondary mr-1.5">
            {zoomLabel}
          </span>
          {(["fit", 1, 5, 15, 30] as const).map((z) => (
            <button
              key={String(z)}
              type="button"
              onClick={() => zoomCommandRef.current?.(z)}
              className="px-2 py-1 rounded text-[12px] font-mono border border-hairline bg-rail hover:bg-[#ECEBE6] text-ink-primary"
            >
              {z === "fit" ? "フィット" : `${z}x`}
            </button>
          ))}
          <label className="ml-2 inline-flex items-center gap-1.5 text-[12px] text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={loupeEnabled}
              onChange={(e) => onToggleLoupe(e.target.checked)}
              className="rounded border-hairline-strong accent-optic"
            />
            ルーペ
          </label>
        </div>
      </div>

      {/* Main full-width 2-column optical bench */}
      <div className="flex-1 min-h-0 flex">
        <div className="w-[264px] shrink-0 border-r border-hairline bg-paper p-4 flex flex-col justify-between overflow-y-auto">
          <div>
            <div className="text-[12px] font-semibold text-ink-secondary mb-2.5">
              選択点（クリックまたは選択後に矢印キー移動）
            </div>
            <div className="space-y-2">
              {POINT_LABELS.map((label, idx) => {
                const pt = points[idx];
                const isSelected = selectedIndex === idx;
                return (
                  <button
                    key={label}
                    type="button"
                    disabled={!pt}
                    onClick={() => pt && setSelectedIndex(idx)}
                    className={[
                      "w-full text-left px-3 py-2 rounded-md border transition-colors duration-100",
                      isSelected
                        ? "border-optic bg-optic-soft/60"
                        : pt
                        ? "border-hairline bg-rail hover:bg-[#EFEFEA]"
                        : "border-hairline bg-paper opacity-60 cursor-default",
                    ].join(" ")}
                  >
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-medium text-ink-primary">
                        {idx + 1}. {label}
                      </span>
                      <span className="text-[11px] text-ink-muted">
                        {pt ? (isSelected ? "選択中" : "指定済み") : "未選択"}
                      </span>
                    </div>
                    <div className="mt-1 text-[12px] font-mono tabular-nums text-ink-secondary">
                      {pt ? `(${pt[0].toFixed(1)}, ${pt[1].toFixed(1)}) px` : "—"}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={points.length === 0}
                onClick={() => {
                  const next = points.slice(0, -1);
                  onChangePoints(next);
                  setSelectedIndex(next.length > 0 ? next.length - 1 : null);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded border border-hairline bg-rail hover:bg-[#ECEBE6] text-[12px] disabled:opacity-45"
              >
                <Undo2 className="w-3.5 h-3.5" />
                1点戻す
              </button>
              <button
                type="button"
                disabled={points.length === 0}
                onClick={() => {
                  onChangePoints([]);
                  setSelectedIndex(null);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded border border-hairline bg-rail hover:bg-[#ECEBE6] text-[12px] disabled:opacity-45"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                やり直し
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-hairline text-[12px] text-ink-secondary space-y-1 leading-relaxed">
            <div>・左クリックで頂点を追加</div>
            <div>・頂点ドラッグで直接移動</div>
            <div>・背景ドラッグで画像パン</div>
            <div>・ホイールで最大 30x 拡大</div>
            <div>・矢印キー 1px / Shift+矢印 0.1px</div>
          </div>
        </div>

        <div className="flex-1 min-w-0 p-3 bg-rail">
          <PointCanvas
            imageUrl={imageUrl}
            imageWidth={imageWidth}
            imageHeight={imageHeight}
            points={points}
            selectedIndex={selectedIndex}
            loupeEnabled={loupeEnabled}
            onChangePoints={onChangePoints}
            onSelectIndex={setSelectedIndex}
            zoomCommandRef={zoomCommandRef}
            onZoomLabelChange={setZoomLabel}
          />
        </div>
      </div>

      <footer className="h-[68px] shrink-0 border-t border-hairline px-6 flex items-center justify-between bg-paper">
        <button
          type="button"
          onClick={onBack}
          className="px-3.5 py-2 rounded-md text-[13px] text-ink-secondary hover:bg-rail"
        >
          ホモグラフィ設定へ戻る
        </button>

        <button
          type="button"
          disabled={!canSave}
          onClick={() => void handleSave()}
          className="px-5 py-2 rounded-md bg-optic hover:bg-optic-hover text-white text-[13px] font-medium disabled:opacity-45"
        >
          {busy ? "計算・保存中..." : "行列を算出して保存"}
        </button>
      </footer>
    </div>
  );
};
