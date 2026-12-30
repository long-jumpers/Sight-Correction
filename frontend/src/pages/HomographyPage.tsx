import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, Film, FolderOpen, Image as ImageIcon, Images } from "lucide-react";
import {
  CalibrationResult,
  DiagnosticStatus,
  HomographyForm,
  VideoPickerSession,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { CalibrationFramesModal } from "../components/CalibrationFramesModal";
import { NumericParamInput } from "../components/NumericParamInput";
import {
  ResolutionMismatchModal,
  ResolutionMismatchMode,
} from "../components/ResolutionMismatchModal";
import { ScrollablePathInput, ScrollablePathText } from "../components/ScrollablePath";
import { VideoFramePickerModal } from "../components/VideoFramePickerModal";
import { GlassPanel } from "../components/GlassPanel";
import { useStagedReveal } from "../hooks/useStagedReveal";
import { loadAndDecodeImage } from "../utils/decodedImageCache";

interface HomographyPageProps {
  active?: boolean;
  calibration: CalibrationResult | null;
  homography: HomographyForm;
  fallbackHomography: HomographyForm;
  resolutionChoice: string;
  dropEnabled: boolean;
  onChangeHomography: (patch: Partial<HomographyForm>) => void;
  onChangeResolutionChoice: (mode: string) => void;
  onPreparedImage: (info: { width: number; height: number; imageUrl: string }) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBack: () => void;
}

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff"];
const VIDEO_EXTS = [".mp4", ".avi", ".mov", ".mkv", ".m4v"];
const ALL_MEDIA_EXTS = [...IMAGE_EXTS, ...VIDEO_EXTS];

function isVideoFilePath(path: string): boolean {
  const low = path.trim().toLowerCase();
  return VIDEO_EXTS.some((ext) => low.endsWith(ext));
}

interface RefPreviewInfo {
  url: string;
  w: number;
  h: number;
  isVideo: boolean;
  frameIndex: number;
  frameCount: number;
  fps: number;
}

// ImageServer keeps a single "reference_preview" slot (no-store), so only cache the single latest key.
const MAX_REF_PREVIEW_CACHE = 1;
const refPreviewCache = new Map<string, RefPreviewInfo>();

function setBoundedRefCache(key: string, value: RefPreviewInfo): void {
  if (refPreviewCache.has(key)) {
    refPreviewCache.delete(key);
  }
  refPreviewCache.set(key, value);
  while (refPreviewCache.size > MAX_REF_PREVIEW_CACHE) {
    const oldestKey = refPreviewCache.keys().next().value;
    if (oldestKey === undefined) break;
    refPreviewCache.delete(oldestKey);
  }
}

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

const COEFF_CHIP_STYLES: Record<DiagnosticStatus, string> = {
  good: "bg-emerald-500/10 border border-emerald-500/30 text-emerald-900",
  warn: "bg-amber-500/15 border border-amber-500/40 text-amber-900",
  danger: "bg-rose-500/15 border border-rose-500/40 text-rose-900",
  neutral: "glass-subtle text-slate-900",
};

const fmtSigned = (value: number, digits: number) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;

export const HomographyPage: React.FC<HomographyPageProps> = React.memo(({
  active = true,
  calibration,
  homography,
  fallbackHomography,
  resolutionChoice,
  dropEnabled,
  onChangeHomography,
  onChangeResolutionChoice,
  onPreparedImage,
  onNotify,
  onBack,
}) => {
  const [busy, setBusy] = useState(false);
  const [savingUndistorted, setSavingUndistorted] = useState(false);
  const [dragImage, setDragImage] = useState(false);
  const [framePickerOpen, setFramePickerOpen] = useState(false);
  const [calFramesOpen, setCalFramesOpen] = useState(false);
  const handleCloseCalFrames = useCallback(() => setCalFramesOpen(false), []);
  const adoptedFrameCount = calibration?.selected_frame_indices?.length ?? 0;
  const hasAdoptedFrames = adoptedFrameCount > 0;
  const revealState = useStagedReveal(2, active);
  const [videoSession, setVideoSession] = useState<VideoPickerSession | null>(null);
  const preloadSeqRef = useRef(0);
  const lastPreloadedPathRef = useRef("");
  const immediatePreviewKeyRef = useRef("");
  const currentFrameIndex = Math.max(0, Math.round(Number(homography.frame_index) || 0));

  const triggerVideoPreload = useCallback((rawPath: string) => {
    const trimmed = rawPath.trim();
    if (!trimmed || !isVideoFilePath(trimmed)) {
      lastPreloadedPathRef.current = "";
      preloadSeqRef.current += 1;
      setVideoSession(null);
      return;
    }
    const norm = trimmed.replace(/\//g, "\\").toLowerCase();
    if (norm === lastPreloadedPathRef.current) {
      return;
    }
    lastPreloadedPathRef.current = norm;
    const seq = ++preloadSeqRef.current;
    void waitForApi()
      .then((api) => api.prepare_video_picker(trimmed))
      .then((res) => {
        if (preloadSeqRef.current !== seq) return;
        if (res.ok && res.token && res.stream_url) {
          setVideoSession(res as VideoPickerSession);
        } else {
          if (lastPreloadedPathRef.current === norm) {
            lastPreloadedPathRef.current = "";
          }
          setVideoSession(null);
        }
      })
      .catch(() => {
        if (lastPreloadedPathRef.current === norm) {
          lastPreloadedPathRef.current = "";
        }
        if (preloadSeqRef.current === seq) {
          setVideoSession(null);
        }
      });
  }, []);
  const [preview, setPreview] = useState<RefPreviewInfo | null>(
    () => refPreviewCache.get(`${homography.image.trim()}::${currentFrameIndex}`) ?? null
  );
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
      immediatePreviewKeyRef.current = "";
      setPreview(null);
      return;
    }
    const cacheKey = `${raw}::${currentFrameIndex}`;
    const cached = refPreviewCache.get(cacheKey);
    if (cached) {
      immediatePreviewKeyRef.current = "";
      setPreview(cached);
      return;
    }
    let cancelled = false;
    const isImmediate = cacheKey === immediatePreviewKeyRef.current;
    if (isImmediate) immediatePreviewKeyRef.current = "";
    const delay = isImmediate ? 0 : 150;
    const timer = window.setTimeout(() => {
      waitForApi()
        .then((api) => api.preview_reference_image(raw, currentFrameIndex))
        .then(async (res) => {
          if (cancelled) return;
          if (res.ok && res.preview_url) {
            const info: RefPreviewInfo = {
              url: res.preview_url,
              w: res.width || 0,
              h: res.height || 0,
              isVideo: Boolean(res.is_video),
              frameIndex: typeof res.frame_index === "number" ? res.frame_index : currentFrameIndex,
              frameCount: typeof res.frame_count === "number" ? res.frame_count : 0,
              fps: typeof res.fps === "number" ? res.fps : 0,
            };
            const preImg = new Image();
            preImg.src = info.url;
            if (typeof preImg.decode === "function") {
              await preImg.decode().catch(() => undefined);
            }
            if (cancelled) return;
            setBoundedRefCache(`${raw}::${info.frameIndex}`, info);
            setPreview(info);
            if (info.isVideo && info.frameIndex !== currentFrameIndex) {
              onChangeHomography({ frame_index: info.frameIndex });
            }
          } else if (!res.ok) {
            refPreviewCache.delete(cacheKey);
            setPreview(null);
          }
        })
        .catch(() => {});
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [homography.image, currentFrameIndex, onChangeHomography]);

  useEffect(() => {
    triggerVideoPreload(homography.image);
  }, [homography.image, triggerVideoPreload]);

  useEffect(() => {
    if (!dropEnabled || framePickerOpen || mismatch !== null) return;
    return subscribeFileDrops((paths) => {
      for (const p of paths) {
        const low = p.toLowerCase();
        if (ALL_MEDIA_EXTS.some((ext) => low.endsWith(ext))) {
          setMismatch(null);
          setFramePickerOpen(false);
          immediatePreviewKeyRef.current = `${p.trim()}::0`;
          if (isVideoFilePath(p)) {
            triggerVideoPreload(p);
          } else {
            preloadSeqRef.current += 1;
            setVideoSession(null);
          }
          onChangeHomography({ image: p, frame_index: 0 });
          return;
        }
      }
      onNotify(
        "対応していないファイル形式です（PNG / JPG / BMP / TIFF / MP4 / AVI / MOV / MKV をドロップしてください）。",
        "warning"
      );
    });
  }, [dropEnabled, framePickerOpen, onChangeHomography, onNotify, triggerVideoPreload]);

  const handlePickImage = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("image", homography.image);
    if (!res.ok) {
      if (res.error) onNotify(res.error, "warning");
      return;
    }
    if (!res.cancelled && res.path) {
      setMismatch(null);
      setFramePickerOpen(false);
      immediatePreviewKeyRef.current = `${res.path.trim()}::0`;
      if (isVideoFilePath(res.path)) {
        triggerVideoPreload(res.path);
      } else {
        preloadSeqRef.current += 1;
        setVideoSession(null);
      }
      onChangeHomography({ image: res.path, frame_index: 0 });
    }
  };

  const handleConfirmFrame = useCallback(
    (nextIdx: number) => {
      setMismatch(null);
      immediatePreviewKeyRef.current = `${homography.image.trim()}::${nextIdx}`;
      onChangeHomography({ frame_index: nextIdx });
      setFramePickerOpen(false);
    },
    [homography.image, onChangeHomography]
  );
  const handleCloseFramePicker = useCallback(() => setFramePickerOpen(false), []);
  const handleCancelMismatch = useCallback(() => setMismatch(null), []);
  const handleProceedRef = useRef<(explicitMode?: string) => Promise<void>>(async () => undefined);
  const handleSelectResolution = useCallback(
    (mode: ResolutionMismatchMode) => {
      onChangeResolutionChoice(mode);
      void handleProceedRef.current(mode);
    },
    [onChangeResolutionChoice]
  );

  const handlePickOutput = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("homography_folder", homography.output);
    if (res.ok && !res.cancelled && res.path) onChangeHomography({ output: res.path });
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
      const res = await api.prepare_homography_image(
        homography.image,
        explicitMode ?? null,
        currentFrameIndex
      );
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
        // Pre-decode image BEFORE transitioning to Phase 2 so the 4K decode never collides with the reveal animation
        await loadAndDecodeImage(res.image_url).catch(() => undefined);
        onPreparedImage({ width: res.width, height: res.height, imageUrl: res.image_url });
      }
    } finally {
      setBusy(false);
    }
  };
  handleProceedRef.current = handleProceed;

  const handleSaveUndistorted = async () => {
    if (!homography.image.trim() || savingUndistorted) return;
    setSavingUndistorted(true);
    try {
      const api = await waitForApi();
      const res = await api.save_undistorted_image(
        homography.image,
        resolutionChoice,
        "",
        currentFrameIndex
      );
      if (!res.ok) {
        onNotify(res.error || "歪み補正画像の保存に失敗しました。", "warning");
        return;
      }
      if (!res.cancelled && res.path) {
        onNotify(`歪み補正画像を保存しました: ${res.path}`, "success");
      }
    } finally {
      setSavingUndistorted(false);
    }
  };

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
        <GlassPanel
          revealIndex={0}
          revealState={revealState}
          outerClassName="flex-1 min-h-0"
          className="rounded-2xl p-4 flex flex-col gap-2.5"
        >
          <div className="h-7 shrink-0 flex items-center justify-between gap-2 px-1">
            {preview || isVideoFilePath(homography.image) ? (
              <>
                <span
                  key={preview ? preview.url : "ref-meta"}
                  className="text-[11px] font-mono text-slate-600 tabular-nums animate-media-meta-in"
                >
                  {preview ? `${preview.w} × ${preview.h} px` : ""}
                  {(preview?.isVideo || isVideoFilePath(homography.image)) &&
                    ` · #${currentFrameIndex}${
                      preview && preview.frameCount > 0 ? ` / ${preview.frameCount - 1}` : ""
                    }`}
                </span>
                {(preview?.isVideo || isVideoFilePath(homography.image)) && (
                  <button
                    key={`picker-${homography.image.trim()}`}
                    type="button"
                    onClick={() => setFramePickerOpen(true)}
                    className="btn-compact inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg glass-subtle hover:bg-white text-[11px] font-sans font-semibold text-slate-700 animate-media-meta-in"
                  >
                    <Film className="w-3.5 h-3.5 text-blue-600" />
                    フレーム選択
                  </button>
                )}
              </>
            ) : (
              <span className="text-[13px] font-bold text-slate-800">基準画像・動画</span>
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
                const low = f.path.toLowerCase();
                if (!ALL_MEDIA_EXTS.some((ext) => low.endsWith(ext))) {
                  onNotify(
                    "対応していないファイル形式です（PNG / JPG / BMP / TIFF / MP4 / AVI / MOV / MKV を選択してください）。",
                    "warning"
                  );
                  return;
                }
                setMismatch(null);
                setFramePickerOpen(false);
                immediatePreviewKeyRef.current = `${f.path.trim()}::0`;
                if (isVideoFilePath(f.path)) {
                  triggerVideoPreload(f.path);
                } else {
                  preloadSeqRef.current += 1;
                  setVideoSession(null);
                }
                onChangeHomography({ image: f.path, frame_index: 0 });
              }
            }}
            className={[
              "btn-dropzone group flex-1 min-h-[120px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-2.5 overflow-hidden transition-[background-color,border-color] duration-150 cursor-pointer",
              dragImage
                ? "border-blue-500 bg-blue-500/10"
                : "border-slate-400/40 bg-white/35 hover:bg-white/60 hover:border-blue-400",
            ].join(" ")}
          >
            {preview ? (
              <img
                key={preview.url}
                src={preview.url}
                alt="基準画像プレビュー"
                decoding="async"
                className="max-h-full max-w-full object-contain rounded-lg shadow-sm animate-media-thumb-in"
              />
            ) : (
              <div className="text-center space-y-1.5">
                <div className="w-11 h-11 rounded-2xl bg-blue-500/15 group-hover:bg-blue-600/20 group-hover:scale-105 transition-transform duration-150 text-blue-600 flex items-center justify-center mx-auto">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div className="text-[14px] font-semibold text-slate-800">
                  基準画像・動画を読み込む
                </div>
                <div className="text-[11px] text-slate-500">
                  PNG / JPG / BMP / TIFF / MP4 / AVI / MOV / MKV
                </div>
              </div>
            )}
          </button>

          <div className="rounded-xl glass-subtle px-3 py-1.5 flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-semibold text-slate-500 shrink-0">パス</span>
            <ScrollablePathInput
              value={homography.image}
              onChange={(e) => {
                setMismatch(null);
                setFramePickerOpen(false);
                onChangeHomography({ image: e.target.value, frame_index: 0 });
              }}
              placeholder="基準画像または動画のパス"
              className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-800 focus:outline-none"
            />
          </div>
        </GlassPanel>

        {/* Bottom Left: Plane Real-World Dimensions */}
        <GlassPanel
          revealIndex={1}
          revealState={revealState}
          outerClassName="h-[44%] min-h-[210px]"
          className="rounded-2xl p-4 flex flex-col gap-3"
        >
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
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono tabular-nums text-slate-900 focus:outline-none focus:border-blue-400/75"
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
                className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono tabular-nums text-slate-900 focus:outline-none focus:border-blue-400/75"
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
        </GlassPanel>
      </div>

      {/* Right Column (2): 1. Output Folder | 2. Calibration Diagnostics | 3. Existing Data | 4. Actions */}
      <div className="min-h-0 flex flex-col gap-[13px]">
        {/* 1. Output Folder */}
        <GlassPanel
          revealIndex={2}
          revealState={revealState}
          outerClassName="shrink-0"
          className="rounded-2xl px-4 py-2.5 flex items-center gap-3"
        >
          <span className="w-[84px] text-[13px] font-bold text-slate-800 shrink-0">出力フォルダ</span>
          <ScrollablePathInput
            value={homography.output}
            onChange={(e) => onChangeHomography({ output: e.target.value })}
            placeholder="出力フォルダを選択"
            className="flex-1 min-w-0 rounded-xl glass-subtle px-3 py-1.5 text-[12px] font-mono text-slate-900 focus:outline-none focus:border-blue-400/75"
          />
          <button
            type="button"
            onClick={() => void handlePickOutput()}
            className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
            参照
          </button>
        </GlassPanel>

        {/* 2. Calibration Diagnostics */}
        {calibration && diag ? (
          <GlassPanel
            revealIndex={3}
            revealState={revealState}
            outerClassName="flex-1 min-h-0"
            className="rounded-2xl overflow-hidden"
          >
            <div className="h-full w-full p-4 overflow-y-auto flex flex-col gap-3">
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
                  DIAG_CARD_STYLES[diag.rmse.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    再投影誤差 (RMSE)
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      DIAG_BADGE_STYLES[diag.rmse.status]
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
                  DIAG_CARD_STYLES[diag.focal_aspect.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    焦点距離・縦横ズレ
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      DIAG_BADGE_STYLES[diag.focal_aspect.status]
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
                  DIAG_CARD_STYLES[diag.principal_point.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    主点・中心ズレ
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      DIAG_BADGE_STYLES[diag.principal_point.status]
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
                  DIAG_CARD_STYLES[diag.radial_monotonicity.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    放射歪みの単調性
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      DIAG_BADGE_STYLES[diag.radial_monotonicity.status]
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
                  DIAG_CARD_STYLES[diag.tangential_shift.status]
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-slate-600 truncate">
                    接線歪み 端シフト量
                  </span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      DIAG_BADGE_STYLES[diag.tangential_shift.status]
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
                    className={`rounded-xl px-2.5 py-2 text-center ${COEFF_CHIP_STYLES[coeff.status]}`}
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

            {/* Calibration Frames & Save Undistorted Image Actions */}
            <div className="mt-auto pt-2 border-t border-white/60 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={!hasAdoptedFrames}
                title={
                  !hasAdoptedFrames
                    ? "このデータには採用フレーム情報が記録されていません"
                    : "キャリブレーションで採用されたフレームを確認・一括保存"
                }
                onClick={() => setCalFramesOpen(true)}
                className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white/80 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/85 disabled:opacity-45"
              >
                <Images className="w-3.5 h-3.5 text-blue-600" />
                {hasAdoptedFrames ? `採用フレームを確認 (${adoptedFrameCount})` : "採用フレームを確認"}
              </button>
              <button
                type="button"
                disabled={!homography.image.trim() || savingUndistorted}
                title={
                  !homography.image.trim() ? "基準画像を選択すると保存できます" : undefined
                }
                onClick={() => void handleSaveUndistorted()}
                className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white/80 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/85 disabled:opacity-45"
              >
                <Download className="w-3.5 h-3.5 text-blue-600" />
                {savingUndistorted ? "保存中..." : "歪み補正画像を保存"}
              </button>
            </div>
            </div>
          </GlassPanel>
        ) : (
          <GlassPanel
            revealIndex={3}
            revealState={revealState}
            outerClassName="flex-1 min-h-0"
            className="rounded-2xl p-4 flex items-center justify-center text-[13px] text-slate-500"
          >
            適用中のキャリブレーションデータがありません
          </GlassPanel>
        )}

        {/* 3. Navigation Actions */}
        <GlassPanel
          revealIndex={4}
          revealState={revealState}
          outerClassName="shrink-0"
          className="rounded-2xl px-4 py-3 flex items-center justify-between"
        >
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
        </GlassPanel>
      </div>
      <ResolutionMismatchModal
        open={mismatch !== null}
        info={mismatch}
        selectedChoice={resolutionChoice}
        busy={busy}
        onSelect={handleSelectResolution}
        onCancel={handleCancelMismatch}
      />

      <VideoFramePickerModal
        open={framePickerOpen}
        videoPath={homography.image.trim()}
        initialFrameIndex={currentFrameIndex}
        initialFrameCount={preview?.frameCount ?? 0}
        initialFps={preview?.fps ?? 0}
        initialPreviewUrl={preview?.url ?? ""}
        preloadedSession={videoSession}
        onConfirm={handleConfirmFrame}
        onClose={handleCloseFramePicker}
      />

      <CalibrationFramesModal
        open={calFramesOpen}
        calibration={calibration}
        onNotify={onNotify}
        onClose={handleCloseCalFrames}
      />
    </div>
  );
});
