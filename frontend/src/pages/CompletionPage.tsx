import React, { useState } from "react";
import { Check, Copy, Download, FolderOpen } from "lucide-react";
import { HomographyCompletion, waitForApi } from "../api/bridge";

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
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="max-w-[820px]">
          <div className="rounded-lg border border-[#A7DDB8] bg-[#EAF7EF] px-5 py-4 flex items-center justify-between gap-4">
            <div>
              <h1 className="text-[18px] font-semibold text-[#15803D]">
                {completion.loaded ? "ホモグラフィ行列を読み込みました" : "ホモグラフィ行列を保存しました"}
              </h1>
              <div className="text-[12px] font-mono text-ink-secondary mt-1 break-all">
                {completion.output_path}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleOpenFolder()}
              className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-[#A7DDB8] bg-paper hover:bg-[#F7FCF9] text-[13px] font-medium text-[#15803D]"
            >
              <FolderOpen className="w-4 h-4" />
              保存フォルダを開く
            </button>
          </div>

          {!completion.loaded && completion.warped_preview_url && (
            <section className="mt-7">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-[15px] font-semibold text-ink-primary">ホモグラフィ変換プレビュー</h2>
                  <p className="text-[13px] text-ink-secondary mt-0.5">
                    指定した四隅の実寸比率に基づいて画像全体を正面視点へ変換したプレビューです。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingImg}
                  onClick={() => void handleSaveWarped()}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-hairline-strong bg-rail hover:bg-[#ECEBE6] text-[13px] font-medium text-ink-primary disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  {savingImg ? "保存中..." : "変換後画像を保存"}
                </button>
              </div>
              <div className="mt-3 rounded-lg border border-hairline bg-rail p-4">
                <img
                  src={completion.warped_preview_url}
                  alt="ホモグラフィ変換後プレビュー"
                  className="max-h-[380px] w-auto mx-auto rounded border border-hairline bg-mat"
                />
              </div>
            </section>
          )}

          <section className="mt-7 pt-6 border-t border-hairline">
            <h2 className="text-[15px] font-semibold text-ink-primary">出力ファイルと設定情報</h2>
            <div className="mt-3 divide-y divide-hairline border border-hairline rounded-lg bg-paper">
              <div className="px-4 py-3">
                <div className="text-[12px] font-medium text-ink-secondary">
                  {completion.loaded ? "読込元ファイル (.npy / .npz)" : "ホモグラフィ行列 (.npy)"}
                </div>
                <div className="text-[13px] font-mono text-ink-primary mt-0.5 break-all">
                  {completion.output_path}
                </div>
                <div className="text-[12px] text-ink-muted mt-0.5">
                  {!completion.loaded || completion.has_embedded_metadata
                    ? "カメラ行列・歪み係数・四隅座標・平面サイズが NPY 内に同梱されています。"
                    : "3×3 行列のみが含まれています。"}
                </div>
              </div>

              {(!completion.loaded || completion.txt_exists) && (
                <div className="px-4 py-3">
                  <div className="text-[12px] font-medium text-ink-secondary">確認用テキスト (.txt)</div>
                  <div className="text-[13px] font-mono text-ink-primary mt-0.5 break-all">
                    {completion.txt_path}
                  </div>
                </div>
              )}

              {(!completion.loaded || completion.bundle_exists) && (
                <div className="px-4 py-3">
                  <div className="text-[12px] font-medium text-ink-secondary">
                    他アプリ連携用 統合ファイル (.npz)
                  </div>
                  <div className="text-[13px] font-mono text-ink-primary mt-0.5 break-all">
                    {completion.bundle_path}
                  </div>
                  <div className="text-[12px] text-ink-muted mt-0.5">
                    行列・逆行列・カメラパラメータ・四隅座標・メタ情報を 1 つの NPZ にまとめています。
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className="mt-7 pt-6 border-t border-hairline">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-ink-primary">変換行列 H（3 × 3）</h2>
              <button
                type="button"
                onClick={() => void handleCopyMatrix()}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border border-hairline bg-rail hover:bg-[#ECEBE6] text-[12px] font-medium text-ink-primary"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? "コピー済み" : "行列テキストをコピー"}
              </button>
            </div>
            <pre className="mt-2.5 rounded-lg border border-hairline bg-rail p-4 text-[13px] font-mono tabular-nums text-ink-primary overflow-x-auto">
              {completion.matrix_text}
            </pre>
          </section>
        </div>
      </div>

      <footer className="h-[68px] shrink-0 border-t border-hairline px-10 flex items-center justify-between bg-paper">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBackToSettings}
            className="px-3.5 py-2 rounded-md text-[13px] text-ink-secondary hover:bg-rail"
          >
            ホモグラフィ設定へ戻る
          </button>
          {onReselectPoints && !completion.loaded && (
            <button
              type="button"
              onClick={onReselectPoints}
              className="px-3.5 py-2 rounded-md border border-hairline bg-rail hover:bg-[#ECEBE6] text-[13px] text-ink-primary"
            >
              四隅の選択をやり直す
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleOpenFolder()}
          className="px-5 py-2 rounded-md bg-optic hover:bg-optic-hover text-white text-[13px] font-medium"
        >
          保存フォルダを開く
        </button>
      </footer>
    </div>
  );
};
