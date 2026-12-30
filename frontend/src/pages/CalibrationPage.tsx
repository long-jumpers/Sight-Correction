import React, { useCallback, useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Copy, Film, FolderOpen, Play, Settings2, Square, Trash2 } from "lucide-react";
import {
  CalibrationForm,
  CalibrationResult,
  ColabForm,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { isValidNumericString, NumericParamInput } from "../components/NumericParamInput";
import { ScrollablePathInput } from "../components/ScrollablePath";
import { SegmentedSwitch } from "../components/SegmentedSwitch";
import { GlassPanel } from "../components/GlassPanel";
import { GlassSelect } from "../components/GlassSelect";
import { useStagedReveal } from "../hooks/useStagedReveal";

interface VideoPreviewInfo {
  url: string;
  w: number;
  h: number;
  fps: number;
  frames: number;
  duration: number;
}

const MAX_PREVIEW_CACHE = 10;
const videoPreviewCache = new Map<string, VideoPreviewInfo>();

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, value);
  while (cache.size > MAX_PREVIEW_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

const K3_OPTIONS = [
  {
    value: "auto" as const,
    label: "自動",
    title: "和集合カバレッジに応じて k3 固定を自動判定",
  },
  {
    value: "fixed" as const,
    label: "固定 (0)",
    title: "k3 を常に 0 で固定 (CALIB_FIX_K3)",
  },
] as const;

const CPU_MODE_OPTIONS = [
  { value: "eco" as const, label: "省電力" },
  { value: "standard" as const, label: "標準" },
  { value: "max" as const, label: "最大" },
] as const;

const EXEC_MODE_OPTIONS = [
  { value: "local" as const, label: "ローカル" },
  { value: "colab" as const, label: "Colab" },
] as const;

export interface ArucoSampleInfo {
  dataUrl: string;
  grid: string;
  count: string;
}

const arucoSampleCache = new Map<string, ArucoSampleInfo>();

export async function prefetchArucoSample(dictionaryName: string): Promise<ArucoSampleInfo | null> {
  const key = dictionaryName.trim();
  if (!key) return null;
  const cached = arucoSampleCache.get(key);
  if (cached) return cached;
  try {
    const api = await waitForApi();
    const res = await api.get_aruco_sample(key);
    if (res.ok && res.data_url) {
      const info: ArucoSampleInfo = {
        dataUrl: res.data_url,
        grid: res.grid || "",
        count: res.count || "",
      };
      setBoundedCache(arucoSampleCache, key, info);
      return info;
    }
  } catch {
    // Ignore prefetch failure; component will retry if needed
  }
  return null;
}

export interface LogEntry {
  id: number;
  time: string;
  text: string;
  tone: "normal" | "error" | "success" | "divider";
}

interface CalibrationPageProps {
  active?: boolean;
  calibration: CalibrationForm;
  fallbackCalibration: CalibrationForm;
  colab: ColabForm;
  calibrationImport: string;
  dictionaries: string[];
  busy: boolean;
  fieldError?: "video" | "output" | null;
  dropEnabled: boolean;
  progressPct: number;
  progressDetail: string;
  logs: LogEntry[];
  onChangeCalibration: (patch: Partial<CalibrationForm>) => void;
  onChangeColab: (patch: Partial<ColabForm>) => void;
  onChangeImport: (path: string) => void;
  onOpenColabSettings: () => void;
  onStartCalibration: () => Promise<void>;
  onCancelCalibration: () => Promise<void>;
  onClearLogs: () => void;
  onCalibrationReady: (
    result: CalibrationResult,
    suggestedHomographyOutput?: string,
    autoAdvance?: boolean
  ) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
}

const VIDEO_EXTS = [".mp4", ".avi", ".mov", ".mkv", ".m4v"];
const CAL_EXTS = [".npz", ".npy"];

export const CalibrationPage: React.FC<CalibrationPageProps> = React.memo(({
  active = true,
  calibration,
  fallbackCalibration,
  colab,
  calibrationImport,
  dictionaries,
  busy,
  fieldError = null,
  dropEnabled,
  progressPct,
  progressDetail,
  logs,
  onChangeCalibration,
  onChangeColab,
  onChangeImport,
  onOpenColabSettings,
  onStartCalibration,
  onCancelCalibration,
  onClearLogs,
  onCalibrationReady,
  onNotify,
}) => {
  const [videoDrag, setVideoDrag] = useState(false);
  const [importDrag, setImportDrag] = useState(false);
  const [arucoSample, setArucoSample] = useState<ArucoSampleInfo | null>(
    () => arucoSampleCache.get(calibration.dictionary.trim()) ?? null
  );
  const [videoPreview, setVideoPreview] = useState<VideoPreviewInfo | null>(
    () => videoPreviewCache.get(calibration.video.trim()) ?? null
  );
  const lastColabSubModeRef = useRef<"colab_ssh" | "colab_notebook">(
    colab.mode === "colab_notebook" ? "colab_notebook" : "colab_ssh"
  );
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const videoPathBoxRef = useRef<HTMLDivElement | null>(null);
  const outputBoxRef = useRef<HTMLDivElement | null>(null);
  const immediatePreviewPathRef = useRef<string>("");
  const shouldAutoScrollRef = useRef(true);
  const revealState = useStagedReveal(2, active);

  useEffect(() => {
    if (fieldError === "video") {
      videoPathBoxRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    } else if (fieldError === "output") {
      outputBoxRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    }
  }, [fieldError]);

  if (colab.mode === "colab_ssh" || colab.mode === "colab_notebook") {
    lastColabSubModeRef.current = colab.mode;
  }

  const lastLogId = logs.length > 0 ? logs[logs.length - 1].id : 0;

  const logVirtualizer = useVirtualizer({
    count: logs.length,
    getScrollElement: () => logContainerRef.current,
    estimateSize: () => 22,
    overscan: 12,
  });

  useEffect(() => {
    if (!shouldAutoScrollRef.current || logs.length === 0) return;
    const raf = window.requestAnimationFrame(() => {
      const el = logContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [lastLogId, logs.length]);

  useEffect(() => {
    const key = calibration.dictionary.trim();
    const cached = arucoSampleCache.get(key);
    if (cached) {
      setArucoSample((prev) =>
        prev && prev.dataUrl === cached.dataUrl ? prev : cached
      );
      return;
    }
    let active = true;
    void prefetchArucoSample(key).then((info) => {
      if (active && info) {
        setArucoSample(info);
      }
    });
    return () => {
      active = false;
    };
  }, [calibration.dictionary]);

  useEffect(() => {
    const raw = calibration.video.trim();
    if (!raw) {
      immediatePreviewPathRef.current = "";
      setVideoPreview(null);
      return;
    }
    const cached = videoPreviewCache.get(raw);
    if (cached) {
      immediatePreviewPathRef.current = "";
      setVideoPreview(cached);
      return;
    }
    let cancelled = false;
    const isImmediate = raw === immediatePreviewPathRef.current;
    if (isImmediate) immediatePreviewPathRef.current = "";
    const delay = isImmediate ? 0 : 450;
    const timer = window.setTimeout(() => {
      waitForApi()
        .then((api) => api.preview_video(raw))
        .then(async (res) => {
          if (cancelled) return;
          if (res.ok && res.preview_url) {
            const info: VideoPreviewInfo = {
              url: res.preview_url,
              w: res.width || 0,
              h: res.height || 0,
              fps: res.fps || 0,
              frames: res.frame_count || 0,
              duration: res.duration_sec || 0,
            };
            const preImg = new Image();
            preImg.src = info.url;
            if (typeof preImg.decode === "function") {
              await preImg.decode().catch(() => undefined);
            }
            if (cancelled) return;
            setBoundedCache(videoPreviewCache, raw, info);
            setVideoPreview(info);
          } else if (!res.ok) {
            videoPreviewCache.delete(raw);
            setVideoPreview(null);
          }
        })
        .catch(() => {});
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [calibration.video]);

  const handleImport = useCallback(
    async (explicitPath?: string) => {
      const target = (explicitPath ?? calibrationImport).trim();
      if (!target || busy) return;
      try {
        const api = await waitForApi();
        const res = await api.import_calibration(target);
        if (!res.ok || !res.calibration) {
          onNotify(res.error || "読み込みに失敗しました。", "danger", "読込エラー");
          return;
        }
        onCalibrationReady(res.calibration, res.suggested_homography_output, true);
        onNotify("既存のキャリブレーションデータを読み込みました", "success");
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err), "danger", "読込エラー");
      }
    },
    [busy, calibrationImport, onCalibrationReady, onNotify]
  );

  useEffect(() => {
    if (!dropEnabled) return;
    return subscribeFileDrops((paths) => {
      for (const p of paths) {
        const low = p.toLowerCase();
        if (VIDEO_EXTS.some((ext) => low.endsWith(ext))) {
          immediatePreviewPathRef.current = p.trim();
          onChangeCalibration({ video: p });
          return;
        }
        if (CAL_EXTS.some((ext) => low.endsWith(ext))) {
          if (!busy) {
            onChangeImport(p);
            void handleImport(p);
          }
          return;
        }
      }
      onNotify(
        "対応していないファイル形式です（動画または .npz/.npy をドロップしてください）。",
        "warning"
      );
    });
  }, [dropEnabled, busy, onChangeCalibration, onChangeImport, handleImport, onNotify]);

  const handlePickVideo = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("video", calibration.video);
    if (res.ok && !res.cancelled && res.path) {
      immediatePreviewPathRef.current = res.path.trim();
      onChangeCalibration({ video: res.path });
    }
  };

  const handlePickOutput = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("folder", calibration.output);
    if (res.ok && !res.cancelled && res.path) onChangeCalibration({ output: res.path });
  };

  const handlePickImport = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("calibration_file", calibrationImport);
    if (res.ok && !res.cancelled && res.path) {
      onChangeImport(res.path);
      await handleImport(res.path);
    }
  };

  const handleCopyLogs = async () => {
    const text = logs.map((l) => (l.time ? `[${l.time}] ${l.text}` : l.text)).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      onNotify("ログをクリップボードにコピーしました", "info");
    } catch {
      onNotify("コピーに失敗しました", "warning");
    }
  };

  const clampNum = (
    val: string,
    fallback: string,
    min: number,
    max: number,
    isFloat = false
  ) => {
    const raw = isValidNumericString(val) ? val.trim() : fallback.trim();
    const n = Number(raw);
    if (!raw || !Number.isFinite(n)) return min;
    const clamped = Math.max(min, Math.min(max, n));
    return isFloat ? clamped : Math.round(clamped);
  };

  const isColab = colab.mode !== "local";

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 grid grid-cols-[1fr_2fr] gap-4">
      {/* Left Column (1): Video Drop + Persistent Log */}
      <div className="min-h-0 flex flex-col gap-4">
        {/* Video Drop & Path */}
        <GlassPanel
          revealIndex={0}
          revealState={revealState}
          outerClassName="flex-1 min-h-0"
          className="rounded-2xl p-4 flex flex-col gap-2.5"
        >
          <div className="h-7 shrink-0 flex items-center justify-between gap-2 px-1">
            {videoPreview ? (
              <>
                <span
                  key={`res-${videoPreview.url}`}
                  className="text-[11px] font-mono text-slate-600 tabular-nums animate-media-meta-in"
                >
                  {videoPreview.w} × {videoPreview.h} px
                </span>
                <span
                  key={`meta-${videoPreview.url}`}
                  className="text-[11px] font-mono text-slate-600 tabular-nums animate-media-meta-in"
                >
                  {videoPreview.fps} fps / {videoPreview.frames.toLocaleString()}f ({videoPreview.duration}s)
                </span>
              </>
            ) : (
              <span className="text-[13px] font-bold text-slate-800">
                キャリブレーション動画
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePickVideo()}
            onDragOver={(e) => {
              if (busy) return;
              e.preventDefault();
              setVideoDrag(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setVideoDrag(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setVideoDrag(false);
              if (busy) return;
              const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
              if (f?.path) {
                immediatePreviewPathRef.current = f.path.trim();
                onChangeCalibration({ video: f.path });
              }
            }}
            className={[
              "btn-dropzone group flex-1 min-h-[120px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-2.5 overflow-hidden text-center transition-[background-color,border-color] duration-150",
              busy ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
              fieldError === "video"
                ? "ring-2 ring-rose-500/70 border-rose-400 bg-rose-50/40"
                : videoDrag
                ? "border-blue-500 bg-blue-500/10"
                : "border-slate-400/40 bg-white/35 hover:bg-white/60 hover:border-blue-400",
            ].join(" ")}
          >
            {videoPreview ? (
              <img
                key={videoPreview.url}
                src={videoPreview.url}
                alt="選択中の動画プレビュー"
                decoding="async"
                className="max-h-full max-w-full object-contain rounded-lg shadow-sm animate-media-thumb-in"
              />
            ) : (
              <div className="text-center space-y-1.5">
                <div className="w-11 h-11 rounded-2xl bg-blue-500/15 group-hover:bg-blue-600/20 group-hover:scale-105 transition-transform duration-150 text-blue-600 flex items-center justify-center mx-auto">
                  <Film className="w-5 h-5" />
                </div>
                <div className="text-[14px] font-semibold text-slate-800">
                  動画ファイルを読み込む
                </div>
                <div className="text-[11px] text-slate-500">MP4 / AVI / MOV / MKV</div>
              </div>
            )}
          </button>

          <div
            ref={videoPathBoxRef}
            className={[
              "rounded-xl glass-subtle px-3 py-1.5 flex items-center gap-2 shrink-0 transition-shadow duration-150",
              fieldError === "video" ? "ring-2 ring-rose-500/70 border-rose-400 bg-rose-50/40" : "",
            ].join(" ")}
          >
            <span className="text-[11px] font-semibold text-slate-500 shrink-0">パス</span>
            <ScrollablePathInput
              value={calibration.video}
              disabled={busy}
              onChange={(e) => onChangeCalibration({ video: e.target.value })}
              placeholder="選択された動画パス"
              className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-800 focus:outline-none disabled:opacity-55"
            />
          </div>
        </GlassPanel>

        {/* Persistent Execution Log */}
        <GlassPanel
          revealIndex={1}
          revealState={revealState}
          outerClassName="h-[44%] min-h-[210px]"
          className="rounded-2xl p-4 flex flex-col"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/60">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-bold text-slate-800">ログ</span>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">({logs.length})</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={logs.length === 0}
                onClick={() => void handleCopyLogs()}
                className="btn-compact inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/55 hover:bg-white/85 text-[11px] font-medium text-slate-700 disabled:opacity-40"
              >
                <Copy className="w-3 h-3" />
                コピー
              </button>
              <button
                type="button"
                disabled={logs.length === 0}
                onClick={onClearLogs}
                className="btn-compact inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/55 hover:bg-rose-50 text-[11px] font-medium text-slate-700 hover:text-rose-700 disabled:opacity-40"
              >
                <Trash2 className="w-3 h-3" />
                クリア
              </button>
            </div>
          </div>

          <div
            ref={logContainerRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              shouldAutoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
            }}
            className="flex-1 min-h-0 overflow-y-auto mt-2 pr-1 font-mono text-[11px] leading-relaxed select-text"
          >
            {logs.length === 0 ? (
              <div className="text-slate-500 py-4 text-center font-sans text-[12px]">
                ログはありません
              </div>
            ) : (
              <div
                style={{
                  height: `${logVirtualizer.getTotalSize()}px`,
                  width: "100%",
                  position: "relative",
                }}
              >
                {logVirtualizer.getVirtualItems().map((vItem) => {
                  const entry = logs[vItem.index];
                  if (!entry) return null;
                  return (
                    <div
                      key={entry.id}
                      data-index={vItem.index}
                      ref={logVirtualizer.measureElement}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        transform: `translateY(${vItem.start}px)`,
                      }}
                    >
                      {entry.tone === "divider" ? (
                        <div className="text-[11px] text-indigo-700 font-semibold border-t border-indigo-200/70 pt-1.5 mt-1">
                          {entry.text}
                        </div>
                      ) : (
                        <div
                          className={[
                            "break-words whitespace-pre-wrap rounded px-1.5 py-0.5",
                            entry.tone === "error"
                              ? "bg-rose-500/15 text-rose-800 font-semibold"
                              : entry.tone === "success"
                              ? "bg-emerald-500/15 text-emerald-800"
                              : "text-slate-700",
                          ].join(" ")}
                        >
                          <span className="text-slate-400 mr-1.5">[{entry.time}]</span>
                          {entry.text}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <div ref={logEndRef} />
          </div>
        </GlassPanel>
      </div>

      {/* Right Column (3): Output Folder + Detailed Settings (Sliders & ArUco Sample) + Run & Existing */}
      <div className="min-h-0 flex flex-col gap-[13px]">
        {/* 1. Output Folder */}
        <div ref={outputBoxRef} className="shrink-0">
          <GlassPanel
            revealIndex={2}
            revealState={revealState}
            outerClassName="shrink-0"
            className="rounded-2xl px-4 py-2.5 flex items-center gap-3"
          >
            <span className="w-[84px] text-[13px] font-bold text-slate-800 shrink-0">出力フォルダ</span>
            <ScrollablePathInput
              value={calibration.output}
              disabled={busy}
              onChange={(e) => onChangeCalibration({ output: e.target.value })}
              placeholder="出力フォルダを選択"
              className={[
                "flex-1 min-w-0 rounded-xl glass-subtle px-3 py-1.5 text-[12px] font-mono text-slate-900 focus:outline-none focus:border-blue-400/75 disabled:opacity-55 transition-shadow duration-150",
                fieldError === "output" ? "ring-2 ring-rose-500/70 bg-rose-50/50" : "",
              ].join(" ")}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePickOutput()}
              className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80 disabled:opacity-45"
            >
              <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
              参照
            </button>
          </GlassPanel>
        </div>

        {/* Detailed Settings */}
        <GlassPanel
          revealIndex={3}
          revealState={revealState}
          outerClassName="flex-1 min-h-0"
          className="rounded-2xl overflow-hidden"
        >
          <div className="h-full w-full px-4 py-[15px] overflow-y-auto space-y-[13px]">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-slate-900">詳細設定</h2>
          </div>

          {/* ArUco Dictionary + Board dimensions (left box) | k3 mode (separate right box) */}
          <div className="flex items-stretch gap-3">
            <div className="flex-1 min-w-0 rounded-xl glass-subtle p-3 flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-3">
              <div className="w-14 h-14 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0 overflow-hidden shadow-sm">
                {arucoSample ? (
                  <img
                    src={arucoSample.dataUrl}
                    alt={`${calibration.dictionary} 見本`}
                    className="w-12 h-12 object-contain"
                    style={{ imageRendering: "pixelated" }}
                  />
                ) : (
                  <span className="text-[10px] text-slate-400">見本</span>
                )}
              </div>
              <div>
                <div className="text-[11px] font-semibold text-slate-600">ArUco 辞書</div>
                <GlassSelect
                  size="sm"
                  value={calibration.dictionary}
                  options={dictionaries}
                  disabled={busy}
                  onChange={(v) => onChangeCalibration({ dictionary: v })}
                  className="mt-1 min-w-[148px]"
                  ariaLabel="ArUco 辞書"
                />
                {arucoSample && (
                  <div className="text-[10px] text-slate-500 mt-0.5 font-mono">
                    ID=0 例（{arucoSample.grid} / {arucoSample.count}種）
                  </div>
                )}
              </div>
            </div>

            <div className="flex-1 min-w-[240px] grid grid-cols-4 gap-2.5">
              <label className="text-[11px] font-medium text-slate-600">
                横マス
                <NumericParamInput
                  value={calibration.squares_x}
                  fallbackValue={fallbackCalibration.squares_x}
                  integerOnly
                  disabled={busy}
                  onValueChange={(nextValue) => onChangeCalibration({ squares_x: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums disabled:opacity-55"
                />
              </label>
              <label className="text-[11px] font-medium text-slate-600">
                縦マス
                <NumericParamInput
                  value={calibration.squares_y}
                  fallbackValue={fallbackCalibration.squares_y}
                  integerOnly
                  disabled={busy}
                  onValueChange={(nextValue) => onChangeCalibration({ squares_y: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums disabled:opacity-55"
                />
              </label>
              <label className="text-[11px] font-medium text-slate-600">
                マス(mm)
                <NumericParamInput
                  value={calibration.square_length}
                  fallbackValue={fallbackCalibration.square_length}
                  disabled={busy}
                  onValueChange={(nextValue) => onChangeCalibration({ square_length: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums disabled:opacity-55"
                />
              </label>
              <label className="text-[11px] font-medium text-slate-600">
                ﾏｰｶｰ(mm)
                <NumericParamInput
                  value={calibration.marker_length}
                  fallbackValue={fallbackCalibration.marker_length}
                  disabled={busy}
                  onValueChange={(nextValue) => onChangeCalibration({ marker_length: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums disabled:opacity-55"
                />
              </label>
            </div>
            </div>

            <div className="shrink-0 rounded-xl glass-subtle px-3.5 py-3 flex flex-col justify-center">
              <div className="text-[11px] font-semibold text-slate-600 mb-1.5">歪み係数 k3</div>
              <SegmentedSwitch
                size="sm"
                disabled={busy}
                value={calibration.k3_mode === "fixed" ? "fixed" : "auto"}
                onChange={(val) => onChangeCalibration({ k3_mode: val })}
                options={K3_OPTIONS}
              />
            </div>
          </div>

          {/* Sliders + Numeric Inputs */}
          <div className="space-y-[9px]">
            {(
              [
                {
                  key: "stride",
                  label: "間引き",
                  min: 1,
                  max: 30,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "top_n",
                  label: "採用フレーム上限",
                  min: 5,
                  max: 100,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "blur_threshold",
                  label: "ブレ閾値",
                  min: 0,
                  max: 150,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "min_corners",
                  label: "最小コーナー数",
                  min: 4,
                  max: 50,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "low_coverage",
                  label: "低カバレッジ閾値",
                  min: 0,
                  max: 1,
                  step: 0.05,
                  isFloat: true,
                },
              ] as const
            ).map((item) => {
              const parsedVal = Number(
                isValidNumericString(calibration[item.key], { integerOnly: !item.isFloat })
                  ? calibration[item.key].trim()
                  : fallbackCalibration[item.key].trim()
              );
              const sliderMax =
                Number.isFinite(parsedVal) && parsedVal > item.max
                  ? item.isFloat
                    ? Math.ceil(parsedVal * 10) / 10
                    : Math.ceil(parsedVal)
                  : item.max;
              const numVal = clampNum(
                calibration[item.key],
                fallbackCalibration[item.key],
                item.min,
                sliderMax,
                item.isFloat
              );
              return (
                <div
                  key={item.key}
                  className="grid grid-cols-[190px_1fr_68px] items-center gap-3"
                >
                  <span className="text-[12px] font-medium text-slate-700 truncate">
                    {item.label}
                  </span>
                  <input
                    type="range"
                    min={item.min}
                    max={sliderMax}
                    step={item.step}
                    value={numVal}
                    disabled={busy}
                    onChange={(e) => onChangeCalibration({ [item.key]: e.target.value })}
                    className="glass-slider w-full disabled:opacity-55"
                  />
                  <NumericParamInput
                    value={calibration[item.key]}
                    fallbackValue={fallbackCalibration[item.key]}
                    integerOnly={!item.isFloat}
                    disabled={busy}
                    onValueChange={(nextValue) => onChangeCalibration({ [item.key]: nextValue })}
                    className="rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums text-right text-slate-900 disabled:opacity-55"
                  />
                </div>
              );
            })}

            <div className="grid grid-cols-[190px_1fr_68px] items-center gap-3 pt-[3px]">
              <span className="text-[12px] font-medium text-slate-700">
                最大スキャンフレーム数
              </span>
              <span
                className="text-[11px] text-slate-500 font-mono"
                title="上限を設けず全編スキャンする場合は 0"
              >
                0 = 全編
              </span>
              <NumericParamInput
                value={calibration.max_frames}
                fallbackValue={fallbackCalibration.max_frames}
                integerOnly
                disabled={busy}
                onValueChange={(nextValue) => onChangeCalibration({ max_frames: nextValue })}
                className="rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums text-right text-slate-900 disabled:opacity-55"
              />
            </div>
          </div>
          </div>
        </GlassPanel>

        {/* 3. Existing Calibration Data (1-row independent bar) */}
        <GlassPanel
          revealIndex={4}
          revealState={revealState}
          outerClassName="shrink-0"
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
            if (busy) return;
            const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
            if (f?.path) {
              onChangeImport(f.path);
              void handleImport(f.path);
            }
          }}
          className={[
            "rounded-2xl px-4 py-2.5 flex items-center gap-2.5 transition-colors duration-150",
            importDrag ? "ring-2 ring-blue-500/60 bg-blue-50/70" : "",
          ].join(" ")}
        >
          <span className="w-[84px] text-[13px] font-bold text-slate-800 shrink-0">既存データ</span>
          <ScrollablePathInput
            value={calibrationImport}
            disabled={busy}
            onChange={(e) => onChangeImport(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                !busy &&
                calibrationImport.trim()
              ) {
                e.preventDefault();
                void handleImport();
              }
            }}
            placeholder=".npz / .npy"
            className="flex-1 min-w-0 rounded-xl glass-subtle px-3 py-1.5 text-[12px] font-mono text-slate-900 focus:outline-none focus:border-blue-400/75 disabled:opacity-55"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePickImport()}
            className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80 disabled:opacity-45"
          >
            <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
            参照
          </button>
          <button
            type="button"
            disabled={busy || !calibrationImport.trim()}
            onClick={() => void handleImport()}
            className="btn-compact shrink-0 px-3.5 py-1.5 rounded-xl bg-white/85 hover:bg-white text-[12px] font-semibold text-slate-900 border border-white/80 disabled:opacity-45"
          >
            読込
          </button>
        </GlassPanel>

        {/* 4. Run Controls + Progress Bar */}
        <GlassPanel
          revealIndex={5}
          revealState={revealState}
          outerClassName="shrink-0"
          className="rounded-2xl p-4 flex flex-col justify-between gap-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedSwitch
              size="sm"
              disabled={busy || isColab}
              value={calibration.cpu_mode || "standard"}
              onChange={(val) => onChangeCalibration({ cpu_mode: val })}
              options={CPU_MODE_OPTIONS}
            />

            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <SegmentedSwitch
                size="sm"
                disabled={busy}
                value={isColab ? "colab" : "local"}
                onChange={(val) =>
                  onChangeColab({ mode: val === "local" ? "local" : lastColabSubModeRef.current })
                }
                options={EXEC_MODE_OPTIONS}
              />

              <button
                type="button"
                disabled={busy}
                onClick={onOpenColabSettings}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl glass-subtle hover:bg-white/80 text-[12px] font-semibold text-slate-700"
              >
                <Settings2 className="w-3.5 h-3.5 text-blue-600" />
                Colab設定
                <span className="text-[10px] font-mono text-slate-500">
                  ({colab.mode === "colab_notebook" ? "NB" : colab.runtime})
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {busy ? (
              <button
                type="button"
                onClick={() => void onCancelCalibration()}
                className="btn-wide flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[13px] font-semibold shadow-sm"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                解析を中断
              </button>
            ) : (
              <button
                type="button"
                disabled={isColab}
                title={
                  isColab
                    ? "Colab 実行は現在準備中のためローカルモードで実行してください"
                    : undefined
                }
                onClick={() => void onStartCalibration()}
                className="btn-wide flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                {isColab ? "Colab 実行は準備中" : "解析開始"}
              </button>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-slate-700 font-medium truncate pr-2">{progressDetail}</span>
              <span className="font-mono tabular-nums font-semibold text-slate-800 shrink-0">
                {Math.round(progressPct)}%
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-900/10 overflow-hidden p-[1px]">
              <div
                className={[
                  "h-full rounded-full transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  busy ? "progress-gradient-running" : "progress-gradient-idle",
                ].join(" ")}
                style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
              />
            </div>
          </div>
        </GlassPanel>
      </div>
    </div>
  );
});
