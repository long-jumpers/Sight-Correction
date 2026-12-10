import React, { useCallback, useEffect, useRef, useState } from "react";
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
import { PhaseDef, PhaseHeader } from "./components/PhaseHeader";
import { ToastContainer, ToastItem } from "./components/Toast";
import { CalibrationPage, LogEntry } from "./pages/CalibrationPage";
import { CompletionPage } from "./pages/CompletionPage";
import { HomographyPage } from "./pages/HomographyPage";
import { PointPage } from "./pages/PointPage";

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
};

const DEFAULT_BOARD: BoardForm = { dpi: "300", output: "" };
const DEFAULT_HOMOGRAPHY: HomographyForm = { image: "", width: "", height: "", output: "" };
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
  const [maxUnlockedPhase, setMaxUnlockedPhase] = useState(0);

  const [calibration, setCalibration] = useState<CalibrationForm>(DEFAULT_CALIBRATION);
  const [board, setBoard] = useState<BoardForm>(DEFAULT_BOARD);
  const [homography, setHomography] = useState<HomographyForm>(DEFAULT_HOMOGRAPHY);
  const [colab, setColab] = useState<ColabForm>(DEFAULT_COLAB);
  const [colabRuntimes, setColabRuntimes] = useState<string[]>(["CPU", "T4", "L4", "A100", "H100"]);
  const [calibrationImport, setCalibrationImport] = useState("");
  const [homographyImport, setHomographyImport] = useState("");
  const [resolutionChoice, setResolutionChoice] = useState("calibration");
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [dictionaries, setDictionaries] = useState<string[]>(["DICT_4X4_50"]);

  const [boardModalOpen, setBoardModalOpen] = useState(false);
  const [colabModalOpen, setColabModalOpen] = useState(false);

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
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);
  const saveTimerRef = useRef<number | null>(null);

  const appendLog = useCallback((text: string, tone: LogEntry["tone"] = "normal") => {
    const id = logIdRef.current++;
    setLogs((prev) => [...prev.slice(-500), { id, time: nowStamp(), text, tone }]);
  }, []);

  const notify = useCallback(
    (message: string, tone: ToastItem["tone"] = "info", title?: string) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev, { id, title, message, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4200);
    },
    []
  );

  useEffect(() => {
    let active = true;
    waitForApi()
      .then((api) => api.get_initial_state())
      .then((state) => {
        if (!active) return;
        if (!state.ok) {
          setInitError(state.error || "初期設定の読み込みに失敗しました。");
          return;
        }
        setCalibration(state.calibration);
        setBoard(state.board);
        setHomography(state.homography);
        if (state.colab) setColab(state.colab);
        if (state.colab_runtimes?.length) setColabRuntimes(state.colab_runtimes);
        setCalibrationImport(state.calibration_import);
        setHomographyImport(state.homography_import);
        setResolutionChoice(state.resolution_choice);
        setLoupeEnabled(state.loupe_enabled);
        if (state.dictionaries?.length) setDictionaries(state.dictionaries);
        setReady(true);
      })
      .catch((err) => {
        if (active) setInitError(String(err));
      });
    return () => {
      active = false;
    };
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
        if (ev.suggested_homography_output) {
          setHomography((prev) => ({ ...prev, output: ev.suggested_homography_output! }));
        }
        setMaxUnlockedPhase((prev) => Math.max(prev, 1));
        setCurrentPhase(1);
        notify(
          ev.calibration.rmse != null
            ? `再投影誤差 RMSE = ${ev.calibration.rmse.toFixed(4)} px`
            : "キャリブレーション結果を保存しました",
          "success",
          "キャリブレーション完了"
        );
      }
    });
  }, [appendLog, notify]);

  useEffect(() => {
    if (!ready) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      waitForApi()
        .then((api) =>
          api.save_settings({
            calibration,
            board,
            homography,
            colab,
            calibration_import: calibrationImport,
            homography_import: homographyImport,
            resolution_choice: resolutionChoice,
            loupe_enabled: loupeEnabled,
            advanced_calibration_open: true,
          })
        )
        .catch(() => {});
    }, 350);
  }, [
    ready,
    calibration,
    board,
    homography,
    colab,
    calibrationImport,
    homographyImport,
    resolutionChoice,
    loupeEnabled,
  ]);

  const handleStartCalibration = async () => {
    setProgressPct(0);
    setProgressDetail(
      colab.mode === "local" ? "ワーカーを起動しています..." : "Colab へ接続・送信しています..."
    );
    appendLog(`--- 解析開始 (${colab.mode}) ---`, "divider");
    setCalBusy(true);
    const api = await waitForApi();
    const res = await api.start_calibration({
      ...calibration,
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
  };

  const handleCancelCalibration = async () => {
    const api = await waitForApi();
    await api.cancel_calibration();
  };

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

  if (!ready) {
    return (
      <div className="h-screen flex items-center justify-center text-[13px] text-slate-700 font-medium">
        読み込み中...
      </div>
    );
  }

  return (
    <div className="h-screen w-screen relative overflow-hidden flex flex-col">
      {/* Fixed pastel light orbs for Glassmorphism depth */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden z-0">
        <div className="absolute -top-24 -left-20 w-[440px] h-[440px] rounded-full bg-sky-300/45 blur-3xl" />
        <div className="absolute top-1/3 right-[-80px] w-[480px] h-[480px] rounded-full bg-indigo-300/40 blur-3xl" />
        <div className="absolute -bottom-28 left-1/3 w-[420px] h-[420px] rounded-full bg-pink-200/45 blur-3xl" />
      </div>

      <div className="relative z-10 flex-1 min-h-0 flex flex-col">
        <PhaseHeader
          phases={PHASES}
          currentPhase={currentPhase}
          maxUnlockedPhase={maxUnlockedPhase}
          onSelectPhase={setCurrentPhase}
          onOpenBoardModal={() => setBoardModalOpen(true)}
        />

        {currentPhase === 0 && (
          <CalibrationPage
            calibration={calibration}
            colab={colab}
            calibrationImport={calibrationImport}
            dictionaries={dictionaries}
            busy={calBusy}
            progressPct={progressPct}
            progressDetail={progressDetail}
            logs={logs}
            hasCalibration={calResult !== null}
            onChangeCalibration={(patch) => setCalibration((prev) => ({ ...prev, ...patch }))}
            onChangeColab={(patch) => setColab((prev) => ({ ...prev, ...patch }))}
            onChangeImport={setCalibrationImport}
            onOpenColabSettings={() => setColabModalOpen(true)}
            onStartCalibration={handleStartCalibration}
            onCancelCalibration={handleCancelCalibration}
            onClearLogs={() => setLogs([])}
            onCalibrationReady={(result, suggestedHom, autoAdvance) => {
              setCalResult(result);
              if (suggestedHom) {
                setHomography((prev) => ({ ...prev, output: suggestedHom }));
              }
              setMaxUnlockedPhase((prev) => Math.max(prev, 1));
              if (autoAdvance) setCurrentPhase(1);
            }}
            onNotify={notify}
            onNext={() => {
              setMaxUnlockedPhase((prev) => Math.max(prev, 1));
              setCurrentPhase(1);
            }}
          />
        )}

        {currentPhase === 1 && (
          <HomographyPage
            calibration={calResult}
            homography={homography}
            homographyImport={homographyImport}
            resolutionChoice={resolutionChoice}
            onChangeHomography={(patch) => setHomography((prev) => ({ ...prev, ...patch }))}
            onChangeImport={setHomographyImport}
            onChangeResolutionChoice={setResolutionChoice}
            onPreparedImage={(info) => {
              setPreparedImage(info);
              setPoints([]);
              setMaxUnlockedPhase((prev) => Math.max(prev, 2));
              setCurrentPhase(2);
            }}
            onLoadedCompletion={(comp) => {
              setCompletion(comp);
              setMaxUnlockedPhase(3);
              setCurrentPhase(3);
            }}
            onNotify={notify}
            onBack={() => setCurrentPhase(0)}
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
            onSaved={(comp) => {
              setCompletion(comp);
              setMaxUnlockedPhase(3);
              setCurrentPhase(3);
            }}
            onNotify={notify}
            onBack={() => setCurrentPhase(1)}
          />
        )}

        {currentPhase === 3 && completion && (
          <CompletionPage
            completion={completion}
            onNotify={notify}
            onBackToSettings={() => setCurrentPhase(1)}
            onReselectPoints={preparedImage ? () => setCurrentPhase(2) : undefined}
          />
        )}
      </div>

      <BoardModal
        open={boardModalOpen}
        calibration={calibration}
        board={board}
        dictionaries={dictionaries}
        onChangeCalibration={(patch) => setCalibration((prev) => ({ ...prev, ...patch }))}
        onChangeBoard={(patch) => setBoard((prev) => ({ ...prev, ...patch }))}
        onNotify={notify}
        onClose={() => setBoardModalOpen(false)}
      />

      <ColabSettingsModal
        open={colabModalOpen}
        colab={colab}
        runtimes={colabRuntimes}
        onChangeColab={(patch) => setColab((prev) => ({ ...prev, ...patch }))}
        onNotify={notify}
        onClose={() => setColabModalOpen(false)}
      />

      <ToastContainer
        items={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
      />
    </div>
  );
};

export default App;
