import React, { useEffect, useRef, useState } from "react";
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

export interface LogEntry {
  id: number;
  time: string;
  text: string;
  tone: "normal" | "error" | "success" | "divider";
}

interface CalibrationPageProps {
  calibration: CalibrationForm;
  fallbackCalibration: CalibrationForm;
  colab: ColabForm;
  calibrationImport: string;
  dictionaries: string[];
  busy: boolean;
  progressPct: number;
  progressDetail: string;
  logs: LogEntry[];
  hasCalibration: boolean;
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
  onNext: () => void;
}

const VIDEO_EXTS = [".mp4", ".avi", ".mov", ".mkv", ".m4v"];
const CAL_EXTS = [".npz", ".npy"];

export const CalibrationPage: React.FC<CalibrationPageProps> = ({
  calibration,
  fallbackCalibration,
  colab,
  calibrationImport,
  dictionaries,
  busy,
  progressPct,
  progressDetail,
  logs,
  hasCalibration,
  onChangeCalibration,
  onChangeColab,
  onChangeImport,
  onOpenColabSettings,
  onStartCalibration,
  onCancelCalibration,
  onClearLogs,
  onCalibrationReady,
  onNotify,
  onNext,
}) => {
  const [videoDrag, setVideoDrag] = useState(false);
  const [importDrag, setImportDrag] = useState(false);
  const [arucoSample, setArucoSample] = useState<{ dataUrl: string; grid: string; count: string } | null>(null);
  const [videoPreview, setVideoPreview] = useState<{
    url: string;
    w: number;
    h: number;
    fps: number;
    frames: number;
    duration: number;
  } | null>(null);
  const lastColabSubModeRef = useRef<"colab_ssh" | "colab_notebook">(
    colab.mode === "colab_notebook" ? "colab_notebook" : "colab_ssh"
  );
  const logEndRef = useRef<HTMLDivElement | null>(null);

  if (colab.mode === "colab_ssh" || colab.mode === "colab_notebook") {
    lastColabSubModeRef.current = colab.mode;
  }

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs.length]);

  useEffect(() => {
    let active = true;
    waitForApi()
      .then((api) => api.get_aruco_sample(calibration.dictionary))
      .then((res) => {
        if (active && res.ok && res.data_url) {
          setArucoSample({ dataUrl: res.data_url, grid: res.grid || "", count: res.count || "" });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [calibration.dictionary]);

  useEffect(() => {
    const raw = calibration.video.trim();
    if (!raw) {
      setVideoPreview(null);
      return;
    }
    let cancelled = false;
    waitForApi()
      .then((api) => api.preview_video(raw))
      .then((res) => {
        if (!cancelled && res.ok && res.preview_url) {
          setVideoPreview({
            url: res.preview_url,
            w: res.width || 0,
            h: res.height || 0,
            fps: res.fps || 0,
            frames: res.frame_count || 0,
            duration: res.duration_sec || 0,
          });
        } else if (!cancelled && !res.ok) {
          setVideoPreview(null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [calibration.video]);

  useEffect(() => {
    return subscribeFileDrops((paths) => {
      for (const p of paths) {
        const low = p.toLowerCase();
        if (VIDEO_EXTS.some((ext) => low.endsWith(ext))) {
          onChangeCalibration({ video: p });
          return;
        }
        if (CAL_EXTS.some((ext) => low.endsWith(ext))) {
          onChangeImport(p);
          return;
        }
      }
    });
  }, [onChangeCalibration, onChangeImport]);

  const handlePickVideo = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("video", calibration.video);
    if (res.ok && !res.cancelled && res.path) onChangeCalibration({ video: res.path });
  };

  const handlePickOutput = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("folder", calibration.output);
    if (res.ok && !res.cancelled && res.path) onChangeCalibration({ output: res.path });
  };

  const handlePickImport = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("calibration_file", calibrationImport);
    if (res.ok && !res.cancelled && res.path) onChangeImport(res.path);
  };

  const handleImport = async () => {
    const api = await waitForApi();
    const res = await api.import_calibration(calibrationImport);
    if (!res.ok || !res.calibration) {
      onNotify(res.error || "読み込みに失敗しました。", "danger", "読込エラー");
      return;
    }
    onCalibrationReady(res.calibration, res.suggested_homography_output, true);
    onNotify("既存のキャリブレーションデータを読み込みました", "success");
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
        <div className="glass-panel rounded-2xl p-4 flex-1 min-h-0 flex flex-col gap-2.5">
          {videoPreview && (
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 tabular-nums px-1">
              <span>
                {videoPreview.w} × {videoPreview.h} px
              </span>
              <span>
                {videoPreview.fps} fps / {videoPreview.frames.toLocaleString()}f ({videoPreview.duration}s)
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handlePickVideo()}
            onDragOver={(e) => {
              e.preventDefault();
              setVideoDrag(true);
            }}
            onDragLeave={() => setVideoDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setVideoDrag(false);
              const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
              if (f?.path) onChangeCalibration({ video: f.path });
            }}
            className={[
              "btn-dropzone group flex-1 min-h-[120px] rounded-xl border-2 border-dashed flex flex-col items-center justify-center p-2.5 overflow-hidden text-center transition-all duration-150 cursor-pointer",
              videoDrag
                ? "border-blue-500 bg-blue-500/10"
                : "border-slate-400/40 bg-white/35 hover:bg-white/60 hover:border-blue-400",
            ].join(" ")}
          >
            {videoPreview ? (
              <img
                src={videoPreview.url}
                alt="選択中の動画プレビュー"
                className="max-h-full max-w-full object-contain rounded-lg shadow-sm"
              />
            ) : (
              <>
                <div className="w-11 h-11 rounded-2xl bg-blue-500/15 group-hover:bg-blue-600/20 group-hover:scale-105 transition-transform duration-150 text-blue-600 flex items-center justify-center mb-2">
                  <Film className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[14px] font-semibold text-slate-800">
                    動画ファイルを読み込む
                  </div>
                  <div className="text-[12px] text-slate-600 mt-1">
                    ここにドラッグ＆ドロップするか、クリックして選択
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">MP4 / AVI / MOV / MKV</div>
                </div>
              </>
            )}
          </button>

          <div className="rounded-xl glass-subtle px-3 py-2 flex items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-500 shrink-0">パス</span>
            <ScrollablePathInput
              value={calibration.video}
              onChange={(e) => onChangeCalibration({ video: e.target.value })}
              placeholder="選択された動画パス"
              className="flex-1 min-w-0 bg-transparent text-[12px] font-mono text-slate-800 focus:outline-none"
            />
          </div>
        </div>

        {/* Persistent Execution Log */}
        <div className="glass-panel rounded-2xl p-4 h-[44%] min-h-[190px] flex flex-col">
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

          <div className="flex-1 min-h-0 overflow-y-auto mt-2 space-y-1 pr-1 font-mono text-[11px] leading-relaxed">
            {logs.length === 0 ? (
              <div className="text-slate-400 py-4 text-center font-sans text-[12px]">
                解析を実行するとここにログが蓄積されます（自動削除されません）
              </div>
            ) : (
              logs.map((entry) =>
                entry.tone === "divider" ? (
                  <div
                    key={entry.id}
                    className="text-[11px] text-indigo-700 font-semibold border-t border-indigo-200/70 pt-1.5 mt-1.5"
                  >
                    {entry.text}
                  </div>
                ) : (
                  <div
                    key={entry.id}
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
                )
              )
            )}
            <div ref={logEndRef} />
          </div>
        </div>
      </div>

      {/* Right Column (3): Output Folder + Detailed Settings (Sliders & ArUco Sample) + Run & Existing */}
      <div className="min-h-0 flex flex-col gap-3.5">
        {/* Output Folder */}
        <div className="glass-panel rounded-2xl px-4 py-2.5 flex items-center gap-3">
          <span className="text-[13px] font-bold text-slate-800 shrink-0">出力フォルダ</span>
          <ScrollablePathInput
            value={calibration.output}
            onChange={(e) => onChangeCalibration({ output: e.target.value })}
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

        {/* Detailed Settings */}
        <div className="glass-panel rounded-2xl p-4 flex-1 min-h-0 overflow-y-auto space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-slate-900">詳細設定</h2>
            <span className="text-[11px] text-slate-500">ArUco 辞書・ボード仕様・解析変域</span>
          </div>

          {/* ArUco Dictionary + Real Sample + Board dimensions */}
          <div className="rounded-xl glass-subtle p-3 flex flex-wrap items-center gap-4">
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
                <select
                  value={calibration.dictionary}
                  onChange={(e) => onChangeCalibration({ dictionary: e.target.value })}
                  className="mt-1 rounded-lg bg-white/85 border border-white px-2.5 py-1 text-[12px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                >
                  {dictionaries.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                {arucoSample && (
                  <div className="text-[10px] text-slate-500 mt-0.5 font-mono">
                    ID=0 例（{arucoSample.grid} / {arucoSample.count}種）
                  </div>
                )}
              </div>
            </div>

            <div className="flex-1 min-w-[230px] grid grid-cols-4 gap-2">
              <label className="text-[11px] font-medium text-slate-600">
                横マス
                <NumericParamInput
                  value={calibration.squares_x}
                  fallbackValue={fallbackCalibration.squares_x}
                  onValueChange={(nextValue) => onChangeCalibration({ squares_x: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums"
                />
              </label>
              <label className="text-[11px] font-medium text-slate-600">
                縦マス
                <NumericParamInput
                  value={calibration.squares_y}
                  fallbackValue={fallbackCalibration.squares_y}
                  onValueChange={(nextValue) => onChangeCalibration({ squares_y: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums"
                />
              </label>
              <label className="text-[11px] font-medium text-slate-600">
                マス(mm)
                <NumericParamInput
                  value={calibration.square_length}
                  fallbackValue={fallbackCalibration.square_length}
                  onValueChange={(nextValue) => onChangeCalibration({ square_length: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums"
                />
              </label>
              <label className="text-[11px] font-medium text-slate-600">
                ﾏｰｶｰ(mm)
                <NumericParamInput
                  value={calibration.marker_length}
                  fallbackValue={fallbackCalibration.marker_length}
                  onValueChange={(nextValue) => onChangeCalibration({ marker_length: nextValue })}
                  className="mt-1 w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* Sliders + Numeric Inputs */}
          <div className="space-y-2.5">
            {(
              [
                {
                  key: "stride",
                  label: "間引き (stride)",
                  min: 1,
                  max: 30,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "top_n",
                  label: "採用フレーム上限 (top_n)",
                  min: 5,
                  max: 100,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "blur_threshold",
                  label: "ブレ閾値 (blur_threshold)",
                  min: 0,
                  max: 150,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "min_corners",
                  label: "最小コーナー数 (min_corners)",
                  min: 4,
                  max: 50,
                  step: 1,
                  isFloat: false,
                },
                {
                  key: "low_coverage",
                  label: "低カバレッジ閾値 (low_coverage)",
                  min: 0,
                  max: 1,
                  step: 0.05,
                  isFloat: true,
                },
              ] as const
            ).map((item) => {
              const numVal = clampNum(
                calibration[item.key],
                fallbackCalibration[item.key],
                item.min,
                item.max,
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
                    max={item.max}
                    step={item.step}
                    value={numVal}
                    onChange={(e) => onChangeCalibration({ [item.key]: e.target.value })}
                    className="glass-slider w-full"
                  />
                  <NumericParamInput
                    value={calibration[item.key]}
                    fallbackValue={fallbackCalibration[item.key]}
                    onValueChange={(nextValue) => onChangeCalibration({ [item.key]: nextValue })}
                    className="rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums text-right text-slate-900"
                  />
                </div>
              );
            })}

            <div className="grid grid-cols-[190px_1fr_68px] items-center gap-3 pt-1">
              <span className="text-[12px] font-medium text-slate-700">
                最大スキャンフレーム数（0=全編）
              </span>
              <div className="text-[11px] text-slate-500">上限を設けず全編スキャンする場合は 0</div>
              <NumericParamInput
                value={calibration.max_frames}
                fallbackValue={fallbackCalibration.max_frames}
                onValueChange={(nextValue) => onChangeCalibration({ max_frames: nextValue })}
                className="rounded-lg bg-white/80 border border-white px-2 py-1 text-[12px] font-mono tabular-nums text-right text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Bottom Split: Run Controls + Progress Bar | Existing Data */}
        <div className="glass-panel rounded-2xl p-4 grid grid-cols-[7fr_3fr] gap-4 items-stretch">
          {/* Left: Mode, Colab settings, Start/Cancel, Smooth Gradient Progress */}
          <div className="flex flex-col justify-between gap-2.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl glass-subtle p-1 gap-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onChangeColab({ mode: "local" })}
                  className={[
                    "px-3 py-1 rounded-lg text-[12px] font-semibold transition-all duration-150",
                    !isColab
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900",
                  ].join(" ")}
                >
                  ローカル
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onChangeColab({ mode: lastColabSubModeRef.current })}
                  className={[
                    "px-3 py-1 rounded-lg text-[12px] font-semibold transition-all duration-150",
                    isColab
                      ? "bg-white text-blue-700 shadow-sm"
                      : "text-slate-600 hover:text-slate-900",
                  ].join(" ")}
                >
                  Colab
                </button>
              </div>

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
                  onClick={() => void onStartCalibration()}
                  className="btn-wide flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  解析開始
                </button>
              )}

              {!busy && hasCalibration && (
                <button
                  type="button"
                  onClick={onNext}
                  className="shrink-0 px-3 py-2 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white"
                >
                  次へ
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
                    "h-full rounded-full transition-[width] duration-300 ease-out",
                    busy ? "progress-gradient-running" : "progress-gradient-idle",
                  ].join(" ")}
                  style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
                />
              </div>
            </div>
          </div>

          {/* Right: Existing Calibration Data */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setImportDrag(true);
            }}
            onDragLeave={() => setImportDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setImportDrag(false);
              const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
              if (f?.path) onChangeImport(f.path);
            }}
            className={[
              "rounded-xl border p-2.5 flex flex-col justify-between gap-2 transition-colors duration-150",
              importDrag
                ? "border-blue-500 bg-blue-500/10"
                : "border-white/70 bg-white/40",
            ].join(" ")}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-bold text-slate-800">既存データ</span>
              <button
                type="button"
                onClick={() => void handlePickImport()}
                className="btn-compact shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
              >
                <FolderOpen className="w-3.5 h-3.5 text-blue-600" />
                参照
              </button>
            </div>
            <ScrollablePathInput
              value={calibrationImport}
              onChange={(e) => onChangeImport(e.target.value)}
              placeholder=".npz / .npy"
              className="w-full rounded-lg bg-white/80 border border-white px-2 py-1 text-[11px] font-mono text-slate-800 focus:outline-none"
            />
            <button
              type="button"
              disabled={busy || !calibrationImport.trim()}
              onClick={() => void handleImport()}
              className="btn-wide w-full py-1.5 rounded-lg bg-white/80 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white disabled:opacity-45"
            >
              読込
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
