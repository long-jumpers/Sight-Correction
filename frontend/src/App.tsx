import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BoardForm,
  CalibrationForm,
  CalibrationResult,
  ColabForm,
  HomographyCompletion,
  HomographyForm,
  waitForApi,
} from "./api/bridge";
import { StepDef, StepSidebar } from "./components/StepSidebar";
import { ToastContainer, ToastItem } from "./components/Toast";
import { BoardPage } from "./pages/BoardPage";
import { CalibrationPage } from "./pages/CalibrationPage";
import { CompletionPage } from "./pages/CompletionPage";
import { HomographyPage } from "./pages/HomographyPage";
import { PointPage } from "./pages/PointPage";

const STEPS: StepDef[] = [
  { title: "ボード作成", subtitle: "任意・PNG出力" },
  { title: "キャリブレーション", subtitle: "動画解析 / NPZ読込" },
  { title: "ホモグラフィ設定", subtitle: "基準画像と実寸" },
  { title: "四隅の選択", subtitle: "クリック＆ドラッグ調整" },
  { title: "完了", subtitle: "行列の確認・出力" },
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

export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState("");
  const [currentStep, setCurrentStep] = useState(0);
  const [maxUnlockedStep, setMaxUnlockedStep] = useState(1);

  const [calibration, setCalibration] = useState<CalibrationForm>(DEFAULT_CALIBRATION);
  const [board, setBoard] = useState<BoardForm>(DEFAULT_BOARD);
  const [homography, setHomography] = useState<HomographyForm>(DEFAULT_HOMOGRAPHY);
  const [colab, setColab] = useState<ColabForm>(DEFAULT_COLAB);
  const [colabRuntimes, setColabRuntimes] = useState<string[]>(["CPU", "T4", "L4", "A100", "H100"]);
  const [calibrationImport, setCalibrationImport] = useState("");
  const [homographyImport, setHomographyImport] = useState("");
  const [resolutionChoice, setResolutionChoice] = useState("calibration");
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [dictionaries, setDictionaries] = useState<string[]>(["DICT_4X4_50"]);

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
        setAdvancedOpen(state.advanced_calibration_open);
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

  // Debounced settings persistence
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
            advanced_calibration_open: advancedOpen,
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
    advancedOpen,
  ]);

  if (initError) {
    return (
      <div className="h-screen flex items-center justify-center bg-paper p-8">
        <div className="max-w-md border border-[#F4B4B4] bg-[#FDEEEE] rounded-lg p-6">
          <div className="text-[15px] font-semibold text-[#B91C1C]">初期化エラー</div>
          <div className="text-[13px] text-ink-primary mt-2">{initError}</div>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="h-screen flex items-center justify-center bg-paper text-[13px] text-ink-secondary">
        読み込み中...
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex overflow-hidden bg-paper text-ink-primary">
      <StepSidebar
        steps={STEPS}
        currentStep={currentStep}
        maxUnlockedStep={maxUnlockedStep}
        onSelectStep={setCurrentStep}
        hasCalibration={calResult !== null}
        calibrationRmse={calResult?.rmse ?? null}
      />

      <main className="flex-1 min-w-0 flex flex-col bg-paper">
        {currentStep === 0 && (
          <BoardPage
            calibration={calibration}
            board={board}
            dictionaries={dictionaries}
            onChangeCalibration={(patch) => setCalibration((prev) => ({ ...prev, ...patch }))}
            onChangeBoard={(patch) => setBoard((prev) => ({ ...prev, ...patch }))}
            onNotify={notify}
            onNext={() => setCurrentStep(1)}
          />
        )}

        {currentStep === 1 && (
          <CalibrationPage
            calibration={calibration}
            colab={colab}
            colabRuntimes={colabRuntimes}
            calibrationImport={calibrationImport}
            dictionaries={dictionaries}
            advancedOpen={advancedOpen}
            onChangeCalibration={(patch) => setCalibration((prev) => ({ ...prev, ...patch }))}
            onChangeColab={(patch) => setColab((prev) => ({ ...prev, ...patch }))}
            onChangeImport={setCalibrationImport}
            onToggleAdvanced={setAdvancedOpen}
            onCalibrationReady={(result, suggestedHom, autoAdvance) => {
              setCalResult(result);
              if (suggestedHom) {
                setHomography((prev) => ({ ...prev, output: suggestedHom }));
              }
              setMaxUnlockedStep((prev) => Math.max(prev, 2));
              if (autoAdvance) setCurrentStep(2);
            }}
            onNotify={notify}
            onBack={() => setCurrentStep(0)}
            onNext={() => {
              setMaxUnlockedStep((prev) => Math.max(prev, 2));
              setCurrentStep(2);
            }}
            hasCalibration={calResult !== null}
          />
        )}

        {currentStep === 2 && (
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
              setMaxUnlockedStep((prev) => Math.max(prev, 3));
              setCurrentStep(3);
            }}
            onLoadedCompletion={(comp) => {
              setCompletion(comp);
              setMaxUnlockedStep(4);
              setCurrentStep(4);
            }}
            onNotify={notify}
            onBack={() => setCurrentStep(1)}
          />
        )}

        {currentStep === 3 && preparedImage && (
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
              setMaxUnlockedStep(4);
              setCurrentStep(4);
            }}
            onNotify={notify}
            onBack={() => setCurrentStep(2)}
          />
        )}

        {currentStep === 4 && completion && (
          <CompletionPage
            completion={completion}
            onNotify={notify}
            onBackToSettings={() => setCurrentStep(2)}
            onReselectPoints={preparedImage ? () => setCurrentStep(3) : undefined}
          />
        )}
      </main>

      <ToastContainer
        items={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
      />
    </div>
  );
};

export default App;
