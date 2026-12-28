import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearDecodedImageSlot } from "./utils/decodedImageCache";
import { initGlassBackdropCache } from "./utils/glassBackdropCache";
import { GlassPanel } from "./components/GlassPanel";
import {
  BoardForm,
  CalibrationForm,
  CalibrationResult,
  ColabForm,
  HomographyCompletion,
  HomographyForm,
  subscribeCalibrationEvents,
  waitForApi,
} from "./api/bridge";
import { BoardModal } from "./components/BoardModal";
import { ColabSettingsModal } from "./components/ColabSettingsModal";
import { MeasureSegment } from "./components/MeasureCanvas";
import { isValidNumericString } from "./components/NumericParamInput";
import { ConflictModalInfo, OverwriteConflictModal } from "./components/OverwriteConflictModal";
import { PhaseDef, PhaseHeader } from "./components/PhaseHeader";
import { ToastContainer, ToastItem } from "./components/Toast";
import { CalibrationPage, LogEntry, prefetchArucoSample } from "./pages/CalibrationPage";
import { CompletionPage } from "./pages/CompletionPage";
import { HomographyPage } from "./pages/HomographyPage";
import { PointPage } from "./pages/PointPage";
import { VerificationPage, VerifyPageState } from "./pages/VerificationPage";

const PHASES: PhaseDef[] = [
  { title: "カメラキャリブレーション" },
  { title: "ホモグラフィ設定" },
  { title: "四隅の選択" },
  { title: "行列出力" },
];

const DEFAULT_CALIBRATION: CalibrationForm = {
  video: "",
  output: "",
  squares_x: "7",
  squares_y: "5",
  square_length: "30",
  marker_length: "22",
  dictionary: "DICT_4X4_50",
  top_n: "30",
  stride: "5",
  blur_threshold: "30",
  min_corners: "8",
  max_frames: "0",
  low_coverage: "0.40",
  k3_mode: "auto",
  cpu_mode: "standard",
};

const DEFAULT_BOARD: BoardForm = { dpi: "300", output: "" };
const DEFAULT_HOMOGRAPHY: HomographyForm = { image: "", frame_index: 0, width: "", height: "", output: "" };

const CALIBRATION_NUMERIC_KEYS = [
  "squares_x",
  "squares_y",
  "square_length",
  "marker_length",
  "top_n",
  "stride",
  "blur_threshold",
  "min_corners",
  "max_frames",
  "low_coverage",
] as const;

const BOARD_NUMERIC_KEYS = ["dpi"] as const;
const HOMOGRAPHY_NUMERIC_KEYS = ["width", "height"] as const;

function sanitizeNumericFields<T extends object, K extends keyof T>(
  current: T,
  fallback: T,
  keys: readonly K[],
  allowEmpty = false
): T {
  const next = { ...current };
  for (const key of keys) {
    const raw = String(next[key] ?? "").trim();
    if (allowEmpty && raw === "") {
      next[key] = "" as T[K];
    } else {
      next[key] = (isValidNumericString(raw) ? raw : fallback[key]) as T[K];
    }
  }
  return next;
}
const DEFAULT_COLAB: ColabForm = {
  mode: "local",
  runtime: "T4",
  high_mem: false,
  notebook_url: "",
  notebook_token: "",
};

function nowStamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState("");
  const [currentPhase, setCurrentPhase] = useState(0);

  const [calibration, setCalibration] = useState<CalibrationForm>(DEFAULT_CALIBRATION);
  const [board, setBoard] = useState<BoardForm>(DEFAULT_BOARD);
  const [homography, setHomography] = useState<HomographyForm>(DEFAULT_HOMOGRAPHY);
  const [lastValidCalibration, setLastValidCalibration] =
    useState<CalibrationForm>(DEFAULT_CALIBRATION);
  const [lastValidBoard, setLastValidBoard] = useState<BoardForm>(DEFAULT_BOARD);
  const [lastValidHomography, setLastValidHomography] =
    useState<HomographyForm>(DEFAULT_HOMOGRAPHY);
  const [colab, setColab] = useState<ColabForm>(DEFAULT_COLAB);
  const [colabRuntimes, setColabRuntimes] = useState<string[]>(["CPU", "T4", "L4", "A100", "H100"]);
  const [calibrationImport, setCalibrationImport] = useState("");
  const [resolutionChoice, setResolutionChoice] = useState("calibration");
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [dictionaries, setDictionaries] = useState<string[]>(["DICT_4X4_50"]);

  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyState, setVerifyState] = useState<VerifyPageState>({
    bundlePath: "",
    imagePath: "",
    frameIndex: 0,
    mediaMeta: null,
    data: null,
    warpedUrl: "",
    warpedScale: null,
    segments: [],
  });
  const [boardModalOpen, setBoardModalOpen] = useState(false);
  const [colabModalOpen, setColabModalOpen] = useState(false);
  const [calConflict, setCalConflict] = useState<ConflictModalInfo | null>(null);

  // Calibration runner state (persists across phase switches)
  const [calBusy, setCalBusy] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressDetail, setProgressDetail] = useState("処理開始を待っています");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const logIdRef = useRef(1);

  const [calResult, setCalResult] = useState<CalibrationResult | null>(null);
  const [preparedImage, setPreparedImage] = useState<{
    width: number;
    height: number;
    imageUrl: string;
  } | null>(null);
  const [points, setPoints] = useState<[number, number][]>([]);
  const [completion, setCompletion] = useState<HomographyCompletion | null>(null);
  const [measureSegments, setMeasureSegments] = useState<MeasureSegment[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);
  const saveTimerRef = useRef<number | null>(null);
  const hasSkippedInitialSaveRef = useRef(false);
  const lastSavedSettingsRef = useRef<string>("");
  const calStartLockRef = useRef(false);
  const homographyImageRef = useRef(homography.image);
  homographyImageRef.current = homography.image;
  const currentPhaseRef = useRef(currentPhase);
  currentPhaseRef.current = currentPhase;

  const resetDownstreamFromCalibration = useCallback(() => {
    clearDecodedImageSlot("/img/undistorted");
    clearDecodedImageSlot("/img/warped");
    setPreparedImage(null);
    setPoints([]);
    setCompletion(null);
    setMeasureSegments([]);
  }, []);

  const appendLog = useCallback((text: string, tone: LogEntry["tone"] = "normal") => {
    const id = logIdRef.current++;
    setLogs((prev) => [...prev.slice(-199), { id, time: nowStamp(), text, tone }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.map((item) => (item.id === id ? { ...item, leaving: true } : item)));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 190);
  }, []);

  const notify = useCallback(
    (message: string, tone: ToastItem["tone"] = "info", title?: string) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev, { id, title, message, tone }]);
      window.setTimeout(() => {
        dismissToast(id);
      }, 4200);
    },
    [dismissToast]
  );

  useEffect(() => {
    let active = true;
    let raf1 = 0;
    let raf2 = 0;
    let rafReveal = 0;

    // Wait until the pre-rendered shell (orbs + PhaseHeader + glass-panel) has painted on GPU
    const shellPaintedPromise = new Promise<void>((resolve) => {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          resolve();
        });
      });
    });

    waitForApi()
      .then(async (api) => {
        const warmupPromise =
          typeof api.wait_warmup === "function"
            ? api.wait_warmup().catch(() => ({ ok: true }))
            : Promise.resolve({ ok: true });
        const fontsPromise =
          document.fonts && document.fonts.ready
            ? document.fonts.ready.catch(() => undefined)
            : Promise.resolve();
        const [state] = await Promise.all([
          api.get_initial_state(),
          warmupPromise,
          fontsPromise,
          shellPaintedPromise,
        ]);
        if (!active) return null;
        if (!state.ok) {
          setInitError(state.error || "初期設定の読み込みに失敗しました。");
          return null;
        }
        const initialDict = state.calibration.dictionary || DEFAULT_CALIBRATION.dictionary;
        const sample = await prefetchArucoSample(initialDict);
        if (sample?.dataUrl) {
          await new Promise<void>((resolve) => {
            const img = new Image();
            img.src = sample.dataUrl;
            if (typeof img.decode === "function") {
              img.decode().then(() => resolve(), () => resolve());
            } else {
              img.onload = () => resolve();
              img.onerror = () => resolve();
            }
          });
        }
        return state;
      })
      .then((state) => {
        if (!active || !state) return;
        const initialCalibration = sanitizeNumericFields(
          state.calibration,
          DEFAULT_CALIBRATION,
          CALIBRATION_NUMERIC_KEYS
        );
        initialCalibration.k3_mode =
          state.calibration.k3_mode === "fixed" ? "fixed" : "auto";
        const initialBoard = sanitizeNumericFields(
          state.board,
          DEFAULT_BOARD,
          BOARD_NUMERIC_KEYS
        );
        const initialHomography = sanitizeNumericFields(
          state.homography,
          DEFAULT_HOMOGRAPHY,
          HOMOGRAPHY_NUMERIC_KEYS,
          true
        );
        setCalibration(initialCalibration);
        setLastValidCalibration(initialCalibration);
        setBoard(initialBoard);
        setLastValidBoard(initialBoard);
        setHomography(initialHomography);
        setLastValidHomography(initialHomography);
        if (state.colab) setColab(state.colab);
        if (state.colab_runtimes?.length) setColabRuntimes(state.colab_runtimes);
        setCalibrationImport(state.calibration_import);
        setResolutionChoice(state.resolution_choice);
        setLoupeEnabled(state.loupe_enabled);
        if (state.dictionaries?.length) setDictionaries(state.dictionaries);
        rafReveal = window.requestAnimationFrame(() => {
          if (active) setReady(true);
        });
      })
      .catch((err) => {
        if (active) setInitError(String(err));
      });
    return () => {
      active = false;
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (rafReveal) window.cancelAnimationFrame(rafReveal);
    };
  }, []);

  useEffect(() => {
    return initGlassBackdropCache();
  }, []);

  useEffect(() => {
    const preventWindowDrop = (e: DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener("dragover", preventWindowDrop);
    window.addEventListener("drop", preventWindowDrop);
    return () => {
      window.removeEventListener("dragover", preventWindowDrop);
      window.removeEventListener("drop", preventWindowDrop);
    };
  }, []);

  const applySuggestedHomographyOutput = useCallback((suggested?: string) => {
    if (!suggested) return;
    setHomography((prev) => ({ ...prev, output: suggested }));
  }, []);

  useEffect(() => {
    return subscribeCalibrationEvents((ev) => {
      if (ev.type === "progress" && ev.progress) {
        const overall = ev.progress.overall;
        if (typeof overall === "number" && Number.isFinite(overall)) {
          setProgressPct(Math.max(0, Math.min(100, overall)));
        }
        if (ev.progress.detail) {
          setProgressDetail(ev.progress.detail);
        }
      } else if (ev.type === "log" && ev.line) {
        appendLog(ev.line, "normal");
      } else if (ev.type === "cancelled") {
        setCalBusy(false);
        setProgressPct(0);
        setProgressDetail("解析が中断されました。");
        appendLog("解析がユーザーにより中断されました。", "error");
        notify("キャリブレーション解析を中断しました", "info");
      } else if (ev.type === "error") {
        setCalBusy(false);
        const errText = ev.error || "解析に失敗しました";
        setProgressDetail(errText);
        appendLog(`エラー: ${errText}`, "error");
        notify(errText, "danger", "解析エラー");
      } else if (ev.type === "done" && ev.calibration) {
        setCalBusy(false);
        setProgressPct(100);
        setProgressDetail("キャリブレーションが完了しました");
        appendLog(
          ev.calibration.rmse != null
            ? `完了: RMSE = ${ev.calibration.rmse.toFixed(4)} px`
            : "キャリブレーション完了",
          "success"
        );
        setCalResult(ev.calibration);
        resetDownstreamFromCalibration();
        applySuggestedHomographyOutput(ev.suggested_homography_output);
        if (currentPhaseRef.current === 0) {
          setCurrentPhase(1);
        }
        notify(
          ev.calibration.rmse != null
            ? `再投影誤差 RMSE = ${ev.calibration.rmse.toFixed(4)} px`
            : "キャリブレーション結果を保存しました",
          "success",
          "キャリブレーション完了"
        );
      }
    });
  }, [appendLog, applySuggestedHomographyOutput, notify, resetDownstreamFromCalibration]);

  const handleChangeCalibration = useCallback((patch: Partial<CalibrationForm>) => {
    setCalibration((prev) => ({ ...prev, ...patch }));
    const validPatch: Partial<CalibrationForm> = {};
    let hasValid = false;
    for (const key of CALIBRATION_NUMERIC_KEYS) {
      const val = patch[key];
      if (val !== undefined && isValidNumericString(val)) {
        validPatch[key] = val.trim();
        hasValid = true;
      }
    }
    if (hasValid) {
      setLastValidCalibration((prev) => ({ ...prev, ...validPatch }));
    }
  }, []);

  const handleChangeBoard = useCallback((patch: Partial<BoardForm>) => {
    setBoard((prev) => ({ ...prev, ...patch }));
    const validPatch: Partial<BoardForm> = {};
    let hasValid = false;
    for (const key of BOARD_NUMERIC_KEYS) {
      const val = patch[key];
      if (val !== undefined && isValidNumericString(val)) {
        validPatch[key] = val.trim();
        hasValid = true;
      }
    }
    if (hasValid) {
      setLastValidBoard((prev) => ({ ...prev, ...validPatch }));
    }
  }, []);

  const handleChangeHomography = useCallback((patch: Partial<HomographyForm>) => {
    if (patch.image !== undefined && patch.image !== homographyImageRef.current) {
      clearDecodedImageSlot("/img/undistorted");
      clearDecodedImageSlot("/img/warped");
      setPreparedImage(null);
      setPoints([]);
      setCompletion(null);
      setMeasureSegments([]);
    }
    setHomography((prev) => ({ ...prev, ...patch }));
    const validPatch: Partial<HomographyForm> = {};
    let hasValid = false;
    for (const key of HOMOGRAPHY_NUMERIC_KEYS) {
      const val = patch[key];
      if (val !== undefined && isValidNumericString(val)) {
        validPatch[key] = val.trim();
        hasValid = true;
      }
    }
    if (hasValid) {
      setLastValidHomography((prev) => ({ ...prev, ...validPatch }));
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (!hasSkippedInitialSaveRef.current) {
      hasSkippedInitialSaveRef.current = true;
      return;
    }
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      const safeCalibration = sanitizeNumericFields(
        calibration,
        lastValidCalibration,
        CALIBRATION_NUMERIC_KEYS
      );
      const safeBoard = sanitizeNumericFields(board, lastValidBoard, BOARD_NUMERIC_KEYS);
      const safeHomography = sanitizeNumericFields(
        homography,
        lastValidHomography,
        HOMOGRAPHY_NUMERIC_KEYS,
        true
      );
      const settingsPayload = {
        calibration: safeCalibration,
        board: safeBoard,
        homography: safeHomography,
        colab,
        calibration_import: calibrationImport,
        homography_import: "",
        resolution_choice: resolutionChoice,
        loupe_enabled: loupeEnabled,
        advanced_calibration_open: true,
      };
      const serialized = JSON.stringify(settingsPayload);
      if (serialized === lastSavedSettingsRef.current) {
        return;
      }
      waitForApi()
        .then((api) => api.save_settings(settingsPayload))
        .then((res) => {
          if (res?.ok) {
            lastSavedSettingsRef.current = serialized;
          }
        })
        .catch(() => {});
    }, 350);
  }, [
    ready,
    calibration,
    board,
    homography,
    lastValidCalibration,
    lastValidBoard,
    lastValidHomography,
    colab,
    calibrationImport,
    resolutionChoice,
    loupeEnabled,
  ]);

  const runStartCalibration = async (conflictMode: "overwrite" | "rename") => {
    setCalConflict(null);
    setProgressPct(0);
    setProgressDetail(
      colab.mode === "local" ? "ワーカーを起動しています..." : "Colab へ接続・送信しています..."
    );
    appendLog(`--- 解析開始 (${colab.mode}) ---`, "divider");
    setCalBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.start_calibration({
        ...calibration,
        conflict_mode: conflictMode,
        exec_mode: colab.mode,
        colab_runtime: colab.runtime,
        colab_high_mem: colab.high_mem,
        colab_url: colab.notebook_url,
        colab_token: colab.notebook_token,
      });
      if (!res.ok) {
        setCalBusy(false);
        const err = res.error || "開始できませんでした。";
        setProgressDetail(err);
        appendLog(`開始エラー: ${err}`, "error");
        notify(err, "warning");
      }
    } catch (err) {
      setCalBusy(false);
      const errText = err instanceof Error ? err.message : String(err);
      setProgressDetail(errText);
      appendLog(`開始エラー: ${errText}`, "error");
      notify(errText, "danger", "開始エラー");
    }
  };

  const handleStartCalibration = async () => {
    if (calBusy || calStartLockRef.current) return;
    calStartLockRef.current = true;
    try {
      if (calibration.video.trim() && calibration.output.trim()) {
        const api = await waitForApi();
        const check = await api.check_calibration_output_conflict(calibration.output);
        if (check.ok && check.has_conflict) {
          setCalConflict({
            title: "キャリブレーション出力先に既存ファイルがあります",
            outputDir: check.output_dir || calibration.output,
            existingFiles: check.existing_files,
            nextFiles: check.next_files,
          });
          return;
        }
      }
      await runStartCalibration("overwrite");
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      notify(errText, "danger", "開始エラー");
    } finally {
      calStartLockRef.current = false;
    }
  };

  const handleCancelCalibration = useCallback(async () => {
    try {
      const api = await waitForApi();
      await api.cancel_calibration();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "warning");
    }
  }, [notify]);

  const handleStartCalibrationRef = useRef<() => Promise<void>>(async () => {});
  handleStartCalibrationRef.current = handleStartCalibration;
  const stableStartCalibration = useCallback(() => handleStartCalibrationRef.current(), []);

  const handleChangeColab = useCallback((patch: Partial<ColabForm>) => {
    setColab((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleOpenVerifyPage = useCallback(() => setVerifyOpen(true), []);
  const handleCloseVerifyPage = useCallback(() => setVerifyOpen(false), []);
  const handleOpenBoardModal = useCallback(() => setBoardModalOpen(true), []);
  const handleCloseBoardModal = useCallback(() => setBoardModalOpen(false), []);
  const handleOpenColabModal = useCallback(() => setColabModalOpen(true), []);
  const handleCloseColabModal = useCallback(() => setColabModalOpen(false), []);
  const handleCancelCalConflict = useCallback(() => setCalConflict(null), []);
  const handleClearLogs = useCallback(() => setLogs([]), []);
  const handleBackTo0 = useCallback(() => setCurrentPhase(0), []);
  const handleBackTo1 = useCallback(() => setCurrentPhase(1), []);
  const handleBackTo2 = useCallback(() => setCurrentPhase(2), []);

  const handleCalibrationReady = useCallback(
    (result: CalibrationResult, suggestedHom?: string, autoAdvance?: boolean) => {
      setCalResult(result);
      resetDownstreamFromCalibration();
      applySuggestedHomographyOutput(suggestedHom);
      if (autoAdvance) setCurrentPhase(1);
    },
    [applySuggestedHomographyOutput, resetDownstreamFromCalibration]
  );

  const handlePreparedImage = useCallback(
    (info: { width: number; height: number; imageUrl: string }) => {
      clearDecodedImageSlot("/img/warped");
      setPreparedImage(info);
      setPoints([]);
      setCompletion(null);
      setMeasureSegments([]);
      setCurrentPhase(2);
    },
    []
  );

  const handleSavedHomography = useCallback((comp: HomographyCompletion) => {
    setCompletion(comp);
    setMeasureSegments([]);
    setCurrentPhase(3);
  }, []);

  const handleAppliedTestImage = useCallback(
    (
      warpedUrl: string,
      warpedScale: NonNullable<NonNullable<HomographyCompletion["diagnostics"]>["warped_scale"]>
    ) => {
      setMeasureSegments([]);
      setCompletion((prev) =>
        prev
          ? {
              ...prev,
              warped_preview_url: warpedUrl,
              diagnostics: prev.diagnostics
                ? { ...prev.diagnostics, warped_scale: warpedScale }
                : prev.diagnostics,
            }
          : prev
      );
    },
    []
  );

  const anyModalOpen = boardModalOpen || colabModalOpen || calConflict !== null;
  const hasCalResult = calResult !== null;
  const hasPreparedImage = preparedImage !== null;
  const hasCompletion = completion !== null;

  const unlockedPhases = useMemo(
    () => (ready ? [true, hasCalResult, hasPreparedImage, hasCompletion] : [true, false, false, false]),
    [ready, hasCalResult, hasPreparedImage, hasCompletion]
  );
  const completedPhases = useMemo(
    () => (ready ? [hasCalResult, hasPreparedImage, hasCompletion, hasCompletion] : [false, false, false, false]),
    [ready, hasCalResult, hasPreparedImage, hasCompletion]
  );

  if (initError) {
    return (
      <div className="h-screen flex items-center justify-center p-8">
        <div className="glass-modal max-w-md rounded-3xl p-6">
          <div className="text-[15px] font-bold text-rose-700">初期化エラー</div>
          <div className="text-[13px] text-slate-800 mt-2">{initError}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen relative overflow-hidden flex flex-col">
      {/* Fixed pastel light orbs for Glassmorphism depth (promoted to own GPU layer) */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden z-0 transform-gpu">
        <div className="absolute -top-24 -left-20 w-[440px] h-[440px] rounded-full bg-sky-300/45 blur-3xl" />
        <div className="absolute top-1/3 right-[-80px] w-[480px] h-[480px] rounded-full bg-indigo-300/40 blur-3xl" />
        <div className="absolute -bottom-28 left-1/3 w-[420px] h-[420px] rounded-full bg-pink-200/45 blur-3xl" />
      </div>

      <div className="app-main-surface relative z-10 flex-1 min-h-0 flex flex-col">
        {ready && verifyOpen ? (
          <VerificationPage
            state={verifyState}
            onChangeState={setVerifyState}
            onBack={handleCloseVerifyPage}
            onNotify={notify}
          />
        ) : (
          <>
            <PhaseHeader
              phases={PHASES}
              currentPhase={currentPhase}
              unlockedPhases={unlockedPhases}
              completedPhases={completedPhases}
              onSelectPhase={(idx) => {
                if (ready) setCurrentPhase(idx);
              }}
              onOpenVerifyPage={() => {
                if (ready) handleOpenVerifyPage();
              }}
              onOpenBoardModal={() => {
                if (ready) handleOpenBoardModal();
              }}
            />

            {!ready ? (
              <div className="flex-1 min-h-0 flex items-center justify-center">
                <GlassPanel className="rounded-2xl px-6 py-3.5 text-[13px] font-medium text-slate-700">
                  読み込み中...
                </GlassPanel>
              </div>
            ) : (
              <>
                {currentPhase === 0 && (
              <CalibrationPage
                calibration={calibration}
                fallbackCalibration={lastValidCalibration}
                colab={colab}
                calibrationImport={calibrationImport}
                dictionaries={dictionaries}
                busy={calBusy}
                dropEnabled={!anyModalOpen}
                progressPct={progressPct}
                progressDetail={progressDetail}
                logs={logs}
                onChangeCalibration={handleChangeCalibration}
                onChangeColab={handleChangeColab}
                onChangeImport={setCalibrationImport}
                onOpenColabSettings={handleOpenColabModal}
                onStartCalibration={stableStartCalibration}
                onCancelCalibration={handleCancelCalibration}
                onClearLogs={handleClearLogs}
                onCalibrationReady={handleCalibrationReady}
                onNotify={notify}
              />
            )}

            {currentPhase === 1 && (
              <HomographyPage
                calibration={calResult}
                homography={homography}
                fallbackHomography={lastValidHomography}
                resolutionChoice={resolutionChoice}
                dropEnabled={!anyModalOpen}
                onChangeHomography={handleChangeHomography}
                onChangeResolutionChoice={setResolutionChoice}
                onPreparedImage={handlePreparedImage}
                onNotify={notify}
                onBack={handleBackTo0}
              />
            )}

            {currentPhase === 2 && preparedImage && (
              <PointPage
                imageUrl={preparedImage.imageUrl}
                imageWidth={preparedImage.width}
                imageHeight={preparedImage.height}
                homography={homography}
                points={points}
                loupeEnabled={loupeEnabled}
                onChangePoints={setPoints}
                onToggleLoupe={setLoupeEnabled}
                onSaved={handleSavedHomography}
                onNotify={notify}
                onBack={handleBackTo1}
              />
            )}

            {currentPhase === 3 && completion && (
              <CompletionPage
                completion={completion}
                measureSegments={measureSegments}
                onChangeMeasureSegments={setMeasureSegments}
                onAppliedTestImage={handleAppliedTestImage}
                onNotify={notify}
                onBackToSettings={handleBackTo1}
                onReselectPoints={hasPreparedImage ? handleBackTo2 : undefined}
              />
            )}
              </>
            )}
          </>
        )}
      </div>

      <BoardModal
        open={boardModalOpen}
        calibration={calibration}
        fallbackCalibration={lastValidCalibration}
        board={board}
        fallbackBoard={lastValidBoard}
        dictionaries={dictionaries}
        onChangeCalibration={handleChangeCalibration}
        onChangeBoard={handleChangeBoard}
        onNotify={notify}
        onClose={handleCloseBoardModal}
      />

      <ColabSettingsModal
        open={colabModalOpen}
        colab={colab}
        runtimes={colabRuntimes}
        onChangeColab={handleChangeColab}
        onNotify={notify}
        onClose={handleCloseColabModal}
      />

      <OverwriteConflictModal
        open={calConflict !== null}
        info={calConflict}
        busy={calBusy}
        onOverwrite={() => void runStartCalibration("overwrite")}
        onRename={() => void runStartCalibration("rename")}
        onCancel={handleCancelCalConflict}
      />

      <ToastContainer
        items={toasts}
        onDismiss={dismissToast}
      />
    </div>
  );
};

export default App;
