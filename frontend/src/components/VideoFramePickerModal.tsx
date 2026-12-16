import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Film,
  Loader2,
  X,
} from "lucide-react";
import { waitForApi } from "../api/bridge";
import { useModalPresence } from "../hooks/useModalPresence";

interface VideoFramePickerModalProps {
  open: boolean;
  videoPath: string;
  initialFrameIndex: number;
  initialFrameCount?: number;
  initialFps?: number;
  initialPreviewUrl?: string;
  onConfirm: (frameIndex: number) => void;
  onClose: () => void;
}

function formatTimecode(frameIndex: number, fps: number): string {
  if (!Number.isFinite(fps) || fps <= 0) return "--:--.--";
  const totalSec = Math.max(0, frameIndex / fps);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(2).padStart(5, "0")}`;
}

export const VideoFramePickerModal: React.FC<VideoFramePickerModalProps> = ({
  open,
  videoPath,
  initialFrameIndex,
  initialFrameCount = 0,
  initialFps = 0,
  initialPreviewUrl = "",
  onConfirm,
  onClose,
}) => {
  const { rendered, visible } = useModalPresence(open, 190);
  const [draftIndex, setDraftIndex] = useState(initialFrameIndex);
  const [frameInput, setFrameInput] = useState(String(initialFrameIndex));
  const [frameCount, setFrameCount] = useState(initialFrameCount);
  const [fps, setFps] = useState(initialFps);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [previewUrl, setPreviewUrl] = useState(initialPreviewUrl);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const queuedIndexRef = useRef<number | null>(null);
  const sessionIdRef = useRef(0);
  const frameCountRef = useRef(frameCount);
  frameCountRef.current = frameCount;
  const draftIndexRef = useRef(draftIndex);
  draftIndexRef.current = draftIndex;

  const clampFrame = useCallback((idx: number, count: number) => {
    const rounded = Math.round(Number.isFinite(idx) ? idx : 0);
    if (count > 0) {
      return Math.max(0, Math.min(count - 1, rounded));
    }
    return Math.max(0, rounded);
  }, []);

  const requestFrame = useCallback(
    async (rawTarget: number) => {
      const target = clampFrame(rawTarget, frameCountRef.current);
      setDraftIndex(target);
      setFrameInput(String(target));
      setErrorMsg(null);

      if (inFlightRef.current) {
        queuedIndexRef.current = target;
        return;
      }

      const activeSession = sessionIdRef.current;
      inFlightRef.current = true;
      setLoading(true);
      let nextTarget: number | null = target;

      try {
        const api = await waitForApi();
        while (nextTarget !== null && sessionIdRef.current === activeSession) {
          const currentTarget: number = nextTarget;
          queuedIndexRef.current = null;
          const res = await api.preview_video_frame(videoPath, currentTarget);
          if (sessionIdRef.current !== activeSession) break;

          if (!res.ok) {
            setErrorMsg(res.error || "フレームの読み込みに失敗しました。");
          } else {
            const actualCount = typeof res.frame_count === "number" ? res.frame_count : frameCountRef.current;
            const actualIdx = typeof res.frame_index === "number" ? res.frame_index : currentTarget;
            if (actualCount > 0) {
              frameCountRef.current = actualCount;
              setFrameCount(actualCount);
            }
            if (typeof res.fps === "number" && res.fps > 0) {
              setFps(res.fps);
            }
            if (res.width && res.height) {
              setSize({ w: res.width, h: res.height });
            }
            if (res.preview_url) {
              setPreviewUrl(res.preview_url);
            }
            if (queuedIndexRef.current === null) {
              setDraftIndex(actualIdx);
              setFrameInput(String(actualIdx));
            }
          }

          const queued: number | null = queuedIndexRef.current;
          if (queued !== null && queued !== currentTarget) {
            nextTarget = clampFrame(queued, frameCountRef.current);
          } else {
            nextTarget = null;
          }
        }
      } catch (err) {
        if (sessionIdRef.current === activeSession) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (sessionIdRef.current === activeSession) {
          inFlightRef.current = false;
          queuedIndexRef.current = null;
          setLoading(false);
        }
      }
    },
    [clampFrame, videoPath]
  );

  useEffect(() => {
    if (!open) {
      sessionIdRef.current += 1;
      inFlightRef.current = false;
      queuedIndexRef.current = null;
      return;
    }
    sessionIdRef.current += 1;
    inFlightRef.current = false;
    queuedIndexRef.current = null;
    setFrameCount(initialFrameCount);
    frameCountRef.current = initialFrameCount;
    setFps(initialFps);
    setPreviewUrl(initialPreviewUrl);
    setErrorMsg(null);
    void requestFrame(initialFrameIndex);
  }, [open, videoPath, initialFrameIndex, initialFrameCount, initialFps, initialPreviewUrl, requestFrame]);

  const commitFrameInput = useCallback(() => {
    const parsed = Number(frameInput);
    if (!Number.isFinite(parsed)) {
      setFrameInput(String(draftIndexRef.current));
      return;
    }
    void requestFrame(parsed);
  }, [frameInput, requestFrame]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isEditingInput =
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          (active as HTMLElement).isContentEditable) &&
        (active as HTMLInputElement).type !== "range";

      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (isEditingInput) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        void requestFrame(draftIndexRef.current - (e.shiftKey ? 10 : 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        void requestFrame(draftIndexRef.current + (e.shiftKey ? 10 : 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        onConfirm(draftIndexRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, onConfirm, requestFrame]);

  if (!rendered) return null;

  const maxSlider = Math.max(0, frameCount > 0 ? frameCount - 1 : Math.max(draftIndex, 0));
  const totalTimeText = frameCount > 0 && fps > 0 ? formatTimecode(frameCount - 1, fps) : "--:--.--";
  const currentTimeText = formatTimecode(draftIndex, fps);
  const fileName = videoPath.split(/[\\/]/).pop() || videoPath;

  return createPortal(
    <>
      <div
        className={[
          "fixed inset-0 z-50 bg-slate-900/30 transition-opacity duration-200 ease-out",
          visible ? "opacity-100" : "opacity-0",
        ].join(" ")}
        onClick={onClose}
      />

      <div className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="true"
          className={[
            "pointer-events-auto glass-modal rounded-3xl w-[920px] max-w-[94vw] max-h-[90vh] flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
            visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
          ].join(" ")}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-white/70 flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-blue-500/15 text-blue-600 flex items-center justify-center shrink-0">
                <Film className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[16px] font-bold text-slate-900 truncate">
                  基準フレームを選択
                </h2>
                <div className="text-[11px] font-mono text-slate-500 truncate">
                  {fileName}
                  {size.w > 0 && size.h > 0 ? ` · ${size.w} × ${size.h} px` : ""}
                  {fps > 0 ? ` · ${fps.toFixed(2)} fps` : ""}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600"
              aria-label="閉じる"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Preview area */}
          <div className="px-6 pt-4 pb-2 flex-1 min-h-[260px] flex flex-col">
            <div className="relative flex-1 min-h-[240px] max-h-[54vh] rounded-2xl bg-slate-950/95 border border-slate-900/10 flex items-center justify-center p-4 overflow-hidden">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={`フレーム #${draftIndex}`}
                  className="max-h-full max-w-full object-contain rounded-lg select-none"
                  draggable={false}
                />
              ) : (
                <div className="text-[13px] text-slate-300 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  フレームを読み込んでいます...
                </div>
              )}

              {loading && previewUrl && (
                <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-slate-900/75 text-white text-[11px] font-medium flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  読込中
                </div>
              )}

              {errorMsg && (
                <div className="absolute bottom-3 left-3 right-3 px-3 py-2 rounded-xl bg-rose-950/90 border border-rose-400/50 text-rose-100 text-[12px]">
                  {errorMsg}
                </div>
              )}
            </div>
          </div>

          {/* Controls */}
          <div className="px-6 py-4 space-y-3 border-t border-white/70 shrink-0">
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={maxSlider}
                step={1}
                value={Math.min(draftIndex, maxSlider)}
                disabled={maxSlider <= 0}
                onChange={(e) => void requestFrame(Number(e.target.value))}
                className="glass-slider flex-1"
                aria-label="フレーム位置"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void requestFrame(draftIndex - 10)}
                  disabled={draftIndex <= 0}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="10フレーム戻る (Shift + ←)"
                >
                  <ChevronsLeft className="w-3.5 h-3.5" />
                  10F
                </button>
                <button
                  type="button"
                  onClick={() => void requestFrame(draftIndex - 1)}
                  disabled={draftIndex <= 0}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="1フレーム戻る (←)"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  1F
                </button>
                <button
                  type="button"
                  onClick={() => void requestFrame(draftIndex + 1)}
                  disabled={frameCount > 0 && draftIndex >= frameCount - 1}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="1フレーム進む (→)"
                >
                  1F
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void requestFrame(draftIndex + 10)}
                  disabled={frameCount > 0 && draftIndex >= frameCount - 1}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="10フレーム進む (Shift + →)"
                >
                  10F
                  <ChevronsRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-3 text-[12px] font-mono tabular-nums text-slate-700">
                <label className="inline-flex items-center gap-1.5">
                  <span className="text-slate-500">フレーム</span>
                  <input
                    type="number"
                    min={0}
                    max={frameCount > 0 ? frameCount - 1 : undefined}
                    value={frameInput}
                    onChange={(e) => setFrameInput(e.target.value)}
                    onBlur={commitFrameInput}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitFrameInput();
                      }
                    }}
                    className="w-20 rounded-lg glass-subtle px-2 py-1 text-right text-[12px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                  <span className="text-slate-500">
                    / {frameCount > 0 ? (frameCount - 1).toLocaleString() : "?"}
                  </span>
                </label>
                <span className="text-slate-500">
                  {currentTimeText} / {totalTimeText}
                </span>
              </div>
            </div>

            <div className="pt-1 flex items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                ヒント: ← / → キーで1フレーム、Shift + ← / → で10フレーム移動、Enter で採用
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl glass-subtle hover:bg-white text-[13px] font-semibold text-slate-700"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={() => onConfirm(draftIndex)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm"
                >
                  <Check className="w-4 h-4" />
                  このフレームを採用
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
};
