import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Download, FolderOpen, Image as ImageIcon, Ruler } from "lucide-react";
import {
  DiagnosticStatus,
  HomographyCompletion,
  HomographyDiagnostics,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { MeasureSegment, preloadMeasureImage } from "../components/MeasureCanvas";
import { MeasureModal } from "../components/MeasureModal";
import { ScrollablePathInput, ScrollablePathText } from "../components/ScrollablePath";
import { GlassPanel } from "../components/GlassPanel";
import { useStagedReveal } from "../hooks/useStagedReveal";

interface CompletionPageProps {
  active?: boolean;
  completion: HomographyCompletion;
  measureSegments: MeasureSegment[];
  onChangeMeasureSegments: React.Dispatch<React.SetStateAction<MeasureSegment[]>>;
  onAppliedTestImage: (
    warpedUrl: string,
    warpedScale: NonNullable<HomographyDiagnostics["warped_scale"]>
  ) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBackToSettings: () => void;
  onReselectPoints?: () => void;
}

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff"];

const DIAG_BADGE_STYLES: Record<DiagnosticStatus, string> = {
  good: "bg-emerald-500/15 text-emerald-800 border-emerald-500/30",
  warn: "bg-amber-500/15 text-amber-800 border-amber-500/35",
  danger: "bg-rose-500/15 text-rose-800 border-rose-500/35",
  neutral: "bg-slate-500/10 text-slate-600 border-slate-400/30",
};

const DIAG_CARD_STYLES: Record<DiagnosticStatus, string> = {
  good: "glass-subtle",
  warn: "bg-amber-50/70 border border-amber-400/45",
  danger: "bg-rose-50/75 border border-rose-400/50",
  neutral: "glass-subtle",
};

const fmtSigned = (value: number, digits: number) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;

export const CompletionPage: React.FC<CompletionPageProps> = React.memo(({
  active = true,
  completion,
  measureSegments,
  onChangeMeasureSegments,
  onAppliedTestImage,
  onNotify,
  onBackToSettings,
  onReselectPoints,
}) => {
  const [copied, setCopied] = useState(false);
  const [savingImg, setSavingImg] = useState(false);
  const [applyingImg, setApplyingImg] = useState(false);
  const [dragImage, setDragImage] = useState(false);
  const [testImagePath, setTestImagePath] = useState("");
  const [previewUrl, setPreviewUrl] = useState(completion.warped_preview_url || "");
  const [thumbUrl, setThumbUrl] = useState(
    completion.warped_thumb_url || completion.warped_preview_url || ""
  );
  const [warpedScale, setWarpedScale] = useState(completion.diagnostics?.warped_scale ?? null);
  const [measureOpen, setMeasureOpen] = useState(false);
  const revealState = useStagedReveal(2, active);

  useEffect(() => {
    setPreviewUrl(completion.warped_preview_url || "");
    setThumbUrl(completion.warped_thumb_url || completion.warped_preview_url || "");
    setWarpedScale(completion.diagnostics?.warped_scale ?? null);
  }, [completion]);

  useEffect(() => {
    setTestImagePath("");
  }, [completion.output_path, completion.matrix_text]);

  useEffect(() => {
    if (!previewUrl) return;
    // Defer MeasureModal ImageBitmap preload until after Phase 4 box-reveal finishes (500ms)
    const timer = window.setTimeout(() => {
      preloadMeasureImage(previewUrl);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [previewUrl]);

  const applyTestImage = async (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    setTestImagePath(trimmed);
    setApplyingImg(true);
    try {
      const api = await waitForApi();
      const res = await api.apply_homography_to_image(trimmed);
      if (!res.ok || !res.warped_preview_url || !res.warped_scale) {
        onNotify(res.error || "変換プレビューの生成に失敗しました。", "warning");
        return;
      }
      setPreviewUrl(res.warped_preview_url);
      setThumbUrl(res.warped_thumb_url || res.warped_preview_url);
      setWarpedScale(res.warped_scale);
      onAppliedTestImage(res.warped_preview_url, res.warped_scale);
      onNotify("確認用画像へ歪み補正・ホモグラフィ変換を適用しました", "success");
    } finally {
      setApplyingImg(false);
    }
  };

  const applyTestImageRef = useRef(applyTestImage);
  applyTestImageRef.current = applyTestImage;
  const activeRef = useRef(active);
  activeRef.current = active;
  const measureOpenRef = useRef(measureOpen);
  measureOpenRef.current = measureOpen;
  const handleCloseMeasure = useCallback(() => setMeasureOpen(false), []);

  useEffect(() => {
    return subscribeFileDrops((paths) => {
      if (!activeRef.current || measureOpenRef.current) return;
      for (const p of paths) {
        const low = p.toLowerCase();
        if (IMAGE_EXTS.some((ext) => low.endsWith(ext))) {
          void applyTestImageRef.current(p);
          return;
        }
      }
    });
  }, []);

  const handleOpenFolder = async () => {
    const api = await waitForApi();
    const res = await api.open_folder(completion.output_path);
    if (!res.ok && res.error) onNotify(res.error, "warning");
  };

  const handlePickTestImage = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("image", testImagePath);
    if (res.ok && !res.cancelled && res.path) {
      await applyTestImage(res.path);
    }
  };

  const handleSaveWarped = async () => {
    setSavingImg(true);
    try {
      const api = await waitForApi();
      const res = await api.save_warped_image("");
      if (!res.ok) {
        onNotify(res.error || "変換後画像の保存に失敗しました。", "warning");
        return;
      }
      if (!res.cancelled && res.path) {
        onNotify(`変換後画像を保存しました: ${res.path}`, "success");
      }
    } finally {
      setSavingImg(false);
    }
  };

  const handleCopyMatrix = async () => {
    try {
      await navigator.clipboard.writeText(completion.matrix_text);
      setCopied(true);
      onNotify("3×3 行列をクリップボードにコピーしました", "info");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify("クリップボードへのコピーに失敗しました", "warning");
    }
  };

  const hasPreview = Boolean(previewUrl);
  const canMeasure = Boolean(hasPreview && warpedScale && warpedScale.mm_per_px > 0);
  const diag = completion.diagnostics;
  const isLegacyNpyLoaded =
    completion.loaded && completion.output_path.toLowerCase().endsWith(".npy");

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 grid grid-cols-[1fr_2fr] gap-4">
      {/* Left Column (1): Top Preview & Measure Controls | Bottom Output Files (2 files, compact) */}
      <div className="min-h-0 flex flex-col gap-4">
        {/* Top Left: Warped Preview + Test Image Drop + Distance Measure Button */}
        <GlassPanel
          revealIndex={0}
          revealState={revealState}
          outerClassName="flex-1 min-h-0"
          className="rounded-2xl p-4 flex flex-col gap-2.5"
        >
          <div className="flex items-center justify-between gap-2 shrink-0">
            <h2 className="text-[14px] font-bold text-slate-900 truncate">
              ホモグラフィ変換プレビュー
            </h2>
            <button
              type="button"
              disabled={!hasPreview || savingImg}
              onClick={() => void handleSaveWarped()}
              className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80 disabled:opacity-45"
            >
              <Download className="w-3.5 h-3.5 text-blue-600" />
              {savingImg ? "保存中..." : "画像を保存"}
            </button>
          </div>

          <button
            type="button"
            disabled={applyingImg}
            onClick={() => void handlePickTestImage()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragImage(true);
            }}
            onDragLeave={() => setDragImage(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragImage(false);
              const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
              if (f?.path) void applyTestImage(f.path);
            }}
            className={[
              "btn-dropzone group flex-1 min-h-[140px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-2.5 overflow-hidden transition-[background-color,border-color] duration-150 cursor-pointer",
              dragImage
                ? "border-blue-500 bg-blue-500/10"
                : "border-slate-400/40 bg-white/35 hover:bg-white/60 hover:border-blue-400",
            ].join(" ")}
          >
            {applyingImg ? (
              <div className="text-[13px] font-medium text-slate-600">変換プレビューを生成中...</div>
            ) : hasPreview ? (
              <img
                key={thumbUrl || previewUrl}
                src={thumbUrl || previewUrl}
                alt="ホモグラフィ変換プレビュー"
                decoding="async"
                className="max-h-full max-w-full object-contain rounded-lg shadow-sm animate-media-thumb-in"
              />
            ) : (
              <div className="text-center space-y-1.5">
                <div className="w-11 h-11 rounded-2xl bg-blue-500/15 group-hover:bg-blue-600/20 group-hover:scale-105 transition-transform duration-150 text-blue-600 flex items-center justify-center mx-auto">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div className="text-[14px] font-semibold text-slate-800">
                  確認用画像を読み込む
                </div>
                <div className="text-[11px] text-slate-400">PNG / JPG / BMP / TIFF</div>
              </div>
            )}
          </button>

          <div className="rounded-xl glass-subtle px-3 py-2 flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-semibold text-slate-500 shrink-0">パス</span>
            <ScrollablePathInput
              value={testImagePath}
              onChange={(e) => setTestImagePath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && testImagePath.trim()) {
                  e.preventDefault();
                  void applyTestImage(testImagePath);
                }
              }}
              placeholder="別画像で確認する場合はドロップまたは選択"
              className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-800 focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={!canMeasure}
            onClick={() => setMeasureOpen(true)}
            className="btn-wide shrink-0 w-full inline-flex items-center justify-center gap-2 py-2 rounded-xl bg-white/80 hover:bg-white text-[12px] font-semibold text-slate-900 border border-white/85 shadow-sm disabled:opacity-45"
          >
            <Ruler className="w-3.5 h-3.5 text-blue-600" />
            2点間の距離を計測
          </button>
        </GlassPanel>

        {/* Bottom Left: Output Files (2 files, compact) */}
        <GlassPanel
          revealIndex={1}
          revealState={revealState}
          outerClassName="shrink-0"
          className="rounded-2xl p-4 flex flex-col gap-2.5"
        >
          <div className="flex items-center justify-between shrink-0">
            <h2 className="text-[14px] font-bold text-slate-900">出力ファイル</h2>
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-800 border border-emerald-500/25">
              {completion.loaded ? "読込済み" : "保存完了"}
            </span>
          </div>

          <div className="space-y-2">
            {isLegacyNpyLoaded && (
              <div className="rounded-xl glass-subtle px-3 py-2 min-w-0">
                <div className="text-[10px] font-semibold text-slate-500">読込元 (.npy)</div>
                <ScrollablePathText
                  text={completion.output_path}
                  className="text-[12px] font-mono text-slate-900 mt-0.5"
                />
              </div>
            )}

            {(!completion.loaded || completion.bundle_exists) && (
              <div className="rounded-xl glass-subtle px-3 py-2 min-w-0">
                <div className="text-[10px] font-semibold text-slate-500">
                  統合ファイル (.npz)
                </div>
                <ScrollablePathText
                  text={completion.bundle_path || completion.output_path}
                  className="text-[12px] font-mono text-slate-900 mt-0.5"
                />
              </div>
            )}

            {(!completion.loaded || completion.txt_exists) && (
              <div className="rounded-xl glass-subtle px-3 py-2 min-w-0">
                <div className="text-[10px] font-semibold text-slate-500">確認用テキスト (.txt)</div>
                <ScrollablePathText
                  text={completion.txt_path}
                  className="text-[12px] font-mono text-slate-900 mt-0.5"
                />
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            className="btn-wide shrink-0 w-full inline-flex items-center justify-center gap-2 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[12px] font-semibold shadow-sm"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            保存フォルダを開く
          </button>
        </GlassPanel>
      </div>

      {/* Right Column (2): Homography Evaluation (top) + Matrix H (middle) + Actions (bottom) */}
      <div className="min-h-0 flex flex-col gap-[13px]">
        {/* Top Right: Homography Evaluation (6 cards) */}
        <GlassPanel
          revealIndex={2}
          revealState={revealState}
          outerClassName="flex-1 min-h-0"
          className="rounded-2xl overflow-hidden"
        >
          <div className="h-full w-full p-4 overflow-y-auto flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 shrink-0">
            <h2 className="text-[14px] font-bold text-slate-900">ホモグラフィ変換の評価</h2>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            {/* 1. Warped Image Scale (mm/px) */}
            <div className="rounded-xl glass-subtle px-3 py-2.5 flex flex-col justify-between gap-1.5">
              <div className="text-[11px] font-medium text-slate-600 truncate">
                変換後画像スケール
              </div>
              <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                {(() => {
                  const mmPerPx =
                    warpedScale?.mm_per_px ?? diag?.resolution.center_mm_per_px ?? null;
                  return mmPerPx != null ? `${mmPerPx.toFixed(2)} mm/px` : "—";
                })()}
              </div>
              <div className="text-[11px] font-mono text-slate-600 tabular-nums truncate">
                {warpedScale
                  ? `${warpedScale.width_px} × ${warpedScale.height_px} px${
                      warpedScale.clamped ? "（上限調整）" : ""
                    }`
                  : diag?.resolution.center_mm_per_px != null
                  ? "画像未生成"
                  : "メタデータなし"}
              </div>
            </div>

            {/* 2. Transformed Field of View Size */}
            <div className="rounded-xl glass-subtle px-3 py-2.5 flex flex-col justify-between gap-1.5">
              <div className="text-[11px] font-medium text-slate-600 truncate">
                変換後の視野サイズ
              </div>
              <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                {diag?.fov.width_m != null && diag?.fov.height_m != null
                  ? `横 ${diag.fov.width_m.toFixed(2)} m × 縦 ${diag.fov.height_m.toFixed(2)} m`
                  : "—"}
              </div>
              <div className="text-[11px] font-mono text-slate-600 tabular-nums truncate">
                {diag?.fov.plane_width_m != null && diag?.fov.plane_height_m != null
                  ? `基準枠 ${diag.fov.plane_width_m} m × ${diag.fov.plane_height_m} m`
                  : "メタデータなし"}
              </div>
            </div>

            {/* 3. Perspective / Scale Ratio */}
            <div
              className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                DIAG_CARD_STYLES[diag?.scale_ratio.status ?? "neutral"]
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 truncate">
                  遠近比 / スケール比
                </span>
                <span
                  className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    DIAG_BADGE_STYLES[diag?.scale_ratio.status ?? "neutral"]
                  }`}
                >
                  {diag?.scale_ratio.label ?? "未計測"}
                </span>
              </div>
              <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                {diag?.scale_ratio.ratio != null
                  ? `${diag.scale_ratio.ratio.toFixed(2)} 倍`
                  : "—"}
              </div>
              <div className="text-[11px] text-slate-600 truncate">最大 mm/px ÷ 最小 mm/px</div>
            </div>

            {/* 4. Camera Tilt / Obliqueness */}
            <div
              className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                DIAG_CARD_STYLES[diag?.camera_tilt.status ?? "neutral"]
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 truncate">
                  カメラの斜め度
                </span>
                <span
                  className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    DIAG_BADGE_STYLES[diag?.camera_tilt.status ?? "neutral"]
                  }`}
                >
                  {diag?.camera_tilt.label ?? "未計測"}
                </span>
              </div>
              <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                {diag?.camera_tilt.tilt_deg != null
                  ? `${diag.camera_tilt.tilt_deg.toFixed(1)}°`
                  : "—"}
              </div>
              <div className="text-[11px] font-mono text-slate-600 tabular-nums truncate">
                {diag?.camera_tilt.pan_deg != null && diag?.camera_tilt.pitch_deg != null
                  ? `横 ${fmtSigned(diag.camera_tilt.pan_deg, 1)}° / 縦 ${fmtSigned(
                      diag.camera_tilt.pitch_deg,
                      1
                    )}°`
                  : "カメラ行列なし"}
              </div>
            </div>

            {/* 5. Reference Plane Occupancy */}
            <div
              className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                DIAG_CARD_STYLES[diag?.occupancy.status ?? "neutral"]
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 truncate">
                  基準平面の画面占有率
                </span>
                <span
                  className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    DIAG_BADGE_STYLES[diag?.occupancy.status ?? "neutral"]
                  }`}
                >
                  {diag?.occupancy.label ?? "未計測"}
                </span>
              </div>
              <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                {diag?.occupancy.pct != null ? `${diag.occupancy.pct.toFixed(1)}%` : "—"}
              </div>
              <div className="text-[11px] text-slate-600 truncate">基準枠面積 ÷ 画面面積</div>
            </div>

            {/* 6. Transformation Sanity */}
            <div
              className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                DIAG_CARD_STYLES[diag?.sanity.status ?? "neutral"]
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-slate-600 truncate">
                  変換の健全性
                </span>
                <span
                  className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    DIAG_BADGE_STYLES[diag?.sanity.status ?? "neutral"]
                  }`}
                >
                  {diag?.sanity.label ?? "未計測"}
                </span>
              </div>
              <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums truncate">
                {diag?.sanity.issues.length
                  ? diag.sanity.issues.join("・")
                  : diag?.sanity.same_sign_w === null
                  ? "一部未計測"
                  : "異常なし"}
              </div>
              <div className="text-[11px] text-slate-600 truncate">
                向き・ねじれ・発散チェック
              </div>
            </div>
          </div>
          </div>
        </GlassPanel>

        {/* Middle Right: Transformation Matrix H */}
        <GlassPanel
          revealIndex={3}
          revealState={revealState}
          outerClassName="shrink-0"
          className="rounded-2xl p-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-slate-900">変換行列 H（3 × 3）</h2>
            <button
              type="button"
              onClick={() => void handleCopyMatrix()}
              className="btn-compact inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copied ? "コピー済み" : "コピー"}
            </button>
          </div>
          <pre className="mt-2.5 rounded-xl glass-subtle px-4 py-3 text-[13px] font-mono tabular-nums text-slate-900 overflow-x-auto select-text">
            {completion.matrix_text}
          </pre>
        </GlassPanel>

        {/* Bottom Right: Navigation Actions */}
        <GlassPanel
          revealIndex={4}
          revealState={revealState}
          outerClassName="shrink-0"
          className="rounded-2xl px-4 py-3 flex items-center justify-between"
        >
          <button
            type="button"
            onClick={onBackToSettings}
            className="px-4 py-2 rounded-xl bg-white/60 hover:bg-white/85 text-[13px] font-semibold text-slate-700"
          >
            ホモグラフィ設定へ戻る
          </button>
          {onReselectPoints && !completion.loaded && (
            <button
              type="button"
              onClick={onReselectPoints}
              className="px-5 py-2 rounded-xl bg-white/80 hover:bg-white text-[13px] font-semibold text-slate-800 border border-white/80"
            >
              四隅をやり直す
            </button>
          )}
        </GlassPanel>
      </div>

      {canMeasure && warpedScale && (
        <MeasureModal
          open={measureOpen}
          imageUrl={previewUrl}
          imageWidth={warpedScale.width_px}
          imageHeight={warpedScale.height_px}
          mmPerPx={warpedScale.mm_per_px}
          segments={measureSegments}
          onChangeSegments={onChangeMeasureSegments}
          onNotify={onNotify}
          onClose={handleCloseMeasure}
        />
      )}
    </div>
  );
});
