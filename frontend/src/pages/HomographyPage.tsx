import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, Image as ImageIcon } from "lucide-react";
import {
  CalibrationResult,
  DiagnosticStatus,
  HomographyCompletion,
  HomographyForm,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { NumericParamInput } from "../components/NumericParamInput";
import { ScrollablePathInput, ScrollablePathText } from "../components/ScrollablePath";

interface HomographyPageProps {
  calibration: CalibrationResult | null;
  homography: HomographyForm;
  fallbackHomography: HomographyForm;
  homographyImport: string;
  resolutionChoice: string;
  dropEnabled: boolean;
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
  fallbackHomography,
  homographyImport,
  resolutionChoice,
  dropEnabled,
  onChangeHomography,
  onChangeImport,
  onChangeResolutionChoice,
  onPreparedImage,
  onLoadedCompletion,
  onNotify,
  onBack,
}) => {
  const [busy, setBusy] = useState(false);
  const [dragImage, setDragImage] = useState(false);
  const [importDrag, setImportDrag] = useState(false);
  const [preview, setPreview] = useState<{ url: string; w: number; h: number } | null>(null);
  const [mismatch, setMismatch] = useState<{
    imageSize: [number, number];
    calibrationSize: [number, number];
    aspectRatioMismatch: boolean;
  } | null>(null);
  const planePreviewRef = useRef<HTMLDivElement | null>(null);
  const [planeBoxSize, setPlaneBoxSize] = useState<{ w: number; h: number }>({ w: 360, h: 160 });

  useEffect(() => {
    const el = planePreviewRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setPlaneBoxSize((prev) =>
          Math.abs(prev.w - rect.width) < 1 && Math.abs(prev.h - rect.height) < 1
            ? prev
            : { w: rect.width, h: rect.height }
        );
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
    if (!dropEnabled) return;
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
      onNotify(
        "対応していないファイル形式です（画像または .npy/.npz をドロップしてください）。",
        "warning"
      );
    });
  }, [dropEnabled, onChangeHomography, onChangeImport, onNotify]);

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
    const res = await api.pick_file("homography_folder", homography.output);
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
      onNotify("出力フォルダを指定してください。", "warning");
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
        setMismatch({
          imageSize: res.image_size,
          calibrationSize: res.calibration_size,
          aspectRatioMismatch: Boolean(res.aspect_ratio_mismatch),
        });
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
    try {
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
        diagnostics: res.diagnostics,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "danger");
    }
  };

  const diagBadgeStyles: Record<DiagnosticStatus, string> = {
    good: "bg-emerald-500/15 text-emerald-800 border-emerald-500/30",
    warn: "bg-amber-500/15 text-amber-800 border-amber-500/35",
    danger: "bg-rose-500/15 text-rose-800 border-rose-500/35",
    neutral: "bg-slate-500/10 text-slate-600 border-slate-400/30",
  };

  const diagCardStyles: Record<DiagnosticStatus, string> = {
    good: "glass-subtle",
    warn: "bg-amber-50/70 border border-amber-400/45",
    danger: "bg-rose-50/75 border border-rose-400/50",
    neutral: "glass-subtle",
  };

  const coeffChipStyles: Record<DiagnosticStatus, string> = {
    good: "bg-emerald-500/10 border border-emerald-500/30 text-emerald-900",
    warn: "bg-amber-500/15 border border-amber-500/40 text-amber-900",
    danger: "bg-rose-500/15 border border-rose-500/40 text-rose-900",
    neutral: "glass-subtle text-slate-900",
  };

  const fmtSigned = (value: number, digits: number) =>
    `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;

  const diag = calibration?.diagnostics;

  const rawW = Number(homography.width.trim());
  const rawH = Number(homography.height.trim());
  const hasValidPlaneSize =
    homography.width.trim() !== "" &&
    homography.height.trim() !== "" &&
    Number.isFinite(rawW) &&
    Number.isFinite(rawH) &&
    rawW > 0 &&
    rawH > 0;
  const planeWidthText = hasValidPlaneSize ? `${homography.width.trim()} m` : "— m";
  const planeHeightText = hasValidPlaneSize ? `${homography.height.trim()} m` : "— m";
  const svgW = Math.max(180, Math.round(planeBoxSize.w));
  const svgH = Math.max(100, Math.round(planeBoxSize.h));
  const padX = Math.min(svgW * 0.32, Math.max(70, planeHeightText.length * 8 + 22));
  const padY = 28;
  const maxBoxW = Math.max(40, svgW - padX * 2);
  const maxBoxH = Math.max(32, svgH - padY * 2);
  const rawPlaneRatio = hasValidPlaneSize ? rawW / rawH : 16 / 9;
  const clampedPlaneRatio = Math.max(0.2, Math.min(6.0, rawPlaneRatio));
  const isPlaneRatioClamped = hasValidPlaneSize && Math.abs(rawPlaneRatio - clampedPlaneRatio) > 1e-6;
  let rectW = maxBoxW;
  let rectH = maxBoxH;
  if (clampedPlaneRatio >= maxBoxW / maxBoxH) {
    rectW = maxBoxW;
    rectH = maxBoxW / clampedPlaneRatio;
  } else {
    rectH = maxBoxH;
    rectW = maxBoxH * clampedPlaneRatio;
  }
  const rectCenterX = svgW / 2;
  const rectCenterY = svgH / 2;
  const rectX = rectCenterX - rectW / 2;
  const rectY = rectCenterY - rectH / 2;

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 grid grid-cols-[1fr_2fr] gap-4">
      {/* Left Column (1): Reference Image (top) + Plane Size (bottom), matching CalibrationPage */}
      <div className="min-h-0 flex flex-col gap-4">
        <div className="glass-panel rounded-2xl p-4 flex-1 min-h-0 flex flex-col gap-2.5">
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
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setDragImage(false);
            }}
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
              "btn-dropzone group flex-1 min-h-[120px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-2.5 overflow-hidden transition-all duration-150 cursor-pointer",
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
              <div className="text-center space-y-1.5">
                <div className="w-11 h-11 rounded-2xl bg-blue-500/15 group-hover:bg-blue-600/20 group-hover:scale-105 transition-transform duration-150 text-blue-600 flex items-center justify-center mx-auto">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div className="text-[14px] font-semibold text-slate-800">
                  基準画像を読み込む
                </div>
                <div className="text-[12px] text-slate-600">
                  ここにドラッグ＆ドロップするか、クリックして選択
                </div>
                <div className="text-[11px] text-slate-500">PNG / JPG / BMP / TIFF</div>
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

        {/* Bottom Left: Plane Real-World Dimensions */}
        <div className="glass-panel rounded-2xl p-4 h-[44%] min-h-[210px] flex flex-col gap-3">
          <h2 className="text-[14px] font-bold text-slate-900 shrink-0">実寸設定</h2>

          <div className="grid grid-cols-2 gap-3 shrink-0">
            <label className="block text-[12px] font-medium text-slate-700">
              平面の幅 (m)
              <NumericParamInput
                value={homography.width}
                fallbackValue={fallbackHomography.width}
                allowEmpty
                onValueChange={(nextValue) => onChangeHomography({ width: nextValue })}
                placeholder="例: 2.0"
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
            <label className="block text-[12px] font-medium text-slate-700">
              平面の高さ (m)
              <NumericParamInput
                value={homography.height}
                fallbackValue={fallbackHomography.height}
                allowEmpty
                onValueChange={(nextValue) => onChangeHomography({ height: nextValue })}
                placeholder="例: 1.5"
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </label>
          </div>

          <div
            ref={planePreviewRef}
            className="flex-1 min-h-[88px] rounded-xl glass-subtle relative overflow-hidden"
          >
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="w-full h-full block select-none"
              role="img"
              aria-label={`設定平面プレビュー ${planeWidthText} × ${planeHeightText}`}
            >
              {/* Plane rectangle */}
              <rect
                x={rectX}
                y={rectY}
                width={rectW}
                height={rectH}
                rx={4}
                fill={hasValidPlaneSize ? "rgba(37, 99, 235, 0.10)" : "rgba(148, 163, 184, 0.08)"}
                stroke={hasValidPlaneSize ? "#2563eb" : "#94a3b8"}
                strokeWidth={1.75}
                strokeDasharray={hasValidPlaneSize ? undefined : "5 4"}
              />

              {/* Width dimension line (bottom) */}
              <g stroke="#64748b" strokeWidth={1.1}>
                <line x1={rectX} y1={rectY + rectH + 9} x2={rectX + rectW} y2={rectY + rectH + 9} />
                <line x1={rectX} y1={rectY + rectH + 5.5} x2={rectX} y2={rectY + rectH + 12.5} />
                <line
                  x1={rectX + rectW}
                  y1={rectY + rectH + 5.5}
                  x2={rectX + rectW}
                  y2={rectY + rectH + 12.5}
                />
              </g>
              <text
                x={rectCenterX}
                y={rectY + rectH + 24}
                textAnchor="middle"
                className="fill-slate-800 font-mono text-[12px] font-semibold"
              >
                {planeWidthText}
              </text>

              {/* Height dimension line (left) */}
              <g stroke="#64748b" strokeWidth={1.1}>
                <line x1={rectX - 9} y1={rectY} x2={rectX - 9} y2={rectY + rectH} />
                <line x1={rectX - 12.5} y1={rectY} x2={rectX - 5.5} y2={rectY} />
                <line x1={rectX - 12.5} y1={rectY + rectH} x2={rectX - 5.5} y2={rectY + rectH} />
              </g>
              <text
                x={rectX - 16}
                y={rectCenterY + 4}
                textAnchor="end"
                className="fill-slate-800 font-mono text-[12px] font-semibold"
              >
                {planeHeightText}
              </text>
            </svg>
            {isPlaneRatioClamped && (
              <span className="absolute right-2.5 bottom-1 text-[10px] text-slate-500">
                ※表示比を枠内に調整中
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right Column (2): 1. Output Folder | 2. Calibration Diagnostics | 3. Existing Data | 4. Actions */}
      <div className="min-h-0 flex flex-col gap-[13px]">
        {/* 1. Output Folder */}
        <div className="glass-panel rounded-2xl px-4 py-2.5 shrink-0 flex items-center gap-3">
          <span className="w-[84px] text-[13px] font-bold text-slate-800 shrink-0">出力フォルダ</span>
          <ScrollablePathInput
            value={homography.output}
            onChange={(e) => onChangeHomography({ output: e.target.value })}
            placeholder="出力フォルダを選択"
            className="flex-1 min-w-0 rounded-xl glass-subtle px-3 py-1.5 text-[12px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
          />
          <button
            type="button"
            onClick={() => void handlePickOutput()}
            className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
            参照
          </button>
        </div>

        {/* 2. Calibration Diagnostics */}
        {calibration && diag ? (
          <div className="glass-panel rounded-2xl p-4 flex-1 min-h-0 overflow-y-auto flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 shrink-0">
              <h2 className="text-[14px] font-bold text-slate-900 shrink-0">
                適用中のキャリブレーション
              </h2>
              <div className="flex items-center gap-1.5 min-w-0 max-w-[65%] rounded-lg glass-subtle px-2.5 py-1 text-[11px] font-mono text-slate-700">
                <span className="shrink-0 font-sans font-semibold text-slate-500">読込元</span>
                <ScrollablePathText text={calibration.source_path} className="flex-1 min-w-0" />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {/* 1. Resolution & HFOV */}
              <div className="rounded-xl glass-subtle px-3 py-2.5 flex flex-col justify-between gap-1.5">
                <div className="text-[11px] font-medium text-slate-600">
                  解像度・理論水平画角 (HFOV)
                </div>
                <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                  {calibration.width} × {calibration.height} px
                </div>
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  HFOV {diag.hfov_deg.toFixed(1)}°
                </div>
              </div>

              {/* 2. Reprojection Error (RMSE) */}
              <div
                className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                  diagCardStyles[diag.rmse.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    再投影誤差 (RMSE)
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      diagBadgeStyles[diag.rmse.status]
                    }`}
                  >
                    {diag.rmse.label}
                  </span>
                </div>
                <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                  {diag.rmse.width_ratio_pct !== null
                    ? `${diag.rmse.width_ratio_pct.toFixed(3)}%`
                    : "未記録"}
                </div>
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  {diag.rmse.px !== null ? `(${diag.rmse.px.toFixed(4)} px)` : "データ未収録"}
                </div>
              </div>

              {/* 3. Focal Length & Aspect Diff */}
              <div
                className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                  diagCardStyles[diag.focal_aspect.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    焦点距離・縦横ズレ
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      diagBadgeStyles[diag.focal_aspect.status]
                    }`}
                  >
                    {diag.focal_aspect.label}
                  </span>
                </div>
                <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                  ズレ {fmtSigned(diag.focal_aspect.diff_pct, 2)}%
                </div>
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  fx={calibration.fx.toFixed(1)}, fy={calibration.fy.toFixed(1)}
                </div>
              </div>

              {/* 4. Principal Point & Center Offset */}
              <div
                className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                  diagCardStyles[diag.principal_point.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    主点・中心ズレ
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      diagBadgeStyles[diag.principal_point.status]
                    }`}
                  >
                    {diag.principal_point.label}
                  </span>
                </div>
                <div className="font-mono font-semibold text-[12px] text-slate-900 tabular-nums leading-snug">
                  <div>
                    横 {fmtSigned(diag.principal_point.dx_pct, 2)}% (
                    {fmtSigned(diag.principal_point.dx_px, 1)} px)
                  </div>
                  <div>
                    縦 {fmtSigned(diag.principal_point.dy_pct, 2)}% (
                    {fmtSigned(diag.principal_point.dy_px, 1)} px)
                  </div>
                </div>
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  cx={calibration.cx.toFixed(1)}, cy={calibration.cy.toFixed(1)}
                </div>
              </div>

              {/* 5. Radial Distortion Monotonicity */}
              <div
                className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                  diagCardStyles[diag.radial_monotonicity.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    放射歪みの単調性
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      diagBadgeStyles[diag.radial_monotonicity.status]
                    }`}
                  >
                    {diag.radial_monotonicity.label}
                  </span>
                </div>
                <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                  最小微分値 {diag.radial_monotonicity.min_derivative.toFixed(3)}
                </div>
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  最大正規化半径 r={diag.radial_monotonicity.max_radius.toFixed(3)}
                </div>
              </div>

              {/* 6. Tangential Distortion Edge Shift */}
              <div
                className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                  diagCardStyles[diag.tangential_shift.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    接線歪み 端シフト量
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      diagBadgeStyles[diag.tangential_shift.status]
                    }`}
                  >
                    {diag.tangential_shift.label}
                  </span>
                </div>
                <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                  {diag.tangential_shift.width_ratio_pct.toFixed(3)}%
                </div>
                <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                  最大 {diag.tangential_shift.max_shift_px.toFixed(2)} px
                </div>
              </div>
            </div>

            {/* Distortion Coefficients (k1, k2, p1, p2, k3) */}
            <div className="shrink-0 space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-600">歪み係数</div>
              <div className="grid grid-cols-5 gap-2">
                {(
                  [
                    { name: "k1", value: diag.distortion_named.k1, status: "neutral" as DiagnosticStatus },
                    { name: "k2", value: diag.distortion_named.k2, status: "neutral" as DiagnosticStatus },
                    {
                      name: "p1",
                      value: diag.distortion_named.p1,
                      status: diag.tangential_coeffs.p1_status,
                    },
                    {
                      name: "p2",
                      value: diag.distortion_named.p2,
                      status: diag.tangential_coeffs.p2_status,
                    },
                    { name: "k3", value: diag.distortion_named.k3, status: "neutral" as DiagnosticStatus },
                  ] as const
                ).map((coeff) => (
                  <div
                    key={coeff.name}
                    className={`rounded-xl px-2.5 py-2 text-center ${coeffChipStyles[coeff.status]}`}
                  >
                    <div className="text-[10px] font-mono font-semibold opacity-75">
                      {coeff.name}
                    </div>
                    <div className="text-[12px] font-mono font-semibold tabular-nums mt-0.5">
                      {fmtSigned(coeff.value, 5)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="glass-panel rounded-2xl p-4 flex-1 min-h-0 flex items-center justify-center text-[13px] text-slate-500">
            適用中のキャリブレーションデータがありません
          </div>
        )}

        {mismatch && (
          <div className="glass-panel rounded-2xl p-4 shrink-0 border border-amber-400/60 bg-amber-50/70">
            <div className="text-[13px] font-bold text-amber-900">
              基準画像とキャリブレーションの解像度が異なります
            </div>
            <p className="text-[12px] text-amber-800 mt-1">
              基準画像 {mismatch.imageSize[0]}×{mismatch.imageSize[1]} とキャリブレーション{" "}
              {mismatch.calibrationSize[0]}×{mismatch.calibrationSize[1]} のどちらに合わせるか選択してください。
            </p>
            {mismatch.aspectRatioMismatch && (
              <p className="text-[11px] font-semibold text-rose-800 mt-1">
                ※ アスペクト比が異なります（例: 16:9 動画と 4:3 写真）。通常の拡大・縮小では歪みが破綻するため「センサー中央クロップ（アスペクト比維持）」を推奨します。
              </p>
            )}
            <div className="mt-2.5 flex flex-wrap gap-2">
              {mismatch.aspectRatioMismatch && (
                <button
                  type="button"
                  onClick={() => {
                    onChangeResolutionChoice("center_crop");
                    void handleProceed("center_crop");
                  }}
                  className={`px-3 py-1.5 rounded-xl text-[12px] font-semibold border ${
                    resolutionChoice === "center_crop"
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-white/85 text-slate-900 border-amber-400/60"
                  }`}
                >
                  センサー中央クロップ（アスペクト比維持）
                </button>
              )}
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

        {/* 3. Existing Homography Data (1-row independent bar) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setImportDrag(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setImportDrag(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setImportDrag(false);
            const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
            if (f?.path) onChangeImport(f.path);
          }}
          className={[
            "glass-panel rounded-2xl px-4 py-2.5 shrink-0 flex items-center gap-2.5 transition-colors duration-150",
            importDrag ? "ring-2 ring-blue-500/60 bg-blue-50/70" : "",
          ].join(" ")}
        >
          <span className="w-[84px] text-[13px] font-bold text-slate-800 shrink-0">既存データ</span>
          <ScrollablePathInput
            value={homographyImport}
            onChange={(e) => onChangeImport(e.target.value)}
            placeholder=".npy / .npz"
            className="flex-1 min-w-0 rounded-xl glass-subtle px-3 py-1.5 text-[12px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
          />
          <button
            type="button"
            onClick={() => void handlePickImport()}
            className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
            参照
          </button>
          <button
            type="button"
            disabled={!homographyImport.trim()}
            onClick={() => void handleImportHomography()}
            className="btn-compact shrink-0 px-3.5 py-1.5 rounded-xl bg-white/85 hover:bg-white text-[12px] font-semibold text-slate-900 border border-white/80 disabled:opacity-45"
          >
            読込
          </button>
        </div>

        {/* 4. Navigation Actions */}
        <div className="glass-panel rounded-2xl px-4 py-3 shrink-0 flex items-center justify-between">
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
            onClick={() => void handleProceed(mismatch ? resolutionChoice : undefined)}
            className="px-6 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-50"
          >
            {busy ? "歪み補正を準備中..." : "四隅の選択へ進む"}
          </button>
        </div>
      </div>
    </div>
  );
};
