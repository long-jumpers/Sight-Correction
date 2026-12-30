import React, { useCallback, useRef, useState } from "react";
import { RotateCcw, Undo2 } from "lucide-react";
import { HomographyCompletion, HomographyForm, waitForApi } from "../api/bridge";
import { ConflictModalInfo, OverwriteConflictModal } from "../components/OverwriteConflictModal";
import { POINT_LABELS, PointCanvas, validateQuad } from "../components/PointCanvas";
import { GlassPanel, RevealBox } from "../components/GlassPanel";
import { useStagedReveal } from "../hooks/useStagedReveal";

interface PointPageProps {
  active?: boolean;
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

export const PointPage: React.FC<PointPageProps> = React.memo(({
  active = true,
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
  const revealState = useStagedReveal(2, active);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<ConflictModalInfo | null>(null);
  const zoomCommandRef = useRef<((factor: number | "fit" | "1:1") => void) | null>(null);
  const saveLockRef = useRef(false);

  const handleZoomLabelChange = useCallback((label: string) => {
    setZoomLabel(label);
  }, []);

  const quadValidation = validateQuad(points);
  const valid = quadValidation.valid;
  const canSave = points.length === 4 && valid && !busy;

  const statusMessage =
    points.length < 4
      ? `次に「${points.length + 1} / 4 : ${POINT_LABELS[points.length]}」をクリック`
      : !valid
      ? quadValidation.reason === "clockwise"
        ? "点の順序が逆（時計回り）です。「左下 → 右下 → 右上 → 左上」の順に反時計回りで指定してください。"
        : "四角形が交差または極小です。頂点をドラッグして修正してください。"
      : "四隅の指定が完了しました。微調整後「行列を算出して保存」を押してください。";

  const runSave = async (conflictMode: "overwrite" | "rename") => {
    setConflict(null);
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.compute_and_save_homography(
        points,
        homography.width,
        homography.height,
        homography.output,
        conflictMode
      );
      if (!res.ok || !res.matrix) {
        onNotify(res.error || "ホモグラフィ行列の保存に失敗しました。", "danger");
        return;
      }
      // Pre-decode lightweight 1600px thumb before switching to Phase 4 so box-reveal never stalls
      const preloadTargetUrl = res.warped_thumb_url || res.warped_preview_url;
      if (preloadTargetUrl) {
        await new Promise<void>((resolve) => {
          const img = new Image();
          img.src = preloadTargetUrl;
          if (typeof img.decode === "function") {
            img.decode().then(() => resolve(), () => resolve());
          } else {
            img.onload = () => resolve();
            img.onerror = () => resolve();
          }
        });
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
        warped_thumb_url: res.warped_thumb_url || "",
        diagnostics: res.diagnostics,
      });
      const savedName = (res.bundle_path || res.output_path || "").split(/[\\/]/).pop() || "homography_bundle.npz";
      onNotify(`${savedName} と確認用テキストを保存しました`, "success", "保存完了");
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!canSave || saveLockRef.current) return;
    saveLockRef.current = true;
    try {
      if (homography.output.trim()) {
        const api = await waitForApi();
        const check = await api.check_homography_output_conflict(homography.output);
        if (check.ok && check.has_conflict) {
          setConflict({
            title: "ホモグラフィ出力先に既存ファイルがあります",
            outputDir: check.output_dir || homography.output,
            existingFiles: check.existing_files,
            nextFiles: check.next_files,
          });
          return;
        }
      }
      await runSave("overwrite");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "danger");
    } finally {
      saveLockRef.current = false;
    }
  };

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 flex flex-col gap-3">
      {/* Floating Glass Toolbar */}
      <GlassPanel
        revealIndex={0}
        revealState={revealState}
        outerClassName="shrink-0"
        className="rounded-2xl px-4 py-2.5 flex items-center justify-between gap-4"
      >
        <div
          className={`text-[13px] font-semibold truncate ${
            points.length === 4 && !valid
              ? "text-rose-700"
              : points.length === 4
              ? "text-emerald-700"
              : "text-slate-800"
          }`}
        >
          {statusMessage}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[12px] font-mono tabular-nums text-slate-700 mr-1.5">{zoomLabel}</span>
          {(["fit", "1:1", 5, 15, 30] as const).map((z) => (
            <button
              key={String(z)}
              type="button"
              onClick={() => zoomCommandRef.current?.(z)}
              className="btn-compact px-2.5 py-1 rounded-lg text-[12px] font-mono font-semibold bg-white/65 hover:bg-white text-slate-800 border border-white"
            >
              {z === "fit" ? "フィット" : z === "1:1" ? "1:1" : `${z}x`}
            </button>
          ))}
          <label className="ml-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={loupeEnabled}
              onChange={(e) => onToggleLoupe(e.target.checked)}
              className="accent-blue-600"
            />
            ルーペ
          </label>
        </div>
      </GlassPanel>

