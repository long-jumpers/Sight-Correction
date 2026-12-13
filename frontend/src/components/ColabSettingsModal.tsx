import React, { useEffect, useRef, useState } from "react";
import { Download, Plug, Unplug, X } from "lucide-react";
import { ColabForm, ColabStatus, waitForApi } from "../api/bridge";

interface ColabSettingsModalProps {
  open: boolean;
  colab: ColabForm;
  runtimes: string[];
  onChangeColab: (patch: Partial<ColabForm>) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onClose: () => void;
}

export const ColabSettingsModal: React.FC<ColabSettingsModalProps> = ({
  open,
  colab,
  runtimes,
  onChangeColab,
  onNotify,
  onClose,
}) => {
  const [tab, setTab] = useState<"colab_ssh" | "colab_notebook">(
    colab.mode === "colab_notebook" ? "colab_notebook" : "colab_ssh"
  );
  const [sshStatus, setSshStatus] = useState<ColabStatus | null>(null);
  const [nbHealth, setNbHealth] = useState<ColabStatus["last_health"] | null>(null);
  const [busy, setBusy] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  useEffect(() => {
    if (!open) return;
    if (colab.mode === "colab_ssh" || colab.mode === "colab_notebook") {
      setTab(colab.mode);
    }
    waitForApi()
      .then((api) => api.colab_get_status())
      .then((res) => {
        if (res.ok) setSshStatus(res as ColabStatus);
      })
      .catch(() => {});
  }, [open, colab.mode]);

  if (!open) return null;

  const handleSelectTab = (next: "colab_ssh" | "colab_notebook") => {
    setTab(next);
    if (colab.mode !== "local") {
      onChangeColab({ mode: next });
    }
  };

  const handleStartSsh = async () => {
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.colab_start_ssh(colab.runtime, colab.high_mem);
      setSshStatus(res as ColabStatus);
      if (!res.ok) {
        onNotify(res.error || "Colab SSH 接続に失敗しました。", "danger");
        return;
      }
      if (openRef.current) {
        onChangeColab({ mode: "colab_ssh" });
      }
      onNotify(`Colab (${colab.runtime}) に接続しました`, "success");
    } finally {
      setBusy(false);
    }
  };

  const handleStopSsh = async () => {
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.colab_stop_ssh();
      setSshStatus(res as ColabStatus);
      onNotify("Colab SSH 接続を切断しました", "info");
    } finally {
      setBusy(false);
    }
  };

  const handleTestNotebook = async () => {
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.colab_test_connection(colab.notebook_url, colab.notebook_token);
      if (!res.ok || !res.health) {
        setNbHealth(null);
        onNotify(res.error || "接続テストに失敗しました。", "danger");
        return;
      }
      setNbHealth(res.health);
      if (openRef.current) {
        onChangeColab({ mode: "colab_notebook" });
      }
      onNotify(
        `接続成功: ${res.health.gpu || "CPU"} (${res.health.cpu_count || "-"} CPU, ${res.health.latency_ms} ms)`,
        "success"
      );
    } finally {
      setBusy(false);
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
      onNotify(`保存しました: ${res.path}`, "success");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/25 backdrop-blur-sm flex items-center justify-center p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        className="glass-modal rounded-3xl w-full max-w-xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-white/60 flex items-center justify-between">
          <div>
            <h2 className="text-[17px] font-bold text-slate-900">Colab 接続設定</h2>
            <p className="text-[12px] text-slate-600 mt-0.5">
              SSH直結（CLI）またはノートブック手動接続のどちらかを設定します
            </p>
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

        <div className="p-6 space-y-5">
          <div className="inline-flex items-center rounded-xl bg-slate-200/75 border border-slate-300/60 p-1 gap-1">
            <button
              type="button"
              onClick={() => handleSelectTab("colab_ssh")}
              className={[
                "btn-segment px-4 py-1.5 rounded-lg text-[13px] font-semibold whitespace-nowrap transition-colors duration-150",
                tab === "colab_ssh"
                  ? "bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm"
                  : "text-slate-700 hover:text-slate-900 hover:bg-white/60",
              ].join(" ")}
            >
              SSH直結 (CLI)
            </button>
            <button
              type="button"
              onClick={() => handleSelectTab("colab_notebook")}
              className={[
                "btn-segment px-4 py-1.5 rounded-lg text-[13px] font-semibold whitespace-nowrap transition-colors duration-150",
                tab === "colab_notebook"
                  ? "bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm"
                  : "text-slate-700 hover:text-slate-900 hover:bg-white/60",
              ].join(" ")}
            >
              ノートブック (.ipynb)
            </button>
          </div>

          {tab === "colab_ssh" ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 items-end">
                <label className="text-[12px] font-medium text-slate-700">
                  ランタイム
                  <select
                    value={colab.runtime}
                    disabled={busy}
                    onChange={(e) => onChangeColab({ runtime: e.target.value })}
                    className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900"
                  >
                    {runtimes.map((rt) => (
                      <option key={rt} value={rt}>
                        {rt}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-700 pb-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={colab.high_mem}
                    disabled={busy || colab.runtime === "L4"}
                    onChange={(e) => onChangeColab({ high_mem: e.target.checked })}
                    className="accent-blue-600 w-4 h-4"
                  />
                  High-RAM を使用
                </label>
              </div>

              <div className="rounded-2xl glass-subtle p-4 flex items-center justify-between gap-3">
                <div className="text-[12px] text-slate-700 space-y-1">
                  <div>
                    接続状態:{" "}
                    <strong className={sshStatus?.connected ? "text-emerald-700" : "text-slate-900"}>
                      {sshStatus?.connected ? "接続済み" : "未接続"}
                    </strong>
                  </div>
                  {sshStatus?.last_health && (
                    <div className="font-mono text-slate-600">
                      {sshStatus.last_health.gpu || "CPU"} / {sshStatus.last_health.cpu_count || "-"} CPU /{" "}
                      {sshStatus.last_health.latency_ms} ms
                    </div>
                  )}
                  {sshStatus?.prereqs && !sshStatus.prereqs.has_colab_cli && (
                    <div className="text-amber-700">
                      colab CLI が未検出です（ノートブックタブも利用可能です）
                    </div>
                  )}
                </div>

                {sshStatus?.connected ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStopSsh()}
                    className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/80 hover:bg-white border border-slate-200 text-[13px] font-semibold text-slate-800"
                  >
                    <Unplug className="w-4 h-4" />
                    切断
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartSsh()}
                    className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white text-[13px] font-semibold shadow-sm"
                  >
                    <Plug className="w-4 h-4" />
                    {busy ? "接続中..." : "SSH接続を開始"}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-2xl glass-subtle p-3.5">
                <span className="text-[12px] text-slate-700">
                  Colab 上でセルを実行し、表示された URL とトークンを入力してください
                </span>
                <button
                  type="button"
                  onClick={() => void handleExportNotebook()}
                  className="btn-compact shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/80 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
                >
                  <Download className="w-3.5 h-3.5 text-blue-600" />
                  .ipynb を保存
                </button>
              </div>

              <label className="block text-[12px] font-medium text-slate-700">
                公開 URL
                <input
                  type="text"
                  value={colab.notebook_url}
                  onChange={(e) => onChangeColab({ notebook_url: e.target.value })}
                  placeholder="https://xxxx.trycloudflare.com"
                  className="mt-1 block w-full rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </label>

              <label className="block text-[12px] font-medium text-slate-700">
                API トークン
                <div className="mt-1 flex gap-2">
                  <input
                    type="password"
                    value={colab.notebook_token}
                    onChange={(e) => onChangeColab({ notebook_token: e.target.value })}
                    placeholder="Colab セル 3 で生成されたトークン"
                    className="flex-1 min-w-0 rounded-xl glass-subtle px-3 py-2 text-[13px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                  <button
                    type="button"
                    disabled={busy || !colab.notebook_url.trim() || !colab.notebook_token.trim()}
                    onClick={() => void handleTestNotebook()}
                    className="shrink-0 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white text-[13px] font-semibold disabled:opacity-45"
                  >
                    {busy ? "確認中..." : "接続テスト"}
                  </button>
                </div>
              </label>

              {nbHealth && (
                <div className="text-[12px] font-mono text-emerald-700 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3.5 py-2">
                  接続 OK: {nbHealth.gpu || "CPU"} / {nbHealth.cpu_count || "-"} CPU / {nbHealth.latency_ms} ms
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-white/60 flex items-center justify-between">
          <span className="text-[12px] text-slate-600">
            現在の選択方式: <strong>{tab === "colab_ssh" ? "Colab SSH直結" : "Colab ノートブック"}</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              onChangeColab({ mode: tab });
              onClose();
            }}
            className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[13px] font-semibold"
          >
            この設定を適用して閉じる
          </button>
        </div>
      </div>
    </div>
  );
};
