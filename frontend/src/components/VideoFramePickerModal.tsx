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
  Pause,
  Play,
  X,
} from "lucide-react";
import { VideoPickerSession, waitForApi } from "../api/bridge";
import { useModalPresence } from "../hooks/useModalPresence";
import { FastFrameBuffer } from "../utils/videoFrameBuffer";

interface VideoFramePickerModalProps {
  open: boolean;
  videoPath: string;
  initialFrameIndex: number;
  initialFrameCount?: number;
  initialFps?: number;
  initialPreviewUrl?: string;
  preloadedSession?: VideoPickerSession | null;
  onConfirm: (frameIndex: number) => void;
  onClose: () => void;
}

function normalizePath(p: string): string {
  return p.trim().replace(/\//g, "\\").toLowerCase();
}

function formatTimecode(frameIndex: number, fps: number): string {
  if (!Number.isFinite(fps) || fps <= 0) return "--:--.--";
  const totalSec = Math.max(0, frameIndex / fps);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(2).padStart(5, "0")}`;
}

export const VideoFramePickerModal: React.FC<VideoFramePickerModalProps> = React.memo(({
  open,
  videoPath,
  initialFrameIndex,
  initialFrameCount = 0,
  initialFps = 0,
  initialPreviewUrl = "",
  preloadedSession = null,
  onConfirm,
  onClose,
}) => {
  const { rendered, visible } = useModalPresence(open, 190);
  const [session, setSession] = useState<VideoPickerSession | null>(null);
  const [draftIndex, setDraftIndex] = useState(initialFrameIndex);
  const [frameInput, setFrameInput] = useState(String(initialFrameIndex));
  const [frameCount, setFrameCount] = useState(initialFrameCount);
  const [fps, setFps] = useState(initialFps);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [hasCanvasFrame, setHasCanvasFrame] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [aheadLoading, setAheadLoading] = useState(false);
  const [cacheProgress, setCacheProgress] = useState<{
    count: number;
    total: number;
  } | null>(null);
  const [initializing, setInitializing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [streamReady, setStreamReady] = useState(false);

  // Keep open animation (200ms) completely free of FastFrameBuffer / audio loading
  useEffect(() => {
    if (!open) {
      setStreamReady(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStreamReady(true);
    }, 210);
    return () => window.clearTimeout(timer);
  }, [open]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const frameInputRef = useRef<HTMLInputElement | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);
  const bufferRef = useRef<FastFrameBuffer | null>(null);
  const sessionIdRef = useRef(0);
  const frameCountRef = useRef(frameCount);
  frameCountRef.current = frameCount;
  const fpsRef = useRef(fps);
  fpsRef.current = fps;
  const draftIndexRef = useRef(draftIndex);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const isDraggingRef = useRef(false);
  const lastDrawnFrameRef = useRef(-1);
  const lastDrawnIsExactRef = useRef(false);
  const fineSettleTimerRef = useRef<number | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const fallbackFetchRef = useRef<AbortController | null>(null);
  const lastProgressCountRef = useRef(-1);
  const initialFrameIndexRef = useRef(initialFrameIndex);
  initialFrameIndexRef.current = initialFrameIndex;
  const initialFrameCountRef = useRef(initialFrameCount);
  initialFrameCountRef.current = initialFrameCount;
  const initialFpsRef = useRef(initialFps);
  initialFpsRef.current = initialFps;
  const preloadedSessionRef = useRef(preloadedSession);
  preloadedSessionRef.current = preloadedSession;

  const clampFrame = useCallback((idx: number, count: number) => {
    const rounded = Math.round(Number.isFinite(idx) ? idx : 0);
    if (count > 0) {
      return Math.max(0, Math.min(count - 1, rounded));
    }
    return Math.max(0, rounded);
  }, []);

  const syncDomReadout = useCallback((frame: number) => {
    const count = frameCountRef.current;
    const maxSlider = Math.max(0, count > 0 ? count - 1 : Math.max(frame, 0));
    if (sliderRef.current) {
      sliderRef.current.value = String(Math.min(frame, maxSlider));
    }
    if (frameInputRef.current && document.activeElement !== frameInputRef.current) {
      frameInputRef.current.value = String(frame);
    }
    if (timecodeRef.current) {
      const totalTime =
        count > 0 && fpsRef.current > 0 ? formatTimecode(count - 1, fpsRef.current) : "--:--.--";
      timecodeRef.current.textContent = `${formatTimecode(frame, fpsRef.current)} / ${totalTime}`;
    }
  }, []);

  const cancelFineSettle = useCallback(() => {
    if (fineSettleTimerRef.current !== null) {
      window.clearTimeout(fineSettleTimerRef.current);
      fineSettleTimerRef.current = null;
    }
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  const paintBitmapToCanvas = useCallback(
    (frameIdx: number, bmp: ImageBitmap, isExact: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      ctx.drawImage(bmp, 0, 0);
      lastDrawnFrameRef.current = frameIdx;
      lastDrawnIsExactRef.current = isExact;
      setHasCanvasFrame(true);
    },
    []
  );

  const syncAheadLoading = useCallback((frame: number) => {
    const buf = bufferRef.current;
    if (!buf || isPlayingRef.current || isDraggingRef.current) {
      setAheadLoading(false);
      return;
    }
    setAheadLoading(!buf.isAheadReady(frame, buf.getDirection()));
  }, []);

  const fetchSingleFrameFallback = useCallback(
    (activeSession: VideoPickerSession, targetFrame: number) => {
      fallbackFetchRef.current?.abort();
      const controller = new AbortController();
      fallbackFetchRef.current = controller;
      const url = activeSession.frame_url_template.replace(
        "{frame}",
        String(targetFrame)
      );
      void fetch(url, { signal: controller.signal })
        .then(async (res) => {
          if (controller.signal.aborted) return;
          if (!res.ok || res.status === 204) {
            setErrorMsg(`フレーム #${targetFrame} の読み込みに失敗しました (HTTP ${res.status})`);
            return;
          }
          const blob = await res.blob();
          if (controller.signal.aborted) return;
          const bmp = await createImageBitmap(blob);
          if (controller.signal.aborted || isPlayingRef.current) {
            bmp.close();
            return;
          }
          paintBitmapToCanvas(targetFrame, bmp, draftIndexRef.current === targetFrame);
          bmp.close();
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setErrorMsg(err instanceof Error ? err.message : String(err));
        });
    },
    [paintBitmapToCanvas]
  );

  const paintFrame = useCallback(
    (rawTarget: number, delta?: number, isDragging = false) => {
      const target = clampFrame(rawTarget, frameCountRef.current);
      if (lastDrawnFrameRef.current !== target) {
        lastDrawnIsExactRef.current = false;
      }
      draftIndexRef.current = target;
      setDraftIndex(target);
      setFrameInput(String(target));
      syncDomReadout(target);
      setErrorMsg(null);

      const buf = bufferRef.current;
      if (!buf) return;

      cancelFineSettle();
      buf.notifyMotion(target, delta, isDragging);
      syncAheadLoading(target);

      const stepDir =
        delta !== undefined && delta !== 0 ? (delta > 0 ? 1 : -1) : undefined;
      const isFastStepping = delta !== undefined && Math.abs(delta) >= 8;
      const fineDir = stepDir ?? buf.getDirection();

      const best = buf.getBestBitmapSync(target, stepDir);
      if (best) {
        if (best.isExact) {
          if (
            lastDrawnFrameRef.current !== target ||
            !lastDrawnIsExactRef.current
          ) {
            paintBitmapToCanvas(target, best.bmp, true);
          }
          if (!isDragging && !isFastStepping) {
            const isSingleStep = delta !== undefined && Math.abs(delta) === 1;
            buf.scheduleFineFocus(target, isSingleStep, fineDir);
          }
          return;
        }
        const lastDrawn = lastDrawnFrameRef.current;
        const isCloser =
          lastDrawn === -1 ||
          Math.abs(best.frame - target) < Math.abs(lastDrawn - target);
        const isMonotonic =
          stepDir === undefined ||
          lastDrawn === -1 ||
          (lastDrawn - target) * stepDir > 0 ||
          (best.frame - lastDrawn) * stepDir > 0;
        if (isCloser && isMonotonic) {
          paintBitmapToCanvas(best.frame, best.bmp, false);
        }
      }

      if (isDragging) return;

      if (!isFastStepping) {
        const isSingleStep = delta !== undefined && Math.abs(delta) === 1;
        buf.scheduleFineFocus(target, isSingleStep, fineDir);
      } else {
        fineSettleTimerRef.current = window.setTimeout(() => {
          fineSettleTimerRef.current = null;
          if (!isPlayingRef.current && draftIndexRef.current === target) {
            buf.scheduleFineFocus(target, true, fineDir);
          }
        }, 120);
      }

      if (session && !buf.getBitmapSync(target)) {
        fallbackTimerRef.current = window.setTimeout(() => {
          fallbackTimerRef.current = null;
          if (
            !isPlayingRef.current &&
            draftIndexRef.current === target &&
            lastDrawnFrameRef.current !== target
          ) {
            fetchSingleFrameFallback(session, target);
          }
        }, 180);
      }
    },
    [clampFrame, cancelFineSettle, paintBitmapToCanvas, syncAheadLoading, syncDomReadout, session, fetchSingleFrameFallback]
  );

  const stepToFrame = useCallback(
    (rawTarget: number, explicitDelta?: number) => {
      if (isPlayingRef.current) {
        isPlayingRef.current = false;
        setIsPlaying(false);
      }
      const prev = draftIndexRef.current;
      const target = clampFrame(rawTarget, frameCountRef.current);
      const delta = explicitDelta !== undefined ? explicitDelta : target - prev;
      paintFrame(target, delta === 0 ? undefined : delta, false);
    },
    [clampFrame, paintFrame]
  );

  const togglePlay = useCallback(() => {
    if (!session) return;
    if (isPlayingRef.current) {
      const pausedFrame = draftIndexRef.current;
      isPlayingRef.current = false;
      setIsPlaying(false);
      setDraftIndex(pausedFrame);
      setFrameInput(String(pausedFrame));
      syncDomReadout(pausedFrame);
      return;
    }
    const maxFrame = Math.max(0, frameCountRef.current - 1);
    if (maxFrame > 0 && draftIndexRef.current >= maxFrame) {
      draftIndexRef.current = 0;
      setDraftIndex(0);
      setFrameInput("0");
      syncDomReadout(0);
    }
    isPlayingRef.current = true;
    setIsPlaying(true);
  }, [session, syncDomReadout]);

  const handleClose = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    onClose();
  }, [onClose]);

  const handleConfirm = useCallback(() => {
    isPlayingRef.current = false;
    setIsPlaying(false);
    const inputEl = frameInputRef.current;
    if (inputEl && document.activeElement === inputEl) {
      const parsed = Number(inputEl.value);
      if (Number.isFinite(parsed)) {
        const next = clampFrame(parsed, frameCountRef.current);
        draftIndexRef.current = next;
      }
    }
    onConfirm(draftIndexRef.current);
  }, [onConfirm, clampFrame]);

  // Initialize / resolve session when modal opens
  useEffect(() => {
    if (!open) {
      sessionIdRef.current += 1;
      cancelFineSettle();
      fallbackFetchRef.current?.abort();
      fallbackFetchRef.current = null;
      audioRef.current?.pause();
      bufferRef.current?.dispose();
      bufferRef.current = null;
      isPlayingRef.current = false;
      setIsPlaying(false);
      setAheadLoading(false);
      setInitializing(false);
      return;
    }

    const activeRun = ++sessionIdRef.current;
    isPlayingRef.current = false;
    setIsPlaying(false);
    setHasCanvasFrame(false);
    setErrorMsg(null);
    setAheadLoading(false);
    setCacheProgress(null);
    lastProgressCountRef.current = -1;
    lastDrawnFrameRef.current = -1;
    lastDrawnIsExactRef.current = false;

    const initialCount = initialFrameCountRef.current > 0 ? initialFrameCountRef.current : 0;
    frameCountRef.current = initialCount;
    setFrameCount(initialCount);
    fpsRef.current = initialFpsRef.current;
    setFps(initialFpsRef.current);
    const clampedInit = clampFrame(initialFrameIndexRef.current, initialCount);
    draftIndexRef.current = clampedInit;
    setDraftIndex(clampedInit);
    setFrameInput(String(clampedInit));

    const preloaded = preloadedSessionRef.current;
    const matchedPreload =
      preloaded &&
      normalizePath(preloaded.file_path) === normalizePath(videoPath)
        ? preloaded
        : null;

    if (matchedPreload) {
      setSession(matchedPreload);
      setInitializing(false);
      return;
    }

    setSession(null);
    setInitializing(true);
    void waitForApi()
      .then((api) => api.prepare_video_picker(videoPath))
      .then((res) => {
        if (sessionIdRef.current !== activeRun) return;
        if (!res.ok || !res.token || !res.stream_url) {
          setErrorMsg(res.error || "動画の読み込みに失敗しました。");
          setInitializing(false);
          return;
        }
        setSession(res as VideoPickerSession);
        setInitializing(false);
      })
      .catch((err) => {
        if (sessionIdRef.current !== activeRun) return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setInitializing(false);
      });
  }, [open, videoPath, clampFrame, cancelFineSettle]);

  // Attach FastFrameBuffer when session is ready and open animation has completed
  useEffect(() => {
    if (!open || !rendered || !session || !streamReady) return;

    const count = Math.max(0, session.frame_count || 0);
    if (count > 0) {
      frameCountRef.current = count;
      setFrameCount(count);
    }
    if (session.fps > 0) {
      fpsRef.current = session.fps;
      setFps(session.fps);
    }
    if (session.width > 0 && session.height > 0) {
      setSize({ w: session.width, h: session.height });
    }

    const clampedInit = clampFrame(draftIndexRef.current, count);
    draftIndexRef.current = clampedInit;
    setDraftIndex(clampedInit);
    setFrameInput(String(clampedInit));
    syncDomReadout(clampedInit);

    const buf = new FastFrameBuffer(
      session,
      (stats) => {
        if (bufferRef.current !== buf) return;
        const done = stats.scrubTotal > 0 && stats.scrubCount >= stats.scrubTotal;
        if (
          done ||
          lastProgressCountRef.current === -1 ||
          Math.abs(stats.scrubCount - lastProgressCountRef.current) >= 10
        ) {
          lastProgressCountRef.current = stats.scrubCount;
          setCacheProgress({
            count: stats.scrubCount,
            total: stats.scrubTotal,
          });
        }
        if (stats.lastError) {
          setErrorMsg(stats.lastError);
        }
        if (done && !isPlayingRef.current && !isDraggingRef.current) {
          setAheadLoading(!buf.isAheadReady(draftIndexRef.current, buf.getDirection()));
        }
      },
      (readyFrame, bmp) => {
        if (bufferRef.current !== buf) return;
        const latest = draftIndexRef.current;

        if (isPlayingRef.current) {
          // While playing, immediately draw newly arrived frames if closer to current playhead
          const lastDrawn = lastDrawnFrameRef.current;
          const isNotFuture = readyFrame <= latest;
          const isCloser =
            lastDrawn === -1 ||
            Math.abs(readyFrame - latest) < Math.abs(lastDrawn - latest);
          const isForward = lastDrawn === -1 || readyFrame > lastDrawn;
          if (isNotFuture && isCloser && isForward) {
            paintBitmapToCanvas(readyFrame, bmp, readyFrame === latest);
          }
          return;
        }

        setAheadLoading(
          !isDraggingRef.current &&
            !buf.isAheadReady(latest, buf.getDirection())
        );
        if (readyFrame === latest) {
          paintBitmapToCanvas(readyFrame, bmp, true);
          return;
        }
        if (lastDrawnIsExactRef.current) return;
        const dir = buf.getDirection();
        const lastDrawn = lastDrawnFrameRef.current;
        const isNotFuture = (readyFrame - latest) * dir <= 0;
        const isCloser =
          lastDrawn === -1 ||
          Math.abs(readyFrame - latest) < Math.abs(lastDrawn - latest);
        const isMonotonic =
          lastDrawn === -1 ||
          (lastDrawn - latest) * dir > 0 ||
          (readyFrame - lastDrawn) * dir > 0;
        if (isNotFuture && isCloser && isMonotonic) {
          paintBitmapToCanvas(readyFrame, bmp, false);
        }
      }
    );
    bufferRef.current = buf;

    buf.notifyMotion(clampedInit, undefined, false);
    buf.scheduleFineFocus(clampedInit, true, 1);
    setAheadLoading(!buf.isAheadReady(clampedInit, 1));
    fetchSingleFrameFallback(session, clampedInit);

    return () => {
      cancelFineSettle();
      fallbackFetchRef.current?.abort();
      fallbackFetchRef.current = null;
      if (bufferRef.current === buf) {
        bufferRef.current = null;
      }
      // Defer ImageBitmap.close() until the 190ms close animation finishes
      window.setTimeout(() => {
        buf.dispose();
      }, 200);
    };
  }, [open, rendered, session, streamReady, clampFrame, paintBitmapToCanvas, cancelFineSettle, fetchSingleFrameFallback, syncDomReadout]);

  // Audio-Master-Clock + Cached Canvas Playback (~24fps dynamic scrub step, zero React re-renders per frame)
  const prevPlayingRef = useRef(false);
  useEffect(() => {
    const wasPlaying = prevPlayingRef.current;
    prevPlayingRef.current = isPlaying;

    if (!open || !session) return;

    if (!isPlaying) {
      audioRef.current?.pause();
      if (wasPlaying) {
        const pausedFrame = draftIndexRef.current;
        setDraftIndex(pausedFrame);
        setFrameInput(String(pausedFrame));
        syncDomReadout(pausedFrame);
        paintFrame(pausedFrame, undefined, false);
        if (!lastDrawnIsExactRef.current || lastDrawnFrameRef.current !== pausedFrame) {
          fetchSingleFrameFallback(session, pausedFrame);
        }
      }
      return;
    }

    cancelFineSettle();
    setAheadLoading(false);

    const maxFrame = Math.max(0, session.frame_count - 1);
    const effectiveFps = session.fps > 0 ? session.fps : 30;
    const scrubStep = Math.max(1, session.scrub_step || 1);
    const startFrame = clampFrame(draftIndexRef.current, maxFrame);
    if (lastDrawnFrameRef.current > startFrame) {
      lastDrawnFrameRef.current = -1;
    }
    const startSec = Math.max(0, startFrame / effectiveFps);
    const wallStartMs = performance.now();
    let lastMotionFrame = startFrame;
    let rafId = 0;
    let active = true;

    const audioEl = session.has_audio ? audioRef.current : null;
    let usingAudioClock = false;

    if (audioEl) {
      const startAudio = () => {
        if (!active) return;
        try {
          if (Math.abs(audioEl.currentTime - startSec) > 0.03) {
            audioEl.currentTime = startSec;
          }
          const playPromise = audioEl.play();
          if (playPromise && typeof playPromise.then === "function") {
            playPromise
              .then(() => {
                if (active) {
                  usingAudioClock = true;
                }
              })
              .catch(() => {
                usingAudioClock = false;
              });
          } else {
            usingAudioClock = true;
          }
        } catch {
          usingAudioClock = false;
        }
      };
      startAudio();
    }

    const tick = () => {
      if (!active) return;

      let mediaTime: number;
      if (usingAudioClock && audioEl && !audioEl.paused && !audioEl.ended) {
        mediaTime = audioEl.currentTime;
      } else if (usingAudioClock && audioEl && audioEl.ended) {
        draftIndexRef.current = maxFrame;
        syncDomReadout(maxFrame);
        setDraftIndex(maxFrame);
        setFrameInput(String(maxFrame));
        setIsPlaying(false);
        return;
      } else {
        mediaTime = startSec + (performance.now() - wallStartMs) / 1000.0;
      }

      const targetFrame = clampFrame(
        Math.floor(mediaTime * effectiveFps + 0.001),
        maxFrame
      );
      draftIndexRef.current = targetFrame;
      syncDomReadout(targetFrame);

      const buf = bufferRef.current;
      if (buf) {
        if (Math.abs(targetFrame - lastMotionFrame) >= scrubStep) {
          lastMotionFrame = targetFrame;
          buf.notifyMotion(targetFrame, scrubStep, false);
        }
        const best = buf.getBestBitmapSync(
          targetFrame,
          1,
          false,
          lastDrawnFrameRef.current,
          true
        );
        if (
          best &&
          best.frame <= targetFrame &&
          (lastDrawnFrameRef.current === -1 ||
            best.frame > lastDrawnFrameRef.current)
        ) {
          paintBitmapToCanvas(best.frame, best.bmp, best.isExact);
        }
      }

      if (targetFrame >= maxFrame) {
        audioEl?.pause();
        setDraftIndex(maxFrame);
        setFrameInput(String(maxFrame));
        setIsPlaying(false);
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
      audioEl?.pause();
    };
  }, [isPlaying, open, session, clampFrame, cancelFineSettle, paintBitmapToCanvas, paintFrame, fetchSingleFrameFallback, syncDomReadout]);

  const commitFrameInput = useCallback(() => {
    const raw = frameInputRef.current?.value ?? frameInput;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setFrameInput(String(draftIndexRef.current));
      syncDomReadout(draftIndexRef.current);
      return;
    }
    stepToFrame(parsed);
  }, [frameInput, stepToFrame, syncDomReadout]);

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
        handleClose();
        return;
      }
      if (isEditingInput) return;

      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const delta = e.shiftKey ? -10 : -1;
        stepToFrame(draftIndexRef.current + delta, delta);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const delta = e.shiftKey ? 10 : 1;
        stepToFrame(draftIndexRef.current + delta, delta);
      } else if (e.key === "Enter") {
        e.preventDefault();
        handleConfirm();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleClose, handleConfirm, stepToFrame, togglePlay]);

  if (!rendered) return null;

  const maxSlider = Math.max(
    0,
    frameCount > 0 ? frameCount - 1 : Math.max(draftIndex, 0)
  );
  const totalTimeText =
    frameCount > 0 && fps > 0 ? formatTimecode(frameCount - 1, fps) : "--:--.--";
  const currentTimeText = formatTimecode(draftIndex, fps);
  const fileName = videoPath.split(/[\\/]/).pop() || videoPath;

  return createPortal(
    <>
      <div
        className={[
          "fixed inset-0 z-50 bg-slate-900/30 transition-opacity duration-200 ease-out",
          visible ? "opacity-100" : "opacity-0",
        ].join(" ")}
        onClick={handleClose}
      />

      <div className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="true"
          className={[
            "pointer-events-auto glass-modal rounded-3xl w-[920px] max-w-[94vw] max-h-[90vh] flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
            visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
          ].join(" ")}
          style={{ willChange: "transform, opacity" }}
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
              onClick={handleClose}
              className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600"
              aria-label="閉じる"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Preview area */}
          <div className="px-6 pt-4 pb-2 flex-1 min-h-[260px] flex flex-col">
            <div className="relative flex-1 min-h-[240px] max-h-[54vh] rounded-2xl bg-slate-950/95 border border-slate-900/10 flex items-center justify-center p-4 overflow-hidden">
              {!hasCanvasFrame && initialPreviewUrl && (
                <img
                  src={initialPreviewUrl}
                  alt={`フレーム #${draftIndex}`}
                  className="max-h-full max-w-full object-contain rounded-lg select-none"
                  draggable={false}
                />
              )}

              <canvas
                ref={canvasRef}
                className="max-h-full max-w-full object-contain rounded-lg select-none"
                style={{
                  display: hasCanvasFrame ? "block" : "none",
                }}
              />

              {streamReady && session?.has_audio && session.audio_url && (
                <audio
                  ref={audioRef}
                  key={session.token}
                  src={session.audio_url}
                  preload="auto"
                  style={{ display: "none" }}
                />
              )}

              {!hasCanvasFrame && !initialPreviewUrl && (
                <div className="text-[13px] text-slate-300 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  フレームを読み込んでいます...
                </div>
              )}

              {(initializing || (!isPlaying && aheadLoading)) && (
                <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-slate-900/75 text-white text-[11px] font-medium flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {cacheProgress && cacheProgress.total > 0
                    ? `先読み中... (${cacheProgress.count.toLocaleString()} / ${cacheProgress.total.toLocaleString()})`
                    : "先読み中..."}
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
                ref={sliderRef}
                type="range"
                min={0}
                max={maxSlider}
                step={1}
                value={Math.min(draftIndex, maxSlider)}
                disabled={maxSlider <= 0}
                onPointerDown={() => {
                  isDraggingRef.current = true;
                  if (isPlayingRef.current) {
                    isPlayingRef.current = false;
                    setIsPlaying(false);
                  }
                }}
                onPointerUp={() => {
                  isDraggingRef.current = false;
                  const target = draftIndexRef.current;
                  bufferRef.current?.flushSeekSettled(target);
                  syncAheadLoading(target);
                  bufferRef.current?.scheduleFineFocus(target, false, 1);
                  if (session) {
                    fetchSingleFrameFallback(session, target);
                  }
                }}
                onPointerCancel={() => {
                  isDraggingRef.current = false;
                }}
                onTouchEnd={() => {
                  isDraggingRef.current = false;
                  const target = draftIndexRef.current;
                  bufferRef.current?.flushSeekSettled(target);
                  syncAheadLoading(target);
                  bufferRef.current?.scheduleFineFocus(target, false, 1);
                }}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (isPlayingRef.current) {
                    isPlayingRef.current = false;
                    setIsPlaying(false);
                  }
                  const prev = draftIndexRef.current;
                  paintFrame(next, next - prev, isDraggingRef.current);
                }}
                className="glass-slider flex-1"
                aria-label="フレーム位置"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => stepToFrame(draftIndexRef.current - 10, -10)}
                  disabled={draftIndex <= 0 && !isPlaying}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="10フレーム戻る (Shift + ←)"
                >
                  <ChevronsLeft className="w-3.5 h-3.5" />
                  10F
                </button>
                <button
                  type="button"
                  onClick={() => stepToFrame(draftIndexRef.current - 1, -1)}
                  disabled={draftIndex <= 0 && !isPlaying}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="1フレーム戻る (←)"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  1F
                </button>
                <button
                  type="button"
                  onClick={togglePlay}
                  disabled={!session}
                  className="btn-compact inline-flex items-center justify-center px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-semibold text-slate-800 disabled:opacity-40"
                  title={isPlaying ? "一時停止 (Space)" : "再生 (Space)"}
                  aria-label={isPlaying ? "一時停止" : "再生"}
                >
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => stepToFrame(draftIndexRef.current + 1, 1)}
                  disabled={!isPlaying && frameCount > 0 && draftIndex >= frameCount - 1}
                  className="btn-compact inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-xl glass-subtle hover:bg-white text-[12px] font-mono font-semibold text-slate-800 disabled:opacity-40"
                  title="1フレーム進む (→)"
                >
                  1F
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => stepToFrame(draftIndexRef.current + 10, 10)}
                  disabled={!isPlaying && frameCount > 0 && draftIndex >= frameCount - 1}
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
                    ref={frameInputRef}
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
                    className="w-20 rounded-lg glass-subtle px-2 py-1 text-right text-[12px] font-mono text-slate-900 focus:outline-none focus:border-blue-400/75"
                  />
                  <span className="text-slate-500">
                    / {frameCount > 0 ? (frameCount - 1).toLocaleString() : "?"}
                  </span>
                </label>
                <span ref={timecodeRef} className="text-slate-500">
                  {currentTimeText} / {totalTimeText}
                </span>
              </div>
            </div>

            <div className="pt-1 flex items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                ヒント: Space で再生/一時停止、← / → キーで1フレーム、Shift + ← / → で10フレーム移動、Enter で採用
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-2 rounded-xl glass-subtle hover:bg-white text-[13px] font-semibold text-slate-700"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={handleConfirm}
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
});