      {/* Main Canvas + Right Slim Glass Dock */}
      <div className="flex-1 min-h-0 flex gap-4">
        <RevealBox
          revealIndex={1}
          revealState={revealState}
          className="flex-1 min-w-0"
        >
          <PointCanvas
            imageUrl={imageUrl}
            imageWidth={imageWidth}
            imageHeight={imageHeight}
            points={points}
            selectedIndex={selectedIndex}
            loupeEnabled={loupeEnabled}
            keyboardDisabled={conflict !== null || !active}
            onChangePoints={onChangePoints}
            onSelectIndex={setSelectedIndex}
            zoomCommandRef={zoomCommandRef}
            onZoomLabelChange={handleZoomLabelChange}
          />
        </RevealBox>

        <GlassPanel
          revealIndex={2}
          revealState={revealState}
          outerClassName="w-[272px] shrink-0"
          className="rounded-2xl p-4 flex flex-col justify-between"
        >
          <div>
            <div className="text-[13px] font-bold text-slate-900 mb-2.5">四隅の座標</div>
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
                      "w-full text-left px-3 py-2 rounded-xl border transition-all duration-100",
                      isSelected
                        ? "bg-white/90 border-blue-500 ring-1 ring-blue-500/30"
                        : pt
                        ? "glass-subtle hover:bg-white/75"
                        : "bg-white/25 border-white/50 opacity-55 cursor-default",
                    ].join(" ")}
                  >
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-slate-900">
                        {idx + 1}. {label}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {pt ? (isSelected ? "選択中" : "指定済み") : "未選択"}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[12px] font-mono tabular-nums text-slate-700">
                      {pt ? `(${pt[0].toFixed(1)}, ${pt[1].toFixed(1)}) px` : "—"}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={points.length === 0}
                onClick={() => {
                  const next = points.slice(0, -1);
                  onChangePoints(next);
                  setSelectedIndex(next.length > 0 ? next.length - 1 : null);
                }}
                className="btn-compact flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-xl bg-white/65 hover:bg-white text-[12px] font-medium text-slate-800 disabled:opacity-45"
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
                className="btn-compact flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-xl bg-white/65 hover:bg-white text-[12px] font-medium text-slate-800 disabled:opacity-45"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                やり直し
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="rounded-xl glass-subtle p-3 text-[11px] text-slate-600 space-y-1">
              <div>・左クリックで四隅を追加</div>
              <div>・右クリック＋ドラッグで拡大画像を移動</div>
              <div>・ホイールで最大 30x 拡大</div>
              <div>・矢印キー 1px / Shift+矢印 0.1px（選択中）</div>
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={!canSave}
                onClick={() => void handleSave()}
                className="btn-wide w-full py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-45"
              >
                {busy ? "計算・保存中..." : "行列を算出して保存"}
              </button>
              <button
                type="button"
                onClick={onBack}
                className="btn-wide w-full py-2 rounded-xl bg-white/60 hover:bg-white/85 text-[12px] font-semibold text-slate-700"
              >
                ホモグラフィ設定へ戻る
              </button>
            </div>
          </div>
        </GlassPanel>
      </div>

      <OverwriteConflictModal
        open={conflict !== null}
        info={conflict}
        busy={busy}
        onOverwrite={() => void runSave("overwrite")}
        onRename={() => void runSave("rename")}
        onCancel={() => setConflict(null)}
      />
    </div>
  );
});
