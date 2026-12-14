import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  BarChart3,
  Camera,
  Check,
  Copy,
  Download,
  FileArchive,
  FolderOpen,
  Image as ImageIcon,
  Ruler,
  Trash2,
  X,
} from "lucide-react";
import {
  DiagnosticStatus,
  VerifyHomographyData,
  subscribeFileDrops,
  waitForApi,
} from "../api/bridge";
import { MeasureCanvas, MeasureSegment, MeasureSelection } from "../components/MeasureCanvas";
import { ScrollablePathInput, ScrollablePathText } from "../components/ScrollablePath";
import { useModalPresence } from "../hooks/useModalPresence";
import { clearDecodedImageSlot } from "../utils/decodedImageCache";

export interface VerifyPageState {
  bundlePath: string;
  imagePath: string;
  data: VerifyHomographyData | null;
  warpedUrl: string;
  warpedScale: {
    mm_per_px: number;
    width_px: number;
    height_px: number;
    clamped: boolean;
  } | null;
  segments: MeasureSegment[];
}

interface VerificationPageProps {
  state: VerifyPageState;
  onChangeState: React.Dispatch<React.SetStateAction<VerifyPageState>>;
  onBack: () => void;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
}

const BUNDLE_EXTS = [".npz", ".npy"];
const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff"];

const DIAG_BADGE_STYLES: Record<DiagnosticStatus, string> = {
  good: "bg-emerald-500/15 text-emerald-800 border-emerald-500/30",
  warn: "bg-amber-500/15 text-amber-800 border-amber-500/35",
  danger: "bg-rose-500/15 text-rose-800 border-rose-500/35",
  neutral: "bg-slate-500/10 text-slate-600 border-slate-400/30",
};

const DIAG_CARD_STYLES: Record<DiagnosticStatus, string> = {
  good: "glass-subtle",
  warn: "bg-amber-50/70 border border-amber-400/45",
  danger: "bg-rose-50/75 border border-rose-400/50",
  neutral: "glass-subtle",
};

const COEFF_CHIP_STYLES: Record<DiagnosticStatus, string> = {
  good: "bg-emerald-500/10 border border-emerald-500/30 text-emerald-900",
  warn: "bg-amber-500/15 border border-amber-500/40 text-amber-900",
  danger: "bg-rose-500/15 border border-rose-500/40 text-rose-900",
  neutral: "glass-subtle text-slate-900",
};

const fmtSigned = (value: number, digits: number) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;

function calcSegmentMetrics(seg: MeasureSegment, mmPerPx: number) {
  const dxPx = Math.abs(seg.p2[0] - seg.p1[0]);
  const dyPx = Math.abs(seg.p2[1] - seg.p1[1]);
  const distPx = Math.hypot(dxPx, dyPx);
  return {
    distM: (distPx * mmPerPx) / 1000.0,
    dxM: (dxPx * mmPerPx) / 1000.0,
    dyM: (dyPx * mmPerPx) / 1000.0,
  };
}

