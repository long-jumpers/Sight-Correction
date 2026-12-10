import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  CalibrationResult,
  HomographyCompletion,
  HomographyForm,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { PathDropField } from "../components/PathDropField";
import { PropertyRow } from "../components/PropertyRow";

interface HomographyPageProps {
  calibration: CalibrationResult | null;
  homography: HomographyForm;
  homographyImport: string;
  resolutionChoice: string;
  onChangeHomography: (patch: Partial<HomographyForm>) => void;
  onChangeImport: (path: string) => void;
  onChangeResolutionChoice: (mode: string) => void;
  onPreparedImage: (info: { width: number; height: number; imageUrl: string }) => void;
  onLoadedCompletion: (completion: HomographyCompletion) => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onBack: () => void;
}

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff"];
const HOM_EXTS = [".npy", ".npz"];

export const HomographyPage: React.FC<HomographyPageProps> = ({
  calibration,
  homography,
  homographyImport,
  resolutionChoice,
  onChangeHomography,
  onChangeImport,
  onChangeResolutionChoice,
  onPreparedImage,
  onLoadedCompletion,
  onNotify,
  onBack,
}) => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mismatch, setMismatch] = useState<{
    imageSize: [number, number];
    calibrationSize: [number, number];
  } | null>(null);

  useEffect(() => {
    return subscribeFileDrops((paths) => {
      for (const p of paths) {
        const low = p.toLowerCase();
        if (IMAGE_EXTS.some((ext) => low.endsWith(ext))) {
          onChangeHomography({ image: p });
          return;
        }
        if (HOM_EXTS.some((ext) => low.endsWith(ext))) {
          onChangeImport(p);
          return;
        }
      }
    });
  }, [onChangeHomography, onChangeImport]);

  const handlePickImage = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("image", homography.image);
    if (res.ok && !res.cancelled && res.path) onChangeHomography({ image: res.path });
  };

  const handlePickOutput = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("save_homography", homography.output, "homography_matrix.npy");
    if (res.ok && !res.cancelled && res.path) onChangeHomography({ output: res.path });
  };

  const handlePickImport = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("homography_file", homographyImport);
    if (res.ok && !res.cancelled && res.path) onChangeImport(res.path);
  };

  const handleProceed = async (explicitMode?: string) => {
    if (!calibration) {
      onNotify("先にキャリブレーションを実行するか、既存データを読み込んでください。", "warning");
      return;
    }
    const w = Number(homography.width);
    const h = Number(homography.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      onNotify("平面の幅と高さ（m）に正の数値を入力してください。", "warning");
      return;
    }
    if (!homography.output.trim()) {
      onNotify("出力先（.npy）を指定してください。", "warning");
      return;
    }
    setBusy(true);
    try {
      const api = await waitForApi();
      const res = await api.prepare_homography_image(homography.image, explicitMode ?? null);
      if (!res.ok) {
        onNotify(res.error || "基準画像の準備に失敗しました。", "danger");
        return;
      }
      if (res.needs_resolution_choice && res.image_size && res.calibration_size) {
        setMismatch({ imageSize: res.image_size, calibrationSize: res.calibration_size });
        return;
      }
      setMismatch(null);
      if (res.image_url && res.width && res.height) {
        onPreparedImage({ width: res.width, height: res.height, imageUrl: res.image_url });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleImportHomography = async () => {
    const api = await waitForApi();
    const res = await api.import_homography(homographyImport);
    if (!res.ok || !res.matrix) {
      onNotify(res.error || "読み込みに失敗しました。", "danger");
      return;
    }
    onLoadedCompletion({
      loaded: true,
      has_embedded_metadata: Boolean(res.has_embedded_metadata),
      matrix: res.matrix,
      matrix_text: res.matrix_text || "",
      output_path: res.output_path || homographyImport,
      txt_path: res.txt_path || "",
      txt_exists: Boolean(res.txt_exists),
      bundle_path: res.bundle_path || "",
      bundle_exists: Boolean(res.bundle_exists),
      warped_preview_url: "",
    });
  };

  const badgeStyles = {
    success: "bg-[#EAF7EF] text-[#15803D] border-[#A7DDB8]",
    info: "bg-optic-soft text-optic-text border-[#BFD3FB]",
    warning: "bg-[#FFF6E5] text-[#A15C07] border-[#F5CF8A]",
    danger: "bg-[#FDEEEE] text-[#B91C1C] border-[#F4B4B4]",
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="flex-1 overflow-y-auto px-10 py-8">
        <div className="max-w-[820px]">
          <h1 className="text-[22px] font-semibold tracking-tight text-ink-primary">
            ホモグラフィ変換の設定を行う
          </h1>
          <p className="text-[14px] text-ink-secondary leading-relaxed mt-1.5 max-w-[68ch]">
            歪み補正する基準画像と、平面上に対応する実寸サイズ（メートル）を指定します。
          </p>

          {calibration && (
            <div className="mt-6 rounded-lg border border-hairline bg-rail p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="text-[13px] font-semibold text-ink-primary">適用中のキャリブレーション</div>
                {calibration.rmse !== null && (
                  <span
                    className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full border ${
                      badgeStyles[calibration.rmse_quality_tone] || badgeStyles.info
                    }`}
                  >
                    {calibration.rmse_quality_label}（RMSE {calibration.rmse.toFixed(4)} px）
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-3 gap-4 text-[13px]">
                <div>
                  <div className="text-[11px] text-ink-muted">キャリブレーション解像度</div>
                  <div className="font-mono tabular-nums font-medium mt-0.5">
                    {calibration.width} × {calibration.height} px
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-ink-muted">焦点距離</div>
                  <div className="font-mono tabular-nums font-medium mt-0.5">
                    fx={calibration.fx.toFixed(1)}, fy={calibration.fy.toFixed(1)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-ink-muted">主点</div>
                  <div className="font-mono tabular-nums font-medium mt-0.5">
                    cx={calibration.cx.toFixed(1)}, cy={calibration.cy.toFixed(1)}
                  </div>
                </div>
              </div>

              <div className="mt-3">
                <button
                  type="button"
                  onClick={() => setDetailsOpen(!detailsOpen)}
                  className="inline-flex items-center gap-1 text-[12px] text-ink-secondary hover:text-ink-primary"
                >
                  {detailsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  カメラ行列 K・歪み係数・読込元を表示
                </button>
                {detailsOpen && (
                  <div className="mt-2 rounded border border-hairline bg-paper p-3 text-[12px] font-mono space-y-1.5 text-ink-secondary">
                    <div>読込元: {calibration.source_path}</div>
                    <div>
                      歪み係数: [{calibration.distortion.map((v) => v.toFixed(6)).join(", ")}]
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {mismatch && (
            <div className="mt-6 rounded-lg border border-[#F5CF8A] bg-[#FFFDF7] p-4">
              <div className="text-[14px] font-semibold text-[#A15C07]">
                基準画像とキャリブレーションの解像度が異なります
              </div>
              <p className="text-[13px] text-ink-secondary mt-1">
                基準画像 <span className="font-mono">{mismatch.imageSize[0]}×{mismatch.imageSize[1]}</span>{" "}
                とキャリブレーション{" "}
                <span className="font-mono">{mismatch.calibrationSize[0]}×{mismatch.calibrationSize[1]}</span>{" "}
                のどちらに合わせるか選択してください。
              </p>
              <div className="mt-3 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onChangeResolutionChoice("calibration");
                    void handleProceed("calibration");
                  }}
                  className={`px-3.5 py-1.5 rounded-md text-[13px] font-medium border ${
                    resolutionChoice === "calibration"
                      ? "border-optic bg-optic-soft text-optic-text"
                      : "border-hairline-strong bg-paper text-ink-primary"
                  }`}
                >
                  キャリブレーション解像度に合わせる
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChangeResolutionChoice("reference");
                    void handleProceed("reference");
                  }}
                  className={`px-3.5 py-1.5 rounded-md text-[13px] font-medium border ${
                    resolutionChoice === "reference"
                      ? "border-optic bg-optic-soft text-optic-text"
                      : "border-hairline-strong bg-paper text-ink-primary"
                  }`}
                >
                  基準画像の解像度に合わせる
                </button>
              </div>
            </div>
          )}

          <div className="mt-7 border-t border-hairline">
            <PropertyRow label="基準画像" hint="四隅を選択する静止画">
              <PathDropField
                value={homography.image}
                onChange={(v) => {
                  setMismatch(null);
                  onChangeHomography({ image: v });
                }}
                onBrowse={handlePickImage}
                dropExtensions={IMAGE_EXTS}
                placeholder="PNG / JPG 画像をドラッグ＆ドロップ、または参照"
              />
            </PropertyRow>

            <PropertyRow label="平面の幅 (m)" hint="左下 → 右下の実測長">
              <input
                type="text"
                value={homography.width}
                onChange={(e) => onChangeHomography({ width: e.target.value })}
                placeholder="例: 2.0"
                className="w-40 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="平面の高さ (m)" hint="左下 → 左上の実測長">
              <input
                type="text"
                value={homography.height}
                onChange={(e) => onChangeHomography({ height: e.target.value })}
                placeholder="例: 1.5"
                className="w-40 rounded-md border border-hairline px-2.5 py-1.5 text-[13px] font-mono tabular-nums focus:outline-none focus:border-optic"
              />
            </PropertyRow>

            <PropertyRow label="出力先 (.npy)" hint=".txt と統合 .npz も同階層に出力">
              <PathDropField
                value={homography.output}
                onChange={(v) => onChangeHomography({ output: v })}
                onBrowse={handlePickOutput}
                acceptDrop={false}
                placeholder="homography_matrix.npy の保存先"
              />
            </PropertyRow>
          </div>

          <div className="mt-8 pt-6 border-t border-hairline">
            <h2 className="text-[15px] font-semibold text-ink-primary">既存のホモグラフィ行列を確認する</h2>
            <p className="text-[13px] text-ink-secondary mt-1">
              保存済みの <code className="font-mono text-[12px]">.npy</code> または{" "}
              <code className="font-mono text-[12px]">.npz</code> を読み込んで完了画面で確認できます。
            </p>
            <div className="mt-3 flex items-center gap-2.5">
              <div className="flex-1 min-w-0">
                <PathDropField
                  value={homographyImport}
                  onChange={onChangeImport}
                  onBrowse={handlePickImport}
                  dropExtensions={HOM_EXTS}
                  placeholder="homography_matrix.npy / homography_bundle.npz"
                />
              </div>
              <button
                type="button"
                disabled={!homographyImport.trim()}
                onClick={() => void handleImportHomography()}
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
          onClick={onBack}
          className="px-3.5 py-2 rounded-md text-[13px] text-ink-secondary hover:bg-rail"
        >
          キャリブレーションへ戻る
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleProceed()}
          className="px-5 py-2 rounded-md bg-optic hover:bg-optic-hover text-white text-[13px] font-medium disabled:opacity-50"
        >
          {busy ? "画像を準備中..." : "四隅の選択へ進む"}
        </button>
      </footer>
    </div>
  );
};
