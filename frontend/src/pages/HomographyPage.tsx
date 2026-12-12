import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FolderOpen, Image as ImageIcon } from "lucide-react";
import {
  CalibrationResult,
  HomographyCompletion,
  HomographyForm,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { ScrollablePathInput, ScrollablePathText } from "../components/ScrollablePath";

interface HomographyPageProps {
  calibration: CalibrationResult | null;
  homography: HomographyForm;
  homographyImport: string;
  resolutionChoice: string;
  onChangeHomography: (patch: Partial<HomographyForm>) => void;
  onChangeImport: (path: string) => void;
  onChangeResolutionChoice: (mode: string) => void;
  onPreparedImage: (info: { width: number; height: number; imageUrl: string }) => void;
  onLoadedCompletion: (completion: HomographyCompletion) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBack: () => void;
}

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff"];
const HOM_EXTS = [".npy", ".npz"];

export const HomographyPage: React.FC<HomographyPageProps> = ({
  calibration,
  homography,
  homographyImport,
  resolutionChoice,
  onChangeHomography,
  onChangeImport,
  onChangeResolutionChoice,
  onPreparedImage,
  onLoadedCompletion,
  onNotify,
  onBack,
}) => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragImage, setDragImage] = useState(false);
  const [preview, setPreview] = useState<{ url: string; w: number; h: number } | null>(null);
  const [mismatch, setMismatch] = useState<{
    imageSize: [number, number];
    calibrationSize: [number, number];
  } | null>(null);

  useEffect(() => {
    const raw = homography.image.trim();
    if (!raw) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    waitForApi()
      .then((api) => api.preview_reference_image(raw))
      .then((res) => {
        if (!cancelled && res.ok && res.preview_url) {
          setPreview({ url: res.preview_url, w: res.width || 0, h: res.height || 0 });
        } else if (!cancelled && !res.ok) {
          setPreview(null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [homography.image]);

  useEffect(() => {
    return subscribeFileDrops((paths) => {
      for (const p of paths) {
        const low = p.toLowerCase();
        if (IMAGE_EXTS.some((ext) => low.endsWith(ext))) {
          setMismatch(null);
          onChangeHomography({ image: p });
          return;
        }
        if (HOM_EXTS.some((ext) => low.endsWith(ext))) {
          onChangeImport(p);
          return;
        }
      }
    });
  }, [onChangeHomography, onChangeImport]);

  const handlePickImage = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("image", homography.image);
    if (res.ok && !res.cancelled && res.path) {
      setMismatch(null);
      onChangeHomography({ image: res.path });
    }
  };

  const handlePickOutput = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("save_homography", homography.output, "homography_matrix.npy");
    if (res.ok && !res.cancelled && res.path) onChangeHomography({ output: res.path });
  };

  const handlePickImport = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("homography_file", homographyImport);
    if (res.ok && !res.cancelled && res.path) onChangeImport(res.path);
  };

  const handleProceed = async (explicitMode?: string) => {
    if (!calibration) {
      onNotify("先にキャリブレーションを実行するか、既存データを読み込んでください。", "warning");
      return;
    }
    const w = Number(homography.width);
    const h = Number(homography.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      onNotify("平面の幅と高さ（m）に正の数値を入力してください。", "warning");
      return;
    }
    if (!homography.output.trim()) {
      onNotify("出力先（.npy）を指定してください。", "warning");
      return;
    }
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.prepare_homography_image(homography.image, explicitMode ?? null);
      if (!res.ok) {
        onNotify(res.error || "基準画像の準備に失敗しました。", "danger");
        return;
      }
      if (res.needs_resolution_choice && res.image_size && res.calibration_size) {
        setMismatch({ imageSize: res.image_size, calibrationSize: res.calibration_size });
        return;
      }
      setMismatch(null);
      if (res.image_url && res.width && res.height) {
        onPreparedImage({ width: res.width, height: res.height, imageUrl: res.image_url });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleImportHomography = async () => {
    const api = await waitForApi();
    const res = await api.import_homography(homographyImport);
    if (!res.ok || !res.matrix) {
      onNotify(res.error || "読み込みに失敗しました。", "danger");
      return;
    }
    onLoadedCompletion({
      loaded: true,
      has_embedded_metadata: Boolean(res.has_embedded_metadata),
      matrix: res.matrix,
      matrix_text: res.matrix_text || "",
      output_path: res.output_path || homographyImport,
      txt_path: res.txt_path || "",
      txt_exists: Boolean(res.txt_exists),
      bundle_path: res.bundle_path || "",
      bundle_exists: Boolean(res.bundle_exists),
      warped_preview_url: "",
    });
  };

  const badgeStyles = {
    success: "bg-emerald-500/15 text-emerald-800 border-emerald-500/30",
    info: "bg-blue-500/15 text-blue-800 border-blue-500/30",
    warning: "bg-amber-500/15 text-amber-800 border-amber-500/30",
    danger: "bg-rose-500/15 text-rose-800 border-rose-500/30",
  };

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 grid grid-cols-[1fr_2fr] gap-4">
      {/* Left Column (1): Reference Image Drop + Thumbnail Preview */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col gap-3 min-h-0">
        <div className="flex items-center justify-between">
          <h2 className="text-[14px] font-bold text-slate-900">基準画像</h2>
          {preview && (
            <span className="text-[11px] font-mono text-slate-600 tabular-nums">
              {preview.w} × {preview.h} px
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handlePickImage()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragImage(true);
          }}
          onDragLeave={() => setDragImage(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragImage(false);
            const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
            if (f?.path) {
              setMismatch(null);
              onChangeHomography({ image: f.path });
            }
          }}
          className={[
            "btn-dropzone group flex-1 min-h-[220px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-3 overflow-hidden transition-all duration-150 cursor-pointer",
            dragImage
              ? "border-blue-500 bg-blue-500/10"
              : "border-slate-400/40 bg-white/35 hover:bg-white/60 hover:border-blue-400",
          ].join(" ")}
        >
          {preview ? (
            <img
              src={preview.url}
              alt="基準画像プレビュー"
              className="max-h-full max-w-full object-contain rounded-lg shadow-sm"
            />
          ) : (
            <div className="text-center space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-blue-500/15 group-hover:bg-blue-600/20 group-hover:scale-105 transition-transform duration-150 text-blue-600 flex items-center justify-center mx-auto">
                <ImageIcon className="w-5 h-5" />
              </div>
              <div className="text-[14px] font-semibold text-slate-800">
                基準画像を読み込む
              </div>
              <div className="text-[12px] text-slate-600">
                ここにドラッグ＆ドロップするか、クリックして選択
              </div>
              <div className="text-[11px] text-slate-400">PNG / JPG / BMP / TIFF</div>
            </div>
          )}
        </button>

        <div className="rounded-xl glass-subtle px-3 py-2 flex items-center gap-2">
          <span className="text-[11px] font-semibold text-slate-500 shrink-0">パス</span>
          <ScrollablePathInput
            value={homography.image}
            onChange={(e) => {
              setMismatch(null);
              onChangeHomography({ image: e.target.value });
            }}
            placeholder="基準画像のパス"
            className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-800 focus:outline-none"
          />
        </div>
      </div>

      {/* Right Column (3): Calibration Info + Size & Output + Actions */}
      <div className="min-h-0 flex flex-col gap-3.5">
        {calibration && (
          <div className="glass-panel rounded-2xl p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] font-bold text-slate-900">適用中のキャリブレーション</span>
              {calibration.rmse !== null && (
                <span
                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                    badgeStyles[calibration.rmse_quality_tone] || badgeStyles.info
                  }`}
                >
                  {calibration.rmse_quality_label}（RMSE {calibration.rmse.toFixed(4)} px）
                </span>
              )}
            </div>

            <div className="mt-2.5 grid grid-cols-3 gap-3 text-[12px]">
              <div className="rounded-xl glass-subtle px-3 py-2">
                <div className="text-[10px] text-slate-500">解像度</div>
                <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                  {calibration.width} × {calibration.height}
                </div>
              </div>
              <div className="rounded-xl glass-subtle px-3 py-2">
                <div className="text-[10px] text-slate-500">焦点距離</div>
                <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                  fx={calibration.fx.toFixed(1)}, fy={calibration.fy.toFixed(1)}
                </div>
              </div>
              <div className="rounded-xl glass-subtle px-3 py-2">
                <div className="text-[10px] text-slate-500">主点</div>
                <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                  cx={calibration.cx.toFixed(1)}, cy={calibration.cy.toFixed(1)}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setDetailsOpen(!detailsOpen)}
              className="btn-inline mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-slate-600"
            >
              {detailsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              詳細パラメータを表示
            </button>
            {detailsOpen && (
              <div className="mt-2 rounded-xl glass-subtle p-2.5 text-[11px] font-mono text-slate-700 space-y-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="shrink-0">読込元:</span>
                  <ScrollablePathText text={calibration.source_path} className="flex-1 min-w-0" />
                </div>
                <div>歪み: [{calibration.distortion.map((v) => v.toFixed(5)).join(", ")}]</div>
              </div>
            )}
          </div>
        )}

        {mismatch && (
          <div className="glass-panel rounded-2xl p-4 border border-amber-400/60 bg-amber-50/70">
            <div className="text-[13px] font-bold text-amber-900">
              基準画像とキャリブレーションの解像度が異なります
            </div>
            <p className="text-[12px] text-amber-800 mt-1">
              基準画像 {mismatch.imageSize[0]}×{mismatch.imageSize[1]} とキャリブレーション{" "}
              {mismatch.calibrationSize[0]}×{mismatch.calibrationSize[1]} のどちらに合わせるか選択してください。
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  onChangeResolutionChoice("calibration");
                  void handleProceed("calibration");
                }}
                className={`px-3 py-1.5 rounded-xl text-[12px] font-semibold border ${
                  resolutionChoice === "calibration"
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-white/80 text-slate-800 border-white"
                }`}
              >
                キャリブレーション解像度に合わせる
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangeResolutionChoice("reference");
                  void handleProceed("reference");
                }}
                className={`px-3 py-1.5 rounded-xl text-[12px] font-semibold border ${
                  resolutionChoice === "reference"
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-white/80 text-slate-800 border-white"
                }`}
              >
                基準画像の解像度に合わせる
              </button>
            </div>
          </div>
        )}

        <div className="glass-panel rounded-2xl p-4 flex-1 min-h-0 overflow-y-auto space-y-4">
          <h2 className="text-[14px] font-bold text-slate-900">実寸・出力先設定</h2>

          <div className="grid grid-cols-2 gap-4">
            <label className="text-[12px] font-medium text-slate-700">
              平面の幅 (m) — 左下→右下
              <input
                type="text"
                value={homography.width}
                onChange={(e) => onChangeHomography({ width: e.target.value })}
                placeholder="例: 2.0"
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
            <label className="text-[12px] font-medium text-slate-700">
              平面の高さ (m) — 左下→左上
              <input
                type="text"
                value={homography.height}
                onChange={(e) => onChangeHomography({ height: e.target.value })}
                placeholder="例: 1.5"
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
          </div>

          <div>
            <div className="text-[12px] font-medium text-slate-700 mb-1">
              出力先 (.npy) — 同階層に .txt と homography_bundle.npz も出力
            </div>
            <div className="flex items-center gap-2 rounded-xl glass-subtle px-3 py-1.5">
              <ScrollablePathInput
                value={homography.output}
                onChange={(e) => onChangeHomography({ output: e.target.value })}
                className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handlePickOutput()}
                className="btn-compact shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/80 hover:bg-white text-[12px] font-semibold text-slate-800"
              >
                <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
                参照
              </button>
            </div>
          </div>

          <div className="pt-3 border-t border-white/60">
            <div className="text-[12px] font-semibold text-slate-700 mb-1.5">
              既存のホモグラフィ行列 (.npy / .npz) を読み込む
            </div>
            <div className="flex items-center gap-2">
              <ScrollablePathInput
                value={homographyImport}
                onChange={(e) => onChangeImport(e.target.value)}
                placeholder="homography_matrix.npy / homography_bundle.npz"
                className="flex-1 min-w-0 rounded-xl glass-subtle px-3 py-1.5 text-[12px] font-mono text-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handlePickImport()}
                className="btn-compact shrink-0 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800"
              >
                参照
              </button>
              <button
                type="button"
                disabled={!homographyImport.trim()}
                onClick={() => void handleImportHomography()}
                className="btn-compact shrink-0 px-3.5 py-1.5 rounded-xl bg-white/85 hover:bg-white text-[12px] font-semibold text-slate-900 disabled:opacity-45"
              >
                読込
              </button>
            </div>
          </div>
        </div>

        <div className="glass-panel rounded-2xl px-4 py-3 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 rounded-xl bg-white/60 hover:bg-white/85 text-[13px] font-semibold text-slate-700"
          >
            キャリブレーションへ戻る
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleProceed()}
            className="px-6 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-50"
          >
            {busy ? "歪み補正を準備中..." : "四隅の選択へ進む"}
          </button>
        </div>
      </div>
    </div>
  );
};