export const VerificationPage: React.FC<VerificationPageProps> = React.memo(({
  state,
  onChangeState,
  onBack,
  onNotify,
}) => {
  const [loadingBundle, setLoadingBundle] = useState(false);
  const [applyingImg, setApplyingImg] = useState(false);
  const [savingImg, setSavingImg] = useState(false);
  const [dragOverCanvas, setDragOverCanvas] = useState(false);
  const [diagModal, setDiagModal] = useState<"none" | "homography" | "calibration">("none");
  const lastDiagModalRef = useRef<"homography" | "calibration">("homography");
  if (diagModal !== "none") {
    lastDiagModalRef.current = diagModal;
  }
  const activeDiagModal = diagModal !== "none" ? diagModal : lastDiagModalRef.current;
  const { rendered: diagRendered, visible: diagVisible } = useModalPresence(
    diagModal !== "none",
    190
  );
  const [copiedMatrix, setCopiedMatrix] = useState(false);

  const [draftStart, setDraftStart] = useState<[number, number] | null>(null);
  const [selected, setSelected] = useState<MeasureSelection | null>(null);
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [zoomLabel, setZoomLabel] = useState("100%");

  const nextSegmentIdRef = useRef(1);
  const zoomCommandRef = useRef<((factor: number | "fit") => void) | null>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const stateRef = useRef(state);
  stateRef.current = state;

  const handleZoomLabelChange = useCallback((label: string) => {
    setZoomLabel(label);
  }, []);

  useEffect(() => {
    if (!selected) return;
    const el = itemRefs.current.get(selected.segmentId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selected?.segmentId]);

  const applyImage = useCallback(
    async (rawPath: string) => {
      const trimmed = rawPath.trim();
      if (!trimmed) return;
      if (!stateRef.current.data) {
        onChangeState((prev) => ({ ...prev, imagePath: trimmed }));
        onNotify("先に統合ファイル（.npz / .npy）を読み込んでください", "info");
        return;
      }
      setApplyingImg(true);
      try {
        const api = await waitForApi();
        const res = await api.verify_apply_image(trimmed);
        if (!res.ok || !res.warped_preview_url || !res.warped_scale) {
          onNotify(res.error || "変換画像の生成に失敗しました。", "warning");
          return;
        }
        setDraftStart(null);
        setSelected(null);
        clearDecodedImageSlot("/img/verify_warped");
        onChangeState((prev) => ({
          ...prev,
          imagePath: trimmed,
          warpedUrl: res.warped_preview_url || "",
          warpedScale: res.warped_scale || null,
          segments: [],
        }));
        onNotify("確認用画像を変換しました", "success");
      } finally {
        setApplyingImg(false);
      }
    },
    [onChangeState, onNotify]
  );

  const loadBundle = useCallback(
    async (rawPath: string) => {
      const trimmed = rawPath.trim();
      if (!trimmed) return;
      setLoadingBundle(true);
      try {
        const api = await waitForApi();
        const res = await api.verify_load_homography(trimmed);
        if (!res.ok || !res.matrix) {
          onNotify(res.error || "統合ファイルの読み込みに失敗しました。", "warning");
          return;
        }
        const loadedData: VerifyHomographyData = {
          output_path: res.output_path || trimmed,
          has_embedded_metadata: Boolean(res.has_embedded_metadata),
          matrix: res.matrix,
          matrix_text: res.matrix_text || "",
          diagnostics: res.diagnostics,
          calibration_diagnostics: res.calibration_diagnostics ?? null,
        };
        setDraftStart(null);
        setSelected(null);
        clearDecodedImageSlot("/img/verify_warped");
        onChangeState((prev) => ({
          ...prev,
          bundlePath: trimmed,
          data: loadedData,
          warpedUrl: "",
          warpedScale: null,
          segments: [],
        }));
        onNotify("統合ファイルを読み込みました", "success");

        const existingImg = stateRef.current.imagePath.trim();
        if (existingImg) {
          setApplyingImg(true);
          try {
            const imgRes = await api.verify_apply_image(existingImg);
            if (imgRes.ok && imgRes.warped_preview_url && imgRes.warped_scale) {
              onChangeState((prev) => ({
                ...prev,
                warpedUrl: imgRes.warped_preview_url || "",
                warpedScale: imgRes.warped_scale || null,
                segments: [],
              }));
            }
          } finally {
            setApplyingImg(false);
          }
        }
      } finally {
        setLoadingBundle(false);
      }
    },
    [onChangeState, onNotify]
  );

  useEffect(() => {
    if (diagModal !== "none") return;
    return subscribeFileDrops((paths) => {
      for (const p of paths) {
        const low = p.toLowerCase();
        if (BUNDLE_EXTS.some((ext) => low.endsWith(ext))) {
          void loadBundle(p);
          return;
        }
        if (IMAGE_EXTS.some((ext) => low.endsWith(ext))) {
          void applyImage(p);
          return;
        }
      }
    });
  }, [diagModal, loadBundle, applyImage]);

  const handlePickBundle = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("homography", state.bundlePath);
    if (res.ok && !res.cancelled && res.path) {
      await loadBundle(res.path);
    }
  };

  const handlePickImage = async () => {
    const api = await waitForApi();
    const res = await api.pick_file("image", state.imagePath);
    if (res.ok && !res.cancelled && res.path) {
      await applyImage(res.path);
    }
  };

  const handleSaveWarped = async () => {
    if (!state.warpedUrl || savingImg) return;
    setSavingImg(true);
    try {
      const api = await waitForApi();
      const res = await api.verify_save_warped_image("");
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

  const handleCompleteSegment = useCallback(
    (p1: [number, number], p2: [number, number]) => {
      const maxId = stateRef.current.segments.reduce((acc, s) => Math.max(acc, s.id), 0);
      const id = Math.max(nextSegmentIdRef.current, maxId + 1);
      nextSegmentIdRef.current = id + 1;
      onChangeState((prev) => {
        const used = new Set(prev.segments.map((s) => s.number));
        let num = 1;
        while (used.has(num)) num++;
        const seg: MeasureSegment = { id, number: num, p1, p2 };
        return {
          ...prev,
          segments: [...prev.segments, seg].sort((a, b) => a.number - b.number),
        };
      });
      setDraftStart(null);
      setSelected({ segmentId: id, pointIndex: 1 });
    },
    [onChangeState]
  );

  const handleUpdateVertex = useCallback(
    (segmentId: number, pointIndex: 0 | 1, pt: [number, number]) => {
      onChangeState((prev) => ({
        ...prev,
        segments: prev.segments.map((seg) => {
          if (seg.id !== segmentId) return seg;
          return pointIndex === 0 ? { ...seg, p1: pt } : { ...seg, p2: pt };
        }),
      }));
    },
    [onChangeState]
  );

  const handleDeleteSegment = useCallback(
    (segmentId: number) => {
      onChangeState((prev) => {
        const nextSegs = prev.segments.filter((seg) => seg.id !== segmentId);
        if (selected?.segmentId === segmentId) {
          setSelected(nextSegs.length > 0 ? { segmentId: nextSegs[0].id, pointIndex: null } : null);
        }
        return { ...prev, segments: nextSegs };
      });
    },
    [onChangeState, selected]
  );

  const handleClearAll = useCallback(() => {
    onChangeState((prev) => ({ ...prev, segments: [] }));
    setDraftStart(null);
    setSelected(null);
  }, [onChangeState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (diagModal !== "none") {
          setDiagModal("none");
        } else if (draftStart !== null) {
          setDraftStart(null);
        }
        return;
      }
      if (diagModal !== "none") return;
      if (e.key === "Delete" || e.key === "Backspace") {
        const active = document.activeElement;
        if (
          active &&
          (active.tagName === "INPUT" ||
            active.tagName === "TEXTAREA" ||
            active.tagName === "SELECT" ||
            (active as HTMLElement).isContentEditable)
        ) {
          return;
        }
        if (draftStart !== null) {
          e.preventDefault();
          setDraftStart(null);
        } else if (selected !== null) {
          e.preventDefault();
          handleDeleteSegment(selected.segmentId);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [diagModal, draftStart, selected, handleDeleteSegment]);

  const handleCopyRecords = async () => {
    if (state.segments.length === 0 || !state.warpedScale) return;
    const mmPerPx = state.warpedScale.mm_per_px;
    const lines = state.segments
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((seg) => {
        const m = calcSegmentMetrics(seg, mmPerPx);
        return `#${seg.number}\t${m.distM.toFixed(4)} m (${(m.distM * 100).toFixed(
          1
        )} cm)\tΔX=${m.dxM.toFixed(4)} m\tΔY=${m.dyM.toFixed(4)} m`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(lines);
      onNotify("測定一覧をクリップボードにコピーしました", "info");
    } catch {
      onNotify("コピーに失敗しました", "warning");
    }
  };

  const handleCopyMatrix = async () => {
    if (!state.data?.matrix_text) return;
    try {
      await navigator.clipboard.writeText(state.data.matrix_text);
      setCopiedMatrix(true);
      onNotify("3×3 行列をクリップボードにコピーしました", "info");
      window.setTimeout(() => setCopiedMatrix(false), 1800);
    } catch {
      onNotify("コピーに失敗しました", "warning");
    }
  };

  const selectedSegment = selected
    ? state.segments.find((s) => s.id === selected.segmentId) ?? null
    : null;
  const selectedMetric =
    selectedSegment && state.warpedScale
      ? calcSegmentMetrics(selectedSegment, state.warpedScale.mm_per_px)
      : null;

  const canMeasure = Boolean(state.warpedUrl && state.warpedScale && state.warpedScale.mm_per_px > 0);
  const diag = state.data?.diagnostics;

  return (
    <div className="flex-1 min-h-0 px-5 pb-4 pt-3 flex flex-col gap-3">
      {/* Top Bar */}
      <div
        style={{ "--reveal-index": 0 } as React.CSSProperties}
        className="animate-box-reveal glass-panel rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 shrink-0"
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="btn-compact inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/85 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-blue-600" />
            戻る
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-xl bg-blue-500/15 text-blue-600 flex items-center justify-center shrink-0">
              <Ruler className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[14px] font-bold text-slate-900 truncate">実寸計測・確認</div>
              {state.warpedScale && (
                <div className="text-[11px] font-mono text-slate-500 tabular-nums truncate">
                  {state.warpedScale.mm_per_px.toFixed(3)} mm/px（{state.warpedScale.width_px} ×{" "}
                  {state.warpedScale.height_px} px）
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[12px] font-mono tabular-nums text-slate-700 mr-1">
            {zoomLabel}
          </span>
          {(["fit", 1, 5, 15, 30] as const).map((z) => (
            <button
              key={String(z)}
              type="button"
              disabled={!canMeasure}
              onClick={() => zoomCommandRef.current?.(z)}
              className="btn-compact px-2.5 py-1 rounded-lg text-[12px] font-mono font-semibold bg-white/65 hover:bg-white text-slate-800 border border-white disabled:opacity-45"
            >
              {z === "fit" ? "フィット" : `${z}x`}
            </button>
          ))}
          <label className="ml-1.5 mr-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={loupeEnabled}
              onChange={(e) => setLoupeEnabled(e.target.checked)}
              className="accent-blue-600"
            />
            ルーペ
          </label>

          <button
            type="button"
            disabled={!state.data?.calibration_diagnostics}
            onClick={() => setDiagModal("calibration")}
            className="btn-compact inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/85 disabled:opacity-45"
          >
            <Camera className="w-3.5 h-3.5 text-blue-600" />
            キャリブ診断
          </button>

          <button
            type="button"
            disabled={!state.data}
            onClick={() => setDiagModal("homography")}
            className="btn-compact inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/85 disabled:opacity-45"
          >
            <BarChart3 className="w-3.5 h-3.5 text-blue-600" />
            ホモグラフィ診断
          </button>

          <button
            type="button"
            disabled={!state.warpedUrl || savingImg}
            onClick={() => void handleSaveWarped()}
            className="btn-compact inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/85 disabled:opacity-45"
          >
            <Download className="w-3.5 h-3.5 text-blue-600" />
            {savingImg ? "保存中..." : "画像を保存"}
          </button>
        </div>
      </div>

      {/* Main Body */}
      <div className="flex-1 min-h-0 flex gap-4">
        {/* Left Canvas Area */}
        <div
          style={{ "--reveal-index": 1 } as React.CSSProperties}
          className={[
            "animate-box-reveal flex-1 min-w-0 relative rounded-2xl transition-all duration-150",
            dragOverCanvas ? "ring-2 ring-blue-500/70" : "",
          ].join(" ")}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverCanvas(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragOverCanvas(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverCanvas(false);
            const f = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
            if (!f?.path) return;
            const low = f.path.toLowerCase();
            if (BUNDLE_EXTS.some((ext) => low.endsWith(ext))) {
              void loadBundle(f.path);
            } else if (IMAGE_EXTS.some((ext) => low.endsWith(ext))) {
              void applyImage(f.path);
            }
          }}
        >
          {canMeasure && state.warpedScale ? (
            <MeasureCanvas
              imageUrl={state.warpedUrl}
              imageWidth={state.warpedScale.width_px}
              imageHeight={state.warpedScale.height_px}
              mmPerPx={state.warpedScale.mm_per_px}
              segments={state.segments}
              draftStart={draftStart}
              selected={selected}
              loupeEnabled={loupeEnabled}
              onSetDraftStart={setDraftStart}
              onCompleteSegment={handleCompleteSegment}
              onUpdateVertex={handleUpdateVertex}
              onSelect={setSelected}
              zoomCommandRef={zoomCommandRef}
              onZoomLabelChange={handleZoomLabelChange}
            />
          ) : (
            <div className="w-full h-full glass-panel rounded-2xl flex items-center justify-center p-6">
              <div className="max-w-md w-full space-y-4 text-center">
                <div className="text-[15px] font-bold text-slate-900">
                  統合ファイルと確認用画像を読み込んで計測を開始
                </div>
                <div className="text-[12px] text-slate-600">
                  ファイルをここにドラッグ＆ドロップするか、下のボタンから選択してください
                </div>
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <button
                    type="button"
                    disabled={loadingBundle}
                    onClick={() => void handlePickBundle()}
                    className="btn-dropzone rounded-2xl border-2 border-dashed border-slate-400/40 bg-white/45 hover:bg-white/75 p-4 flex flex-col items-center gap-2"
                  >
                    <div className="w-10 h-10 rounded-xl bg-blue-500/15 text-blue-600 flex items-center justify-center">
                      <FileArchive className="w-5 h-5" />
                    </div>
                    <div className="text-[13px] font-semibold text-slate-900">
                      1. 統合ファイル (.npz)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {state.data ? "読込済み（差替可）" : loadingBundle ? "読込中..." : "クリックして選択"}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={applyingImg}
                    onClick={() => void handlePickImage()}
                    className="btn-dropzone rounded-2xl border-2 border-dashed border-slate-400/40 bg-white/45 hover:bg-white/75 p-4 flex flex-col items-center gap-2"
                  >
                    <div className="w-10 h-10 rounded-xl bg-blue-500/15 text-blue-600 flex items-center justify-center">
                      <ImageIcon className="w-5 h-5" />
                    </div>
                    <div className="text-[13px] font-semibold text-slate-900">
                      2. 確認用画像
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {applyingImg ? "変換中..." : "PNG / JPG / BMP / TIFF"}
                    </div>
                  </button>
                </div>
              </div>
            </div>
          )}

          {applyingImg && canMeasure && (
            <div className="pointer-events-none absolute inset-0 rounded-2xl bg-slate-900/35 flex items-center justify-center">
              <div className="glass-modal rounded-2xl px-5 py-3 text-[13px] font-semibold text-slate-900">
                確認用画像を変換中...
              </div>
            </div>
          )}
        </div>

        {/* Right Slim Dock (2 separate boxes: Data Load + Segment Measurement) */}
        <div className="w-[300px] shrink-0 flex flex-col gap-3 min-h-0">
          {/* Box 1: Data Load */}
          <div
            style={{ "--reveal-index": 2 } as React.CSSProperties}
            className="animate-box-reveal glass-panel rounded-2xl p-3.5 space-y-2 shrink-0"
          >
            <div className="text-[12px] font-bold text-slate-800">データ読込</div>

            <div className="flex items-center gap-1.5">
              <span className="w-[62px] text-[11px] font-semibold text-slate-600 shrink-0">
                統合データ
              </span>
              <ScrollablePathInput
                value={state.bundlePath}
                onChange={(e) =>
                  onChangeState((prev) => ({ ...prev, bundlePath: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && state.bundlePath.trim()) {
                    e.preventDefault();
                    void loadBundle(state.bundlePath);
                  }
                }}
                placeholder=".npz / .npy"
                className="flex-1 min-w-0 rounded-lg glass-subtle px-2.5 py-1 text-[11px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
              <button
                type="button"
                disabled={loadingBundle}
                onClick={() => void handlePickBundle()}
                className="btn-compact shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white text-[11px] font-semibold text-slate-800 border border-white"
              >
                <FolderOpen className="w-3 h-3 text-blue-600" />
                参照
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="w-[62px] text-[11px] font-semibold text-slate-600 shrink-0">
                確認用画像
              </span>
              <ScrollablePathInput
                value={state.imagePath}
                onChange={(e) =>
                  onChangeState((prev) => ({ ...prev, imagePath: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && state.imagePath.trim()) {
                    e.preventDefault();
                    void applyImage(state.imagePath);
                  }
                }}
                placeholder="PNG / JPG / BMP / TIFF"
                className="flex-1 min-w-0 rounded-lg glass-subtle px-2.5 py-1 text-[11px] font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
              <button
                type="button"
                disabled={applyingImg}
                onClick={() => void handlePickImage()}
                className="btn-compact shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white text-[11px] font-semibold text-slate-800 border border-white"
              >
                <FolderOpen className="w-3 h-3 text-blue-600" />
                参照
              </button>
            </div>
          </div>

          {/* Box 2: Segment Measurement */}
          <div
            style={{ "--reveal-index": 3 } as React.CSSProperties}
            className="animate-box-reveal glass-panel rounded-2xl p-4 flex-1 min-h-0 flex flex-col gap-3"
          >
            {/* Selected Segment Card */}
          <div className="rounded-xl glass-subtle p-3 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[12px] font-bold text-slate-800">選択中の線分</span>
                {selectedSegment && (
                  <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md bg-blue-500/15 text-blue-700 border border-blue-500/25">
                    #{selectedSegment.number}
                  </span>
                )}
              </div>
            </div>

            {selectedMetric ? (
              <>
                <div className="font-mono font-bold text-[22px] text-blue-700 tabular-nums leading-tight">
                  {selectedMetric.distM.toFixed(3)} m
                </div>
                <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px] font-mono text-slate-700 tabular-nums">
                  <div className="rounded-lg bg-white/65 px-2 py-1">
                    ΔX: {selectedMetric.dxM.toFixed(3)} m
                  </div>
                  <div className="rounded-lg bg-white/65 px-2 py-1">
                    ΔY: {selectedMetric.dyM.toFixed(3)} m
                  </div>
                </div>
              </>
            ) : (
              <div className="text-[12px] text-slate-500 py-2">画像上で 2 点をクリックして計測</div>
            )}
          </div>

          {/* Measurement List */}
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between mb-1.5 shrink-0">
              <span className="text-[12px] font-bold text-slate-800">測定一覧</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={state.segments.length === 0 || !state.warpedScale}
                  onClick={() => void handleCopyRecords()}
                  className="btn-compact inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/65 hover:bg-white text-[11px] font-medium text-slate-700 disabled:opacity-40"
                >
                  <Copy className="w-3 h-3" />
                  コピー
                </button>
                <button
                  type="button"
                  disabled={state.segments.length === 0}
                  onClick={handleClearAll}
                  className="btn-compact inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/65 hover:bg-rose-50 text-[11px] font-medium text-slate-700 hover:text-rose-700 disabled:opacity-40"
                >
                  <Trash2 className="w-3 h-3" />
                  全削除
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
              {state.segments.length === 0 ? (
                <div className="text-[11px] text-slate-400 text-center py-6">
                  画像上で2点をクリックすると自動で計測・保存されます
                </div>
              ) : (
                state.segments.map((seg) => {
                  const mmPerPx = state.warpedScale?.mm_per_px ?? 1;
                  const m = calcSegmentMetrics(seg, mmPerPx);
                  const isSelected = selected?.segmentId === seg.id;
                  return (
                    <div
                      key={seg.id}
                      ref={(node) => {
                        if (node) itemRefs.current.set(seg.id, node);
                        else itemRefs.current.delete(seg.id);
                      }}
                      onClick={() => {
                        setSelected({ segmentId: seg.id, pointIndex: null });
                        setDraftStart(null);
                      }}
                      className={[
                        "rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer transition-all duration-100 border",
                        isSelected
                          ? "bg-white/90 border-blue-500 ring-1 ring-blue-500/30"
                          : "glass-subtle hover:bg-white/75 border-white/70",
                      ].join(" ")}
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-mono font-bold text-slate-900 tabular-nums">
                          #{seg.number} {m.distM.toFixed(3)} m
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                          ΔX {m.dxM.toFixed(3)} m / ΔY {m.dyM.toFixed(3)} m
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteSegment(seg.id);
                        }}
                        className="btn-compact p-1 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 shrink-0"
                        aria-label="削除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="rounded-xl glass-subtle p-2.5 text-[10px] text-slate-600 space-y-0.5 shrink-0">
            <div>・画像/統合ファイルをD&amp;Dで差し替え可能</div>
            <div>・左クリック2点で計測（自動保存・複数本OK）</div>
            <div>・線分/頂点クリックで選択（ドラッグ・矢印で微調整）</div>
            <div>・右クリック/Esc で引きかけ取消 / Delete で削除</div>
          </div>
          </div>
        </div>
      </div>

      {/* Calibration Diagnostics Modal */}
      {diagRendered &&
        activeDiagModal === "calibration" &&
        state.data?.calibration_diagnostics &&
        (() => {
          const cdiag = state.data.calibration_diagnostics;
          return createPortal(
            <div
              className={[
                "fixed inset-0 z-50 flex items-center justify-center p-4 transition-[opacity,backdrop-filter,background-color] duration-200 ease-out",
                diagVisible ? "bg-slate-900/35 backdrop-blur-sm opacity-100" : "bg-slate-900/0 backdrop-blur-none opacity-0",
              ].join(" ")}
              onClick={() => setDiagModal("none")}
            >
              <div
                className={[
                  "glass-modal rounded-3xl w-[780px] max-w-[94vw] max-h-[88vh] overflow-y-auto p-6 space-y-4 transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  diagVisible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
                ].join(" ")}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-[16px] font-bold text-slate-900">
                      カメラキャリブレーション 診断サマリ
                    </h2>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
                      <span className="font-sans font-semibold text-slate-500 shrink-0">読込元</span>
                      <ScrollablePathText text={state.data.output_path} className="flex-1 min-w-0" />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDiagModal("none")}
                    className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600 shrink-0"
                    aria-label="閉じる"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {/* 1. Resolution & HFOV */}
                  <div className="rounded-xl glass-subtle px-3 py-2.5 flex flex-col justify-between gap-1.5">
                    <div className="text-[11px] font-medium text-slate-600">
                      解像度・理論水平画角 (HFOV)
                    </div>
                    <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                      {cdiag.width && cdiag.height ? `${cdiag.width} × ${cdiag.height} px` : "—"}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                      HFOV {cdiag.hfov_deg.toFixed(1)}°
                    </div>
                  </div>

                  {/* 2. Reprojection Error (RMSE) */}
                  <div
                    className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                      DIAG_CARD_STYLES[cdiag.rmse.status]
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-slate-600 truncate">
                        再投影誤差 (RMSE)
                      </span>
                      <span
                        className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                          DIAG_BADGE_STYLES[cdiag.rmse.status]
                        }`}
                      >
                        {cdiag.rmse.label}
                      </span>
                    </div>
                    <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                      {cdiag.rmse.width_ratio_pct !== null
                        ? `${cdiag.rmse.width_ratio_pct.toFixed(3)}%`
                        : "未記録"}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                      {cdiag.rmse.px !== null ? `(${cdiag.rmse.px.toFixed(4)} px)` : "データ未収録"}
                    </div>
                  </div>

                  {/* 3. Focal Length & Aspect Diff */}
                  <div
                    className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                      DIAG_CARD_STYLES[cdiag.focal_aspect.status]
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-slate-600 truncate">
                        焦点距離・縦横ズレ
                      </span>
                      <span
                        className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                          DIAG_BADGE_STYLES[cdiag.focal_aspect.status]
                        }`}
                      >
                        {cdiag.focal_aspect.label}
                      </span>
                    </div>
                    <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                      ズレ {fmtSigned(cdiag.focal_aspect.diff_pct, 2)}%
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                      {cdiag.fx != null && cdiag.fy != null
                        ? `fx=${cdiag.fx.toFixed(1)}, fy=${cdiag.fy.toFixed(1)}`
                        : "—"}
                    </div>
                  </div>

                  {/* 4. Principal Point & Center Offset */}
                  <div
                    className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                      DIAG_CARD_STYLES[cdiag.principal_point.status]
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-slate-600 truncate">
                        主点・中心ズレ
                      </span>
                      <span
                        className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                          DIAG_BADGE_STYLES[cdiag.principal_point.status]
                        }`}
                      >
                        {cdiag.principal_point.label}
                      </span>
                    </div>
                    <div className="font-mono font-semibold text-[12px] text-slate-900 tabular-nums leading-snug">
                      <div>
                        横 {fmtSigned(cdiag.principal_point.dx_pct, 2)}% (
                        {fmtSigned(cdiag.principal_point.dx_px, 1)} px)
                      </div>
                      <div>
                        縦 {fmtSigned(cdiag.principal_point.dy_pct, 2)}% (
                        {fmtSigned(cdiag.principal_point.dy_px, 1)} px)
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                      {cdiag.cx != null && cdiag.cy != null
                        ? `cx=${cdiag.cx.toFixed(1)}, cy=${cdiag.cy.toFixed(1)}`
                        : "—"}
                    </div>
                  </div>

                  {/* 5. Radial Distortion Monotonicity */}
                  <div
                    className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                      DIAG_CARD_STYLES[cdiag.radial_monotonicity.status]
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-slate-600 truncate">
                        放射歪みの単調性
                      </span>
                      <span
                        className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                          DIAG_BADGE_STYLES[cdiag.radial_monotonicity.status]
                        }`}
                      >
                        {cdiag.radial_monotonicity.label}
                      </span>
                    </div>
                    <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                      最小微分値 {cdiag.radial_monotonicity.min_derivative.toFixed(3)}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                      最大正規化半径 r={cdiag.radial_monotonicity.max_radius.toFixed(3)}
                    </div>
                  </div>

                  {/* 6. Tangential Distortion Edge Shift */}
                  <div
                    className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                      DIAG_CARD_STYLES[cdiag.tangential_shift.status]
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-slate-600 truncate">
                        接線歪み 端シフト量
                      </span>
                      <span
                        className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                          DIAG_BADGE_STYLES[cdiag.tangential_shift.status]
                        }`}
                      >
                        {cdiag.tangential_shift.label}
                      </span>
                    </div>
                    <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                      {cdiag.tangential_shift.width_ratio_pct.toFixed(3)}%
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 tabular-nums">
                      最大 {cdiag.tangential_shift.max_shift_px.toFixed(2)} px
                    </div>
                  </div>
                </div>

                {/* Distortion Coefficients (k1, k2, p1, p2, k3) */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600">歪み係数</div>
                  <div className="grid grid-cols-5 gap-2">
                    {(
                      [
                        {
                          name: "k1",
                          value: cdiag.distortion_named.k1,
                          status: "neutral" as DiagnosticStatus,
                        },
                        {
                          name: "k2",
                          value: cdiag.distortion_named.k2,
                          status: "neutral" as DiagnosticStatus,
                        },
                        {
                          name: "p1",
                          value: cdiag.distortion_named.p1,
                          status: cdiag.tangential_coeffs.p1_status,
                        },
                        {
                          name: "p2",
                          value: cdiag.distortion_named.p2,
                          status: cdiag.tangential_coeffs.p2_status,
                        },
                        {
                          name: "k3",
                          value: cdiag.distortion_named.k3,
                          status: "neutral" as DiagnosticStatus,
                        },
                      ] as const
                    ).map((coeff) => (
                      <div
                        key={coeff.name}
                        className={`rounded-xl px-2.5 py-2 text-center ${COEFF_CHIP_STYLES[coeff.status]}`}
                      >
                        <div className="text-[10px] font-mono font-semibold opacity-75">
                          {coeff.name}
                        </div>
                        <div className="text-[12px] font-mono font-semibold tabular-nums mt-0.5">
                          {fmtSigned(coeff.value, 5)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          );
        })()}

      {/* Homography Diagnostics Summary Modal */}
      {diagRendered &&
        activeDiagModal === "homography" &&
        state.data &&
        createPortal(
          <div
            className={[
              "fixed inset-0 z-50 flex items-center justify-center p-4 transition-[opacity,backdrop-filter,background-color] duration-200 ease-out",
              diagVisible ? "bg-slate-900/35 backdrop-blur-sm opacity-100" : "bg-slate-900/0 backdrop-blur-none opacity-0",
            ].join(" ")}
            onClick={() => setDiagModal("none")}
          >
            <div
              className={[
                "glass-modal rounded-3xl w-[780px] max-w-[94vw] max-h-[88vh] overflow-y-auto p-6 space-y-4 transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                diagVisible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
              ].join(" ")}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[16px] font-bold text-slate-900">
                    ホモグラフィ変換 診断サマリ
                  </h2>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
                    <span className="font-sans font-semibold text-slate-500 shrink-0">読込元</span>
                    <ScrollablePathText text={state.data.output_path} className="flex-1 min-w-0" />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDiagModal("none")}
                  className="btn-compact p-1.5 rounded-xl hover:bg-white/70 text-slate-600 shrink-0"
                  aria-label="閉じる"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                {/* 1. Warped Image Scale */}
                <div className="rounded-xl glass-subtle px-3 py-2.5 flex flex-col justify-between gap-1.5">
                  <div className="text-[11px] font-medium text-slate-600 truncate">
                    変換後画像スケール
                  </div>
                  <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                    {(() => {
                      const mmPerPx =
                        state.warpedScale?.mm_per_px ?? diag?.resolution.center_mm_per_px ?? null;
                      return mmPerPx != null ? `${mmPerPx.toFixed(2)} mm/px` : "—";
                    })()}
                  </div>
                  <div className="text-[11px] font-mono text-slate-600 tabular-nums truncate">
                    {state.warpedScale
                      ? `${state.warpedScale.width_px} × ${state.warpedScale.height_px} px${
                          state.warpedScale.clamped ? "（上限調整）" : ""
                        }`
                      : diag?.resolution.center_mm_per_px != null
                      ? "画像未読込"
                      : "メタデータなし"}
                  </div>
                </div>

                {/* 2. Transformed Field of View Size */}
                <div className="rounded-xl glass-subtle px-3 py-2.5 flex flex-col justify-between gap-1.5">
                  <div className="text-[11px] font-medium text-slate-600 truncate">
                    変換後の視野サイズ
                  </div>
                  <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                    {diag?.fov.width_m != null && diag?.fov.height_m != null
                      ? `横 ${diag.fov.width_m.toFixed(2)} m × 縦 ${diag.fov.height_m.toFixed(2)} m`
                      : "—"}
                  </div>
                  <div className="text-[11px] font-mono text-slate-600 tabular-nums truncate">
                    {diag?.fov.plane_width_m != null && diag?.fov.plane_height_m != null
                      ? `基準枠 ${diag.fov.plane_width_m} m × ${diag.fov.plane_height_m} m`
                      : "メタデータなし"}
                  </div>
                </div>

                {/* 3. Perspective / Scale Ratio */}
                <div
                  className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                    DIAG_CARD_STYLES[diag?.scale_ratio.status ?? "neutral"]
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-slate-600 truncate">
                      遠近比 / スケール比
                    </span>
                    <span
                      className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        DIAG_BADGE_STYLES[diag?.scale_ratio.status ?? "neutral"]
                      }`}
                    >
                      {diag?.scale_ratio.label ?? "未計測"}
                    </span>
                  </div>
                  <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                    {diag?.scale_ratio.ratio != null
                      ? `${diag.scale_ratio.ratio.toFixed(2)} 倍`
                      : "—"}
                  </div>
                  <div className="text-[11px] text-slate-600 truncate">最大 mm/px ÷ 最小 mm/px</div>
                </div>

                {/* 4. Camera Tilt / Obliqueness */}
                <div
                  className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                    DIAG_CARD_STYLES[diag?.camera_tilt.status ?? "neutral"]
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-slate-600 truncate">
                      カメラの斜め度
                    </span>
                    <span
                      className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        DIAG_BADGE_STYLES[diag?.camera_tilt.status ?? "neutral"]
                      }`}
                    >
                      {diag?.camera_tilt.label ?? "未計測"}
                    </span>
                  </div>
                  <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                    {diag?.camera_tilt.tilt_deg != null
                      ? `${diag.camera_tilt.tilt_deg.toFixed(1)}°`
                      : "—"}
                  </div>
                  <div className="text-[11px] font-mono text-slate-600 tabular-nums truncate">
                    {diag?.camera_tilt.pan_deg != null && diag?.camera_tilt.pitch_deg != null
                      ? `横 ${fmtSigned(diag.camera_tilt.pan_deg, 1)}° / 縦 ${fmtSigned(
                          diag.camera_tilt.pitch_deg,
                          1
                        )}°`
                      : "カメラ行列なし"}
                  </div>
                </div>

                {/* 5. Reference Plane Occupancy */}
                <div
                  className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                    DIAG_CARD_STYLES[diag?.occupancy.status ?? "neutral"]
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-slate-600 truncate">
                      基準平面の画面占有率
                    </span>
                    <span
                      className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        DIAG_BADGE_STYLES[diag?.occupancy.status ?? "neutral"]
                      }`}
                    >
                      {diag?.occupancy.label ?? "未計測"}
                    </span>
                  </div>
                  <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums">
                    {diag?.occupancy.pct != null ? `${diag.occupancy.pct.toFixed(1)}%` : "—"}
                  </div>
                  <div className="text-[11px] text-slate-600 truncate">基準枠面積 ÷ 画面面積</div>
                </div>

                {/* 6. Transformation Sanity */}
                <div
                  className={`rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1.5 ${
                    DIAG_CARD_STYLES[diag?.sanity.status ?? "neutral"]
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-slate-600 truncate">
                      変換の健全性
                    </span>
                    <span
                      className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        DIAG_BADGE_STYLES[diag?.sanity.status ?? "neutral"]
                      }`}
                    >
                      {diag?.sanity.label ?? "未計測"}
                    </span>
                  </div>
                  <div className="font-mono font-bold text-[15px] text-slate-900 tabular-nums truncate">
                    {diag?.sanity.issues.length
                      ? diag.sanity.issues.join("・")
                      : diag?.sanity.same_sign_w === null
                      ? "一部未計測"
                      : "異常なし"}
                  </div>
                  <div className="text-[11px] text-slate-600 truncate">
                    向き・ねじれ・発散チェック
                  </div>
                </div>
              </div>

              <div className="rounded-2xl glass-subtle p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-bold text-slate-900">変換行列 H（3 × 3）</h3>
                  <button
                    type="button"
                    onClick={() => void handleCopyMatrix()}
                    className="btn-compact inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white/75 hover:bg-white text-[12px] font-semibold text-slate-800 border border-white/80"
                  >
                    {copiedMatrix ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedMatrix ? "コピー済み" : "コピー"}
                  </button>
                </div>
                <pre className="mt-2.5 rounded-xl bg-white/60 px-4 py-3 text-[12px] font-mono tabular-nums text-slate-900 overflow-x-auto">
                  {state.data.matrix_text}
                </pre>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
});
