import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Download, Plug, Unplug } from "lucide-react";
import {
  CalibrationForm,
  CalibrationResult,
  ColabForm,
  ColabStatus,
  subscribeCalibrationEvents,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { PathDropField } from "../components/PathDropField";
import { PropertyRow } from "../components/PropertyRow";

interface CalibrationPageProps {
  calibration: CalibrationForm;
  colab: ColabForm;
  colabRuntimes: string[];
  calibrationImport: string;
  dictionaries: string[];
  advancedOpen: boolean;
  onChangeCalibration: (patch: Partial<CalibrationForm>) => void;
  onChangeColab: (patch: Partial<ColabForm>) => void;
  onChangeImport: (path: string) => void;
  onToggleAdvanced: (open: boolean) => void;
  onCalibrationReady: (
    result: CalibrationResult,
    suggestedHomographyOutput?: string,
    autoAdvance?: boolean
  ) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBack: () => void;
  onNext: () => void;
  hasCalibration: boolean;
}

const VIDEO_EXTS = [".mp4", ".avi", ".mov", ".mkv", ".m4v"];
const CAL_EXTS = [".npz", ".npy"];

export const CalibrationPage: React.FC<CalibrationPageProps> = ({
  calibration,
  colab,
  colabRuntimes,
  calibrationImport,
  dictionaries,
  advancedOpen,
  onChangeCalibration,
  onChangeColab,
  onChangeImport,
  onToggleAdvanced,
  onCalibrationReady,
  onNotify,
  onBack,
  onNext,
  hasCalibration,
}) => {
  const [busy, setBusy] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [indeterminate, setIndeterminate] = useState(false);
  const [progressDetail, setProgressDetail] = useState("処理開始を待っています");
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [colabStatus, setColabStatus] = useState<ColabStatus | null>(null);
  const [colabBusy, setColabBusy] = useState(false);
  const [notebookHealth, setNotebookHealth] = useState<ColabStatus["last_health"] | null>(null);

  useEffect(() => {
    if (colab.mode !== "colab_ssh") return;
    waitForApi()
      .then((api) => api.colab_get_status())
      .then((res) => {
        if (res.ok) setColabStatus(res as ColabStatus);
      })
      .catch(() => {});
  }, [colab.mode]);

  useEffect(() => {
    return subscribeCalibrationEvents((ev) => {
      if (ev.type === "progress" && ev.progress) {
        const overall = ev.progress.overall;
        setIndeterminate(Boolean(ev.progress.indeterminate) || overall == null);
        if (typeof overall === "number") {
          setProgressPct(Math.max(0, Math.min(100, overall)));
        }
        if (ev.progress.detail) {
          setProgressDetail(ev.progress.detail);
        }
      } else if (ev.type === "log" && ev.line) {
        setLogs((prev) => [...prev.slice(-200), ev.line!]);
      } else if (ev.type === "cancelled") {
        setBusy(false);
        setIndeterminate(false);
        setProgressPct(0);
        setProgressDetail("解析が中断されました。");
        onNotify("キャリブレーション解析を中断しました", "info");
      } else if (ev.type === "error") {
        setBusy(false);
        setIndeterminate(false);
        setProgressDetail(ev.error || "解析に失敗しました");
        onNotify(ev.error || "解析に失敗しました", "danger", "解析エラー");
      } else if (ev.type === "done" && ev.calibration) {
        setBusy(false);
        setIndeterminate(false);
        setProgressPct(100);
        setProgressDetail("キャリブレーションが完了しました");
        onCalibrationReady(ev.calibration, ev.suggested_homography_output, true);
        onNotify(
          ev.calibration.rmse != null
            ? `再投影誤差 RMSE = ${ev.calibration.rmse.toFixed(4)} px`
            : "キャリブレーション結果を保存しました",
          "success",
          "キャリブレーション完了"
        );
      }
    });
  }, [onCalibrationReady, onNotify]);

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

  const handleStart = async () => {
    setLogs([]);
    setProgressPct(0);
    setIndeterminate(true);
    setProgressDetail(
      colab.mode === "local" ? "ワーカーを起動しています..." : "Colab へ接続・送信しています..."
    );
    setBusy(true);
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
      setBusy(false);
      setIndeterminate(false);
      setProgressDetail("入力内容を確認してください");
      onNotify(res.error || "開始できませんでした。", "warning");
    }
  };

  const handleStartSsh = async () => {
    setColabBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.colab_start_ssh(colab.runtime, colab.high_mem);
      setColabStatus(res as ColabStatus);
      if (!res.ok) {
        onNotify(res.error || "Colab SSH 接続に失敗しました。", "danger");
        return;
      }
      onNotify(`Colab (${colab.runtime}) に接続しました`, "success");
    } finally {
      setColabBusy(false);
    }
  };

  const handleStopSsh = async () => {
    setColabBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.colab_stop_ssh();
      setColabStatus(res as ColabStatus);
      onNotify("Colab SSH 接続を切断しました", "info");
    } finally {
      setColabBusy(false);
    }
  };

  const handleTestNotebook = async () => {
    setColabBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.colab_test_connection(colab.notebook_url, colab.notebook_token);
      if (!res.ok || !res.health) {
        setNotebookHealth(null);
        onNotify(res.error || "接続テストに失敗しました。", "danger");
        return;
      }
      setNotebookHealth(res.health);
      onNotify(
        `接続成功: ${res.health.gpu || "CPU"} (${res.health.cpu_count || "-"} CPU, ${res.health.latency_ms} ms)`,
        "success"
      );
    } finally {
      setColabBusy(false);
    }
  };

  const handleExportNotebook = async () => {
    const api = await waitForApi();
    const res = await api.colab_export_notebook("");
    if (!res.ok) {
      onNotify(res.error || "ノートブックを保存できませんでした。", "warning");
      return;
    }
    if (!res.cancelled && res.path) {
      onNotify(`ノートブックを保存しました: ${res.path}`, "success");
    }
  };

  const handleCancel = async () => {
    const api = await waitForApi();
    await api.cancel_calibration();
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

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="max-w-[820px]">
          <h1 className="text-[22px] font-semibold tracking-tight text-ink-primary">
            カメラキャリブレーションを実行する
          </h1>
          <p className="text-[14px] text-ink-secondary leading-relaxed mt-1.5 max-w-[68ch]">
            ChArUco ボードを撮影した動画から内部パラメータと歪み係数を算出します。既存の{" "}
            <code className="font-mono text-[12px] bg-rail px-1.5 py-0.5 rounded">calibration.npz</code>{" "}
            を読み込むこともできます。
          </p>

          <div className="mt-6 inline-flex rounded-md border border-hairline bg-rail p-1 gap-1">
            {(
              [
                ["local", "ローカル（並列）"],
                ["colab_ssh", "Colab SSH直結"],
                ["colab_notebook", "Colab ノートブック"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                disabled={busy}
                onClick={() => onChangeColab({ mode })}
                className={[
                  "px-3 py-1.5 rounded text-[12px] font-medium transition-colors duration-100",
                  colab.mode === mode
                    ? "bg-paper text-ink-primary border border-hairline"
                    : "text-ink-secondary hover:text-ink-primary",
                ].join(" ")}
              >
                {label}
              </button>
            ))}
          </div>

          {colab.mode === "colab_ssh" && (
            <div className="mt-4 rounded-lg border border-hairline bg-rail p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <label className="text-[12px] text-ink-secondary flex items-center gap-2">
                    ランタイム
                    <select
                      value={colab.runtime}
                      disabled={busy || colabBusy}
                      onChange={(e) => onChangeColab({ runtime: e.target.value })}
                      className="rounded border border-hairline bg-paper px-2 py-1 text-[12px] font-mono text-ink-primary"
                    >
                      {colabRuntimes.map((rt) => (
                        <option key={rt} value={rt}>
                          {rt}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[12px] text-ink-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={colab.high_mem}
                      disabled={busy || colabBusy || colab.runtime === "L4"}
                      onChange={(e) => onChangeColab({ high_mem: e.target.checked })}
                      className="accent-optic"
                    />
                    High-RAM
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  {colabStatus?.connected ? (
                    <button
                      type="button"
                      disabled={busy || colabBusy}
                      onClick={() => void handleStopSsh()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-hairline-strong bg-paper hover:bg-[#EFEFEA] text-[12px] font-medium text-ink-primary"
                    >
                      <Unplug className="w-3.5 h-3.5" />
                      切断
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || colabBusy}
                      onClick={() => void handleStartSsh()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-hairline-strong bg-paper hover:bg-[#EFEFEA] text-[12px] font-medium text-ink-primary"
                    >
                      <Plug className="w-3.5 h-3.5" />
                      {colabBusy ? "接続中..." : "SSH接続を開始"}
                    </button>
                  )}
                </div>
              </div>

              <div className="text-[12px] text-ink-secondary flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  状態:{" "}
                  <strong className={colabStatus?.connected ? "text-[#15803D]" : "text-ink-primary"}>
                    {colabStatus?.connected ? "接続済み" : "未接続"}
                  </strong>
                </span>
                {colabStatus?.last_health && (
                  <span className="font-mono">
                    {colabStatus.last_health.gpu || "CPU"} ({colabStatus.last_health.cpu_count || "-"} CPU,{" "}
                    {colabStatus.last_health.latency_ms} ms)
                  </span>
                )}
                {colabStatus?.prereqs && !colabStatus.prereqs.has_colab_cli && (
                  <span className="text-[#A15C07]">
                    colab CLI が未検出です（手動接続は「Colab ノートブック」を使用できます）
                  </span>
                )}
              </div>
            </div>
          )}

          {colab.mode === "colab_notebook" && (
            <div className="mt-4 rounded-lg border border-hairline bg-rail p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="text-[12px] text-ink-secondary">
                  Colab でノートブックを実行し、セル 3 に表示された URL と API トークンを入力してください。
                </div>
                <button
                  type="button"
                  onClick={() => void handleExportNotebook()}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-hairline-strong bg-paper hover:bg-[#EFEFEA] text-[12px] font-medium text-ink-primary"
                >
                  <Download className="w-3.5 h-3.5" />
                  ノートブック (.ipynb) を保存
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  value={colab.notebook_url}
                  onChange={(e) => onChangeColab({ notebook_url: e.target.value })}
                  placeholder="https://xxxx.trycloudflare.com"
                  className="rounded border border-hairline bg-paper px-2.5 py-1.5 text-[12px] font-mono focus:outline-none focus:border-optic"
                />
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={colab.notebook_token}
                    onChange={(e) => onChangeColab({ notebook_token: e.target.value })}
                    placeholder="API トークン"
                    className="flex-1 min-w-0 rounded border border-hairline bg-paper px-2.5 py-1.5 text-[12px] font-mono focus:outline-none focus:border-optic"
                  />
                  <button
                    type="button"
                    disabled={colabBusy || !colab.notebook_url.trim() || !colab.notebook_token.trim()}
                    onClick={() => void handleTestNotebook()}
                    className="shrink-0 px-3 py-1.5 rounded border border-hairline-strong bg-paper hover:bg-[#EFEFEA] text-[12px] font-medium disabled:opacity-45"
                  >
                    {colabBusy ? "確認中..." : "接続テスト"}
                  </button>
                </div>
              </div>
              {notebookHealth && (
                <div className="text-[12px] font-mono text-[#15803D]">
                  接続 OK: {notebookHealth.gpu || "CPU"} ({notebookHealth.cpu_count || "-"} CPU,{" "}
                  {notebookHealth.latency_ms} ms)
                </div>
              )}
            </div>
          )}

          <div className="mt-7 border-t border-hairline">
            <PropertyRow label="入力動画" hint="MP4 / AVI / MOV に対応">
              <PathDropField
                value={calibration.video}
                onChange={(v) => onChangeCalibration({ video: v })}
                onBrowse={handlePickVideo}
                dropExtensions={VIDEO_EXTS}
                placeholder="動画ファイルをドラッグ＆ドロップ、または参照"
              />
            </PropertyRow>

            <PropertyRow label="出力フォルダ" hint="calibration.npz / .txt を保存">
              <PathDropField
                value={calibration.output}
                onChange={(v) => onChangeCalibration({ output: v })}
                onBrowse={handlePickOutput}
                acceptDrop={false}
                placeholder="保存先フォルダ"
              />
            </PropertyRow>
          </div>

          <div className="mt-4">
            <button
              type="button"
              onClick={() => onToggleAdvanced(!advancedOpen)}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-secondary hover:text-ink-primary py-1"
            >
              {advancedOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              詳細設定を表示（ボード仕様・フレーム抽出・精度）
            </button>

            {advancedOpen && (
              <div className="mt-2 pl-4 border-l-2 border-hairline grid grid-cols-2 gap-x-8 gap-y-3 py-2">
                <label className="text-[12px] text-ink-secondary">
                  横マス / 縦マス
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      value={calibration.squares_x}
                      onChange={(e) => onChangeCalibration({ squares_x: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                    <input
                      type="text"
                      value={calibration.squares_y}
                      onChange={(e) => onChangeCalibration({ squares_y: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                  </div>
                </label>

                <label className="text-[12px] text-ink-secondary">
                  マス長 / マーカー長 (mm)
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      value={calibration.square_length}
                      onChange={(e) => onChangeCalibration({ square_length: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                    <input
                      type="text"
                      value={calibration.marker_length}
                      onChange={(e) => onChangeCalibration({ marker_length: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                  </div>
                </label>

                <label className="text-[12px] text-ink-secondary">
                  ArUco 辞書
                  <select
                    value={calibration.dictionary}
                    onChange={(e) => onChangeCalibration({ dictionary: e.target.value })}
                    className="mt-1 block w-full rounded border border-hairline bg-paper px-2 py-1 font-mono text-[13px]"
                  >
                    {dictionaries.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="text-[12px] text-ink-secondary">
                  採用フレーム上限 (top_n) / 間引き (stride)
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      value={calibration.top_n}
                      onChange={(e) => onChangeCalibration({ top_n: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                    <input
                      type="text"
                      value={calibration.stride}
                      onChange={(e) => onChangeCalibration({ stride: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                  </div>
                </label>

                <label className="text-[12px] text-ink-secondary">
                  ブレ閾値 / 最小コーナー数
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      value={calibration.blur_threshold}
                      onChange={(e) => onChangeCalibration({ blur_threshold: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                    <input
                      type="text"
                      value={calibration.min_corners}
                      onChange={(e) => onChangeCalibration({ min_corners: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                  </div>
                </label>

                <label className="text-[12px] text-ink-secondary">
                  最大フレーム (0=全編) / 低カバレッジ閾値
                  <div className="flex gap-2 mt-1">
                    <input
                      type="text"
                      value={calibration.max_frames}
                      onChange={(e) => onChangeCalibration({ max_frames: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                    <input
                      type="text"
                      value={calibration.low_coverage}
                      onChange={(e) => onChangeCalibration({ low_coverage: e.target.value })}
                      className="w-20 rounded border border-hairline px-2 py-1 font-mono text-[13px]"
                    />
                  </div>
                </label>
              </div>
            )}
          </div>

          <div className="mt-6 rounded-lg border border-hairline bg-rail p-4">
            <div className="flex items-center justify-between text-[13px]">
              <span className="font-medium text-ink-primary">{progressDetail}</span>
              <span className="font-mono tabular-nums text-ink-secondary">
                {indeterminate && busy ? "計算中..." : `${Math.round(progressPct)}%`}
              </span>
            </div>
            <div className="mt-2.5 h-2 w-full rounded-full bg-[#E5E4DF] overflow-hidden">
              <div
                className={[
                  "h-full bg-optic transition-all duration-150",
                  indeterminate && busy ? "animate-pulse w-full opacity-70" : "",
                ].join(" ")}
                style={indeterminate && busy ? undefined : { width: `${progressPct}%` }}
              />
            </div>

            <div className="mt-3">
              <button
                type="button"
                onClick={() => setLogsOpen(!logsOpen)}
                className="inline-flex items-center gap-1 text-[12px] text-ink-secondary hover:text-ink-primary"
              >
                {logsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                実行ログ ({logs.length})
              </button>
              {logsOpen && (
                <pre className="mt-2 max-h-40 overflow-y-auto rounded border border-hairline bg-paper p-2.5 text-[11px] font-mono text-ink-secondary whitespace-pre-wrap">
                  {logs.length > 0 ? logs.join("\n") : "ログはまだありません"}
                </pre>
              )}
            </div>
          </div>

          <div className="mt-8 pt-6 border-t border-hairline">
            <h2 className="text-[15px] font-semibold text-ink-primary">既存データから読み込む</h2>
            <p className="text-[13px] text-ink-secondary mt-1">
              すでに算出済みの <code className="font-mono text-[12px]">calibration.npz</code> または{" "}
              <code className="font-mono text-[12px]">.npy</code> を直接読み込んで次へ進めます。
            </p>
            <div className="mt-3 flex items-center gap-2.5">
              <div className="flex-1 min-w-0">
                <PathDropField
                  value={calibrationImport}
                  onChange={onChangeImport}
                  onBrowse={handlePickImport}
                  dropExtensions={CAL_EXTS}
                  placeholder="calibration.npz / .npy を選択"
                />
              </div>
              <button
                type="button"
                disabled={busy || !calibrationImport.trim()}
                onClick={() => void handleImport()}
                className="shrink-0 px-3.5 py-1.5 rounded-md border border-hairline-strong bg-rail hover:bg-[#ECEBE6] text-[13px] font-medium text-ink-primary disabled:opacity-45"
              >
                読み込む
              </button>
            </div>
          </div>
        </div>
      </div>

      <footer className="h-[68px] shrink-0 border-t border-hairline px-10 flex items-center justify-between bg-paper">
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className="px-3.5 py-2 rounded-md text-[13px] text-ink-secondary hover:bg-rail disabled:opacity-45"
        >
          ボード作成へ戻る
        </button>

        <div className="flex items-center gap-2.5">
          {busy ? (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="px-4 py-2 rounded-md border border-[#F4B4B4] bg-[#FDEEEE] hover:bg-[#FADADA] text-[#B91C1C] text-[13px] font-medium"
            >
              解析を中断
            </button>
          ) : (
            <>
              {hasCalibration && (
                <button
                  type="button"
                  onClick={onNext}
                  className="px-4 py-2 rounded-md border border-hairline-strong bg-paper hover:bg-rail text-[13px] font-medium text-ink-primary"
                >
                  読み込み済みで次へ
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleStart()}
                className="px-5 py-2 rounded-md bg-optic hover:bg-optic-hover text-white text-[13px] font-medium"
              >
                解析を開始
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
};
