import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderOpen,
  Images,
  Loader2,
  X,
} from "lucide-react";
import {
  CalibrationCornerEntry,
  CalibrationResult,
  subscribeCalExportEvents,
  subscribeCalFramesEvents,
  waitForApi,
} from "../api/bridge";
import { useModalPresence } from "../hooks/useModalPresence";
import { ConflictModalInfo, OverwriteConflictModal } from "./OverwriteConflictModal";
import { SegmentedSwitch } from "./SegmentedSwitch";

const EXPORT_FORMAT_OPTIONS = [
  { value: "jpg" as const, label: "JPEG" },
  { value: "png" as const, label: "PNG" },
];

interface CalibrationFramesModalProps {
  open: boolean;
  calibration: CalibrationResult | null;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onClose: () => void;
}

function computeConvexHull(points: [number, number][]): [number, number][] {
  if (points.length < 3) return points;
  const sorted = [...points].sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

const CharucoSvgOverlay: React.FC<{
  entry?: CalibrationCornerEntry | null;
  width: number;
  height: number;
  showIds?: boolean;
}> = React.memo(({ entry, width, height, showIds = false }) => {
  const hullPoints = useMemo(() => {
    if (!entry || entry.corners.length < 3) return "";
    return computeConvexHull(entry.corners)
      .map(([x, y]) => `${x},${y}`)
      .join(" ");
  }, [entry]);

  if (!entry || entry.corners.length === 0 || width <= 0 || height <= 0) {
    return null;
  }

  const maxDim = Math.max(width, height);
  const strokeW = Math.max(2, maxDim / 420);
  const radius = Math.max(4, maxDim / 200);
  const ringW = Math.max(1.5, radius * 0.45);
  const fontSize = Math.max(14, maxDim / 68);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      className="absolute inset-0 w-full h-full pointer-events-none select-none"
      aria-hidden="true"
    >
      {hullPoints && (
        <polygon
          points={hullPoints}
          fill="none"
          stroke="#00e676"
          strokeWidth={strokeW}
          strokeLinejoin="round"
        />
      )}
      {entry.corners.map(([x, y], i) => (
        <g key={entry.ids[i] ?? i}>
          <circle
            cx={x}
            cy={y}
            r={radius}
            fill="#00e676"
            stroke="#0f172a"
            strokeWidth={ringW}
          />
          {showIds && entry.ids[i] !== undefined && (
            <text
              x={x + radius + 5}
              y={y - radius - 3}
              fontSize={fontSize}
              fontFamily="ui-monospace, monospace"
              fontWeight="700"
              fill="#f0fdf4"
              stroke="#0f172a"
              strokeWidth={Math.max(3, fontSize * 0.22)}
              paintOrder="stroke"
            >
              {entry.ids[i]}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
});

export const CalibrationFramesModal: React.FC<CalibrationFramesModalProps> = React.memo(({
  open,
  calibration,
  onNotify,
  onClose,
}) => {
  const { rendered, visible } = useModalPresence(open, 190);
  const [videoOverride, setVideoOverride] = useState("");
  const [videoMissing, setVideoMissing] = useState(false);
  const [exportFormat, setExportFormat] = useState<"jpg" | "png">("jpg");
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ saved: number; total: number } | null>(null);
  const [pendingExport, setPendingExport] = useState<{
    parentDir: string;
    conflict: ConflictModalInfo;
  } | null>(null);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [cornerMap, setCornerMap] = useState<Record<string, CalibrationCornerEntry>>({});
  const [loadedCount, setLoadedCount] = useState(0);
  const [loadingThumbs, setLoadingThumbs] = useState(false);
  const [contentReady, setContentReady] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [lightboxHighRes, setLightboxHighRes] = useState<{
    frameIndex: number;
    url: string;
  } | null>(null);
  const [lightboxLoading, setLightboxLoading] = useState(false);

  const prevSourceRef = useRef("");
  const thumbCacheRef = useRef<Map<string, Record<number, string>>>(new Map());
  const activeStreamIdRef = useRef<number | null>(null);
  const activeVideoPathRef = useRef("");

  const frameIndices = useMemo(
    () => calibration?.selected_frame_indices ?? [],
    [calibration?.selected_frame_indices]
  );
  const frameIndicesKey = useMemo(() => frameIndices.join(","), [frameIndices]);
  const activeVideoPath = videoOverride || calibration?.video_path || "";
  activeVideoPathRef.current = activeVideoPath;

  const calW = calibration?.width || 1920;
  const calH = calibration?.height || 1080;
  const coveragePct =
    typeof calibration?.union_coverage === "number" && Number.isFinite(calibration.union_coverage)
      ? Math.round(calibration.union_coverage * 100)
      : null;

  // Reset per-calibration overrides, thumbnail cache, and corner map when calibration changes.
  useEffect(() => {
    const src = calibration?.source_path ?? "";
    if (prevSourceRef.current !== src) {
      prevSourceRef.current = src;
      thumbCacheRef.current.clear();
      setVideoOverride("");
      setVideoMissing(false);
      setThumbs({});
      setCornerMap(calibration?.selected_frame_corners ?? {});
      setLoadedCount(0);
      setLightboxIdx(null);
      setLightboxHighRes(null);
    }
  }, [calibration?.source_path, calibration?.selected_frame_corners]);

  // Close lightbox and nested conflict modal when modal closes.
  useEffect(() => {
    if (!open) {
      setLightboxIdx(null);
      setLightboxHighRes(null);
      setLightboxLoading(false);
      setPendingExport(null);
    }
  }, [open]);

  // Subscribe to FFmpeg stream push events (and legacy corner scan events).
  useEffect(() => {
    return subscribeCalFramesEvents((ev) => {
      if (activeStreamIdRef.current !== null && ev.stream_id !== activeStreamIdRef.current) {
        return;
      }
      if (ev.items && ev.items.length > 0) {
        const videoKey = activeVideoPathRef.current;
        if (videoKey) {
          const current = thumbCacheRef.current.get(videoKey) ?? {};
          const next: Record<number, string> = { ...current };
          for (const item of ev.items) {
            next[item.frame_index] = item.url;
          }
          thumbCacheRef.current.set(videoKey, next);
          setThumbs(next);
          setLoadedCount(Object.keys(next).length);
        }
      }
      if (ev.corners && Object.keys(ev.corners).length > 0) {
        setCornerMap((prev) => ({ ...prev, ...ev.corners }));
      }
      if (ev.done) {
        setLoadingThumbs(false);
      }
    });
  }, []);

  // Defer heavy <img>/<svg> mount and FFmpeg stream until the 190ms enter transition completes.
  useEffect(() => {
    if (!rendered) {
      setContentReady(false);
      return;
    }
    if (!open) return;
    const timer = window.setTimeout(() => {
      setContentReady(true);
    }, 210);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  // Start/stop FFmpeg low-priority GPU/CPU stream after modal enter animation completes.
  useEffect(() => {
    if (!open || !contentReady || frameIndices.length === 0) return;

    if (!activeVideoPath) {
      setVideoMissing(true);
      setThumbs({});
      setLoadedCount(0);
      setLoadingThumbs(false);
      return;
    }

    const cachedLocal = thumbCacheRef.current.get(activeVideoPath) ?? {};
    setVideoMissing(false);
    setThumbs(cachedLocal);
    setLoadedCount(Object.keys(cachedLocal).length);

    let cancelled = false;
    setLoadingThumbs(true);

    void waitForApi()
      .then((api) => api.start_calibration_frames_stream(activeVideoPath, frameIndices, 480))
      .then((res) => {
        if (cancelled) {
          void waitForApi().then((api) => api.stop_calibration_frames_stream());
          return;
        }
        if (!res.ok) {
          setLoadingThumbs(false);
          if (res.video_missing) {
            setVideoMissing(true);
            return;
          }
          onNotify(res.error || "採用フレームの読み込みに失敗しました。", "danger");
          return;
        }
        activeStreamIdRef.current = res.stream_id ?? null;
        if (res.cached && res.cached.length > 0) {
          const current = thumbCacheRef.current.get(activeVideoPath) ?? {};
          const next: Record<number, string> = { ...current };
          for (const item of res.cached) {
            next[item.frame_index] = item.url;
          }
          thumbCacheRef.current.set(activeVideoPath, next);
          setThumbs(next);
          setLoadedCount(Object.keys(next).length);
        }
        if (res.done) {
          setLoadingThumbs(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadingThumbs(false);
          onNotify(
            err instanceof Error ? err.message : "フレームの読み込みに失敗しました。",
            "danger"
          );
        }
      });

    return () => {
      cancelled = true;
      activeStreamIdRef.current = null;
      void waitForApi()
        .then((api) => api.stop_calibration_frames_stream())
        .catch(() => {});
    };
  }, [open, contentReady, activeVideoPath, frameIndicesKey, frameIndices, onNotify]);

  // High-resolution loader for enlarged Lightbox inspection.
  useEffect(() => {
    if (!open || lightboxIdx === null || !activeVideoPath) {
      setLightboxHighRes(null);
      setLightboxLoading(false);
      return;
    }
    const targetFrame = frameIndices[lightboxIdx];
    if (targetFrame === undefined) return;

    let cancelled = false;
    setLightboxLoading(true);
    setLightboxHighRes(null);

    void waitForApi()
      .then((api) => api.get_calibration_frame_preview(activeVideoPath, targetFrame, false, 1440))
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.url) {
          setLightboxHighRes({ frameIndex: targetFrame, url: res.url });
          if (res.corner_data) {
            const entry = res.corner_data;
            setCornerMap((prev) => ({
              ...prev,
              [String(targetFrame)]: entry,
            }));
          }
        } else if (res.video_missing) {
          setVideoMissing(true);
          setLightboxIdx(null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setLightboxLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, lightboxIdx, activeVideoPath, frameIndices]);

  // Sync active export status whenever the modal opens so reopening shows live progress & keeps button disabled.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void waitForApi()
      .then((api) => api.get_calibration_export_status())
      .then((res) => {
        if (cancelled || !res.ok) return;
        setExporting(res.active);
        setExportProgress(res.active ? { saved: res.saved, total: res.total } : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Subscribe to background export progress/completion events even when the modal is closed.
  useEffect(() => {
    return subscribeCalExportEvents((ev) => {
      if (ev.type === "progress") {
        setExporting(true);
        setExportProgress({ saved: ev.saved ?? 0, total: ev.total ?? 0 });
      } else if (ev.type === "done") {
        setExporting(false);
        setExportProgress(null);
        onNotify(
          `${ev.saved_count ?? 0} 枚を保存しました: ${ev.output_dir ?? ""}`,
          "success",
          "一括保存完了"
        );
      } else if (ev.type === "error") {
        setExporting(false);
        setExportProgress(null);
        onNotify(ev.error || "採用フレームの保存に失敗しました。", "danger");
      }
    });
  }, [onNotify]);

  // Keyboard navigation for lightbox and Escape closing for modal (never blocked while exporting).
  useEffect(() => {
    if (!open || pendingExport !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (lightboxIdx !== null) {
        if (e.key === "Escape") {
          e.preventDefault();
          setLightboxIdx(null);
        } else if (e.key === "ArrowLeft" && frameIndices.length > 0) {
          e.preventDefault();
          setLightboxIdx((prev) =>
            prev === null ? null : (prev - 1 + frameIndices.length) % frameIndices.length
          );
        } else if (e.key === "ArrowRight" && frameIndices.length > 0) {
          e.preventDefault();
          setLightboxIdx((prev) => (prev === null ? null : (prev + 1) % frameIndices.length));
        }
        return;
      }
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pendingExport, lightboxIdx, frameIndices.length, onClose]);

  const handlePickVideo = useCallback(async () => {
    try {
      const api = await waitForApi();
      const res = await api.pick_file("video");
      if (!res.ok) {
        onNotify(res.error || "動画ファイルを選択できませんでした。", "warning");
        return;
      }
      if (res.cancelled || !res.path) return;
      setVideoOverride(res.path);
      setVideoMissing(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "動画選択に失敗しました。", "danger");
    }
  }, [onNotify]);

  const runExport = useCallback(
    async (parentDir: string, conflictMode: "overwrite" | "rename") => {
      if (!activeVideoPath || frameIndices.length === 0) return;
      setPendingExport(null);
      try {
        const api = await waitForApi();
        const res = await api.export_calibration_frames(
          activeVideoPath,
          frameIndices,
          exportFormat,
          true,
          parentDir,
          conflictMode
        );
        if (!res.ok) {
          if (res.video_missing) {
            setVideoMissing(true);
          }
          onNotify(res.error || "採用フレームの保存に失敗しました。", "danger");
          return;
        }
        if (res.cancelled) return;
        if (res.started) {
          setExporting(true);
          setExportProgress({ saved: 0, total: res.total ?? frameIndices.length });
          return;
        }
        onNotify(
          `${res.saved_count ?? 0} 枚を保存しました: ${res.output_dir ?? ""}`,
          "success",
          "一括保存完了"
        );
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "一括保存に失敗しました。", "danger");
      }
    },
    [activeVideoPath, frameIndices, exportFormat, onNotify]
  );

  const handleExportAll = useCallback(async () => {
    if (!activeVideoPath || frameIndices.length === 0 || exporting) return;
    try {
      const api = await waitForApi();
      const src = calibration?.source_path?.trim() || activeVideoPath;
      const picked = await api.pick_file("folder", src);
      if (!picked.ok) {
        onNotify(picked.error || "保存先フォルダを選択できませんでした。", "warning");
        return;
      }
      if (picked.cancelled || !picked.path) return;

      const check = await api.check_calibration_frames_export_conflict(
        activeVideoPath,
        picked.path
      );
      if (check.ok && check.has_conflict) {
        setPendingExport({
          parentDir: picked.path,
          conflict: {
            title: "出力先に同名フォルダがあります",
            description:
              "指定した出力先に同名のフォルダがすでに存在します。上書きするか、連番を付けて別フォルダに保存するか選択してください。",
            existingLabel: "既存のフォルダ（上書き対象）",
            nextLabel: "連番で保存する場合の出力フォルダ",
            outputDir: picked.path,
            existingFiles: check.existing_files,
            nextFiles: check.next_files,
          },
        });
        return;
      }
      await runExport(picked.path, "overwrite");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "一括保存に失敗しました。", "danger");
    }
  }, [activeVideoPath, calibration?.source_path, frameIndices.length, exporting, onNotify, runExport]);

  if (!rendered) return null;

  const activeLightboxFrame = lightboxIdx !== null ? frameIndices[lightboxIdx] : undefined;
  const activeLightboxUrl =
    lightboxHighRes && lightboxHighRes.frameIndex === activeLightboxFrame
      ? lightboxHighRes.url
      : activeLightboxFrame !== undefined
        ? thumbs[activeLightboxFrame] ?? ""
        : "";
  const activeLightboxCorners =
    activeLightboxFrame !== undefined ? cornerMap[String(activeLightboxFrame)] : undefined;

  return createPortal(
    <div
      className={[
        "fixed inset-0 z-50 flex items-center justify-center p-5 bg-slate-900/35 transition-opacity duration-200 ease-out",
        visible ? "opacity-100" : "opacity-0 pointer-events-none",
      ].join(" ")}
      role="dialog"
      aria-modal="true"
      aria-label="採用フレームを確認"
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          lightboxIdx === null &&
          pendingExport === null
        ) {
          onClose();
        }
      }}
    >
      <div
        className={[
          "w-full max-w-[1040px] max-h-[88vh] flex flex-col rounded-3xl glass-modal overflow-hidden transition-[opacity,transform] duration-200 ease-out",
          visible ? "opacity-100 scale-100 translate-y-0" : "opacity-0 scale-[0.97] translate-y-2",
        ].join(" ")}
      >
        {/* Header */}
        <div className="px-6 py-4 flex items-center justify-between gap-4 border-b border-slate-200/70 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-500/10 text-blue-600 flex items-center justify-center shrink-0">
              <Images className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[16px] font-bold text-slate-900">採用フレームを確認</h2>
                <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-700 border border-blue-500/20">
                  {frameIndices.length} 枚
                </span>
                {coveragePct !== null && (
                  <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-800 border border-emerald-500/25">
                    カバレッジ {coveragePct}%
                  </span>
                )}
              </div>
              {calibration?.video_file && (
                <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                  {activeVideoPath || calibration.video_file}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="w-9 h-9 rounded-xl hover:bg-slate-200/60 text-slate-600 flex items-center justify-center transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Toolbar */}
        {!videoMissing && (
          <div className="px-6 py-3 flex items-center justify-between gap-3 flex-wrap border-b border-slate-200/60 bg-white/45 shrink-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={() => void handlePickVideo()}
                className="btn-compact inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold bg-white/75 hover:bg-white text-slate-600 border border-slate-200/80"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                元動画を変更
              </button>
              {loadingThumbs && (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  読込中 {loadedCount} / {frameIndices.length}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <SegmentedSwitch
                size="sm"
                disabled={exporting}
                value={exportFormat}
                onChange={setExportFormat}
                options={EXPORT_FORMAT_OPTIONS}
              />
              <button
                type="button"
                disabled={exporting || frameIndices.length === 0}
                onClick={() => void handleExportAll()}
                className="btn-compact inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[12px] font-semibold shadow-sm disabled:opacity-50"
              >
                {exporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {exporting
                  ? exportProgress
                    ? `保存中 (${exportProgress.saved}/${exportProgress.total})`
                    : "保存中..."
                  : "フォルダに一括保存"}
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-6">
          {videoMissing ? (
            <div className="py-16 px-6 flex flex-col items-center justify-center text-center gap-4">
              <div className="w-14 h-14 rounded-2xl bg-slate-200/70 text-slate-500 flex items-center justify-center">
                <Film className="w-7 h-7" />
              </div>
              <div className="space-y-1 max-w-[460px]">
                <div className="text-[15px] font-bold text-slate-800">
                  元のキャリブレーション動画が見つかりません
                </div>
                <p className="text-[12px] text-slate-500">
                  {calibration?.video_file
                    ? `記録されている動画ファイル名: ${calibration.video_file}`
                    : "このキャリブレーションデータには動画パスが含まれていません。"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handlePickVideo()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm"
              >
                <FolderOpen className="w-4 h-4" />
                元動画を選択
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {frameIndices.map((frameIndex, idx) => {
                const url = thumbs[frameIndex];
                const corners = cornerMap[String(frameIndex)];
                return (
                  <button
                    key={frameIndex}
                    type="button"
                    onClick={() => setLightboxIdx(idx)}
                    className="group relative aspect-video rounded-xl overflow-hidden bg-slate-900 border border-slate-200/80 hover:border-blue-500 focus:outline-none transition-colors text-left"
                  >
                    {contentReady && url ? (
                      <>
                        <img
                          src={url}
                          alt={`採用フレーム #${frameIndex}`}
                          decoding="async"
                          className="w-full h-full object-contain"
                        />
                        <CharucoSvgOverlay entry={corners} width={calW} height={calH} />
                      </>
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-400">
                        <Loader2 className="w-4 h-4 animate-spin" />
                      </div>
                    )}
                    <div className="absolute inset-x-0 bottom-0 px-2 py-1.5 bg-gradient-to-t from-slate-950/75 via-slate-950/30 to-transparent flex items-center justify-between gap-1">
                      <span className="text-[11px] font-mono font-semibold text-white tabular-nums">
                        #{frameIndex}
                      </span>
                      {corners && corners.ids.length > 0 && (
                        <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md bg-emerald-500/85 text-white tabular-nums">
                          {corners.ids.length} 点
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Lightbox */}
      {lightboxIdx !== null && activeLightboxFrame !== undefined && (
        <div
          className="fixed inset-0 z-[60] bg-slate-950/90 flex flex-col"
          role="dialog"
          aria-modal="true"
          aria-label={`フレーム #${activeLightboxFrame} 拡大表示`}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setLightboxIdx(null);
            }
          }}
        >
          <div className="px-6 py-4 flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 text-white min-w-0">
              <span className="font-mono font-bold text-[15px] tabular-nums">
                #{activeLightboxFrame}
              </span>
              <span className="font-mono text-[12px] text-slate-300 tabular-nums">
                {lightboxIdx + 1} / {frameIndices.length}
              </span>
              {activeLightboxCorners && activeLightboxCorners.ids.length > 0 && (
                <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 tabular-nums">
                  {activeLightboxCorners.ids.length} 点検出
                </span>
              )}
              {lightboxLoading && (
                <Loader2 className="w-4 h-4 animate-spin text-blue-300 shrink-0" />
              )}
            </div>
            <button
              type="button"
              onClick={() => setLightboxIdx(null)}
              aria-label="拡大表示を閉じる"
              className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            className="flex-1 min-h-0 px-16 pb-6 flex items-center justify-center relative"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setLightboxIdx(null);
              }
            }}
          >
            <button
              type="button"
              onClick={() =>
                setLightboxIdx((prev) =>
                  prev === null ? null : (prev - 1 + frameIndices.length) % frameIndices.length
                )
              }
              aria-label="前のフレーム"
              className="btn-segment absolute left-4 top-0 bottom-0 my-auto w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>

            {activeLightboxUrl ? (
              <div className="relative w-full h-full flex items-center justify-center">
                <img
                  src={activeLightboxUrl}
                  alt={`採用フレーム #${activeLightboxFrame} 拡大`}
                  decoding="async"
                  className="w-full h-full object-contain rounded-xl shadow-2xl block"
                />
                <CharucoSvgOverlay
                  entry={activeLightboxCorners}
                  width={calW}
                  height={calH}
                  showIds
                />
              </div>
            ) : (
              <Loader2 className="w-8 h-8 animate-spin text-white/70" />
            )}

            <button
              type="button"
              onClick={() =>
                setLightboxIdx((prev) =>
                  prev === null ? null : (prev + 1) % frameIndices.length
                )
              }
              aria-label="次のフレーム"
              className="btn-segment absolute right-4 top-0 bottom-0 my-auto w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
          </div>
        </div>
      )}
      <OverwriteConflictModal
        open={pendingExport !== null}
        info={pendingExport?.conflict ?? null}
        busy={exporting}
        zIndexClass="z-[70]"
        onOverwrite={() => pendingExport && void runExport(pendingExport.parentDir, "overwrite")}
        onRename={() => pendingExport && void runExport(pendingExport.parentDir, "rename")}
        onCancel={() => !exporting && setPendingExport(null)}
      />
    </div>,
    document.body
  );
});
