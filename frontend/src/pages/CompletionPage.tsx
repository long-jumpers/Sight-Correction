import React, { useState } from "react";
import { Check, Copy, Download, FolderOpen } from "lucide-react";
import { HomographyCompletion, waitForApi } from "../api/bridge";
import { ScrollablePathText } from "../components/ScrollablePath";

interface CompletionPageProps {
  completion: HomographyCompletion;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBackToSettings: () => void;
  onReselectPoints?: () => void;
}

export const CompletionPage: React.FC<CompletionPageProps> = ({
  completion,
  onNotify,
  onBackToSettings,
  onReselectPoints,
}) => {
  const [copied, setCopied] = useState(false);
  const [savingImg, setSavingImg] = useState(false);

  const handleOpenFolder = async () => {
    const api = await waitForApi();
    const res = await api.open_folder(completion.output_path);
    if (!res.ok && res.error) onNotify(res.error, "warning");
  };

  const handleSaveWarped = async () => {
    setSavingImg(true);
    try {
      const api = await waitForApi();
      const res = await api.save_warped_image("");
      if (!res.ok) {
        onNotify(res.error || "変換後画像の保存に失敗しました。", "warning");
        return;
      }
      if (!res.cancelled && res.path) {
        onNotify(`変換後画像を保存しました: ${res.path}`, "success");
      }
    } finally {
      setSavingImg(false);
    }
  };

  const handleCopyMatrix = async () => {
    try {
      await navigator.clipboard.writeText(completion.matrix_text);
      setCopied(true);
      onNotify("3×3 行列をクリップボードにコピーしました", "info");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify("クリップボードへのコピーに失敗しました", "warning");
    }
  };

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 overflow-y-auto space-y-4">
      {/* Top Warped Preview */}
      {!completion.loaded && completion.warped_preview_url && (
        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div>
              <h2 className="text-[15px] font-bold text-slate-900">ホモグラフィ変換プレビュー</h2>
              <p className="text-[12px] text-slate-600">
                選択した四隅の実寸比率に基づいて画像全体を正面視点へ変換したプレビューです。
              </p>
            </div>
            <button
              type="button"
              disabled={savingImg}
              onClick={() => void handleSaveWarped()}
              className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/80 hover:bg-white text-[13px] font-semibold text-slate-900 border border-white shadow-sm disabled:opacity-50"
            >
              <Download className="w-4 h-4 text-blue-600" />
              {savingImg ? "保存中..." : "変換後画像を保存"}
            </button>
          </div>
          <div className="rounded-xl bg-[#16181D] p-3 flex justify-center">
            <img
              src={completion.warped_preview_url}
              alt="ホモグラフィ変換プレビュー"
              className="max-h-[340px] w-auto rounded"
            />
          </div>
        </div>
      )}

      {/* Bottom 2 Columns: Matrix + Output Files */}
      <div className="grid grid-cols-2 gap-4">
        <div className="glass-panel rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-bold text-slate-900">変換行列 H（3 × 3）</h2>
              <button
                type="button"
                onClick={() => void handleCopyMatrix()}
                className="btn-compact inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? "コピー済み" : "コピー"}
              </button>
            </div>
            <pre className="mt-3 rounded-xl glass-subtle p-4 text-[13px] font-mono tabular-nums text-slate-900 overflow-x-auto">
              {completion.matrix_text}
            </pre>
          </div>

          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={onBackToSettings}
              className="px-4 py-2 rounded-xl bg-white/65 hover:bg-white text-[13px] font-semibold text-slate-700"
            >
              ホモグラフィ設定へ戻る
            </button>
            {onReselectPoints && !completion.loaded && (
              <button
                type="button"
                onClick={onReselectPoints}
                className="px-4 py-2 rounded-xl bg-white/75 hover:bg-white text-[13px] font-semibold text-slate-800"
              >
                四隅をやり直す
              </button>
            )}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-bold text-slate-900">出力ファイル</h2>
              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-800">
                {completion.loaded ? "読込済み" : "保存完了"}
              </span>
            </div>

            <div className="rounded-xl glass-subtle p-3 min-w-0">
              <div className="text-[11px] font-semibold text-slate-500">
                {completion.loaded ? "読込元 (.npy / .npz)" : "ホモグラフィ行列 (.npy)"}
              </div>
              <ScrollablePathText
                text={completion.output_path}
                className="text-[12px] font-mono text-slate-900 mt-0.5"
              />
            </div>

            {(!completion.loaded || completion.txt_exists) && (
              <div className="rounded-xl glass-subtle p-3 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500">確認用テキスト (.txt)</div>
                <ScrollablePathText
                  text={completion.txt_path}
                  className="text-[12px] font-mono text-slate-900 mt-0.5"
                />
              </div>
            )}

            {(!completion.loaded || completion.bundle_exists) && (
              <div className="rounded-xl glass-subtle p-3 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500">
                  他アプリ連携用 統合ファイル (.npz)
                </div>
                <ScrollablePathText
                  text={completion.bundle_path}
                  className="text-[12px] font-mono text-slate-900 mt-0.5"
                />
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            className="btn-wide w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-[13px] font-semibold shadow-sm"
          >
            <FolderOpen className="w-4 h-4" />
            保存フォルダを開く
          </button>
        </div>
      </div>
    </div>
  );
};
