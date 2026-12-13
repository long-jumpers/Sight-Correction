import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Ruler, Trash2, X } from "lucide-react";
import { useModalPresence } from "../hooks/useModalPresence";
import { MeasureCanvas, MeasureSegment, MeasureSelection } from "./MeasureCanvas";

interface MeasureModalProps {
  open: boolean;
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  mmPerPx: number;
  segments: MeasureSegment[];
  onChangeSegments: React.Dispatch<React.SetStateAction<MeasureSegment[]>>;
  onNotify: (msg: string, tone?: "info" | "success" | "warning" | "danger", title?: string) => void;
  onClose: () => void;
}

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

export const MeasureModal: React.FC<MeasureModalProps> = ({
  open,
  imageUrl,
  imageWidth,
  imageHeight,
  mmPerPx,
  segments,
  onChangeSegments,
  onNotify,
  onClose,
}) => {
  const [draftStart, setDraftStart] = useState<[number, number] | null>(null);
  const [selected, setSelected] = useState<MeasureSelection | null>(null);
  const nextSegmentIdRef = useRef(1);
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const [loupeEnabled, setLoupeEnabled] = useState(true);
  const [zoomLabel, setZoomLabel] = useState("100%");
  const zoomCommandRef = useRef<((factor: number | "fit") => void) | null>(null);
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const { rendered, visible } = useModalPresence(open, 190);

  useEffect(() => {
    if (!open || !selected) return;
    const el = itemRefs.current.get(selected.segmentId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [open, selected?.segmentId]);

  const handleZoomLabelChange = useCallback((label: string) => {
    setZoomLabel(label);
  }, []);

  useEffect(() => {
    document.body.classList.toggle("measure-modal-open", visible);
    return () => {
      document.body.classList.remove("measure-modal-open");
    };
  }, [visible]);

  const handleCompleteSegment = useCallback(
    (p1: [number, number], p2: [number, number]) => {
      const maxId = segmentsRef.current.reduce((acc, s) => Math.max(acc, s.id), 0);
      const id = Math.max(nextSegmentIdRef.current, maxId + 1);
      nextSegmentIdRef.current = id + 1;
      onChangeSegments((prev) => {
        const used = new Set(prev.map((s) => s.number));
        let num = 1;
        while (used.has(num)) num++;
        const seg: MeasureSegment = { id, number: num, p1, p2 };
        return [...prev, seg].sort((a, b) => a.number - b.number);
      });
      setDraftStart(null);
      setSelected({ segmentId: id, pointIndex: 1 });
    },
    [onChangeSegments]
  );

  const handleUpdateVertex = useCallback(
    (segmentId: number, pointIndex: 0 | 1, pt: [number, number]) => {
      onChangeSegments((prev) =>
        prev.map((seg) => {
          if (seg.id !== segmentId) return seg;
          return pointIndex === 0 ? { ...seg, p1: pt } : { ...seg, p2: pt };
        })
      );
    },
    [onChangeSegments]
  );

  const handleDeleteSegment = useCallback(
    (segmentId: number) => {
      onChangeSegments((prev) => {
        const next = prev.filter((seg) => seg.id !== segmentId);
        if (selected?.segmentId === segmentId) {
          setSelected(next.length > 0 ? { segmentId: next[0].id, pointIndex: null } : null);
        }
        return next;
      });
    },
    [onChangeSegments, selected]
  );

  const handleClearAll = useCallback(() => {
    onChangeSegments([]);
    setDraftStart(null);
    setSelected(null);
  }, [onChangeSegments]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (draftStart !== null) {
          setDraftStart(null);
        } else {
          onClose();
        }
        return;
      }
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
  }, [open, draftStart, selected, handleDeleteSegment, onClose]);

  if (!rendered) return null;

  const selectedSegment = selected
    ? segments.find((s) => s.id === selected.segmentId) ?? null
    : null;
  const selectedMetric = selectedSegment ? calcSegmentMetrics(selectedSegment, mmPerPx) : null;

  const handleCopyRecords = async () => {
    if (segments.length === 0) return;
    const lines = segments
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

  return createPortal(
    <>
      {/* 1. Single full-screen dim scrim (no backdrop-filter, zero seams) */}
      <div
        className={[
          "fixed inset-0 z-50 bg-slate-900/30 transition-opacity duration-200 ease-out",
          visible ? "opacity-100" : "opacity-0",
        ].join(" ")}
        onClick={onClose}
      />

      {/* 2. Unified single rounded modal card (no backdrop-filter; seamless blur behind) */}
      <div className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center p-4">
        <div
          className={[
            "pointer-events-auto rounded-3xl w-[94vw] h-[90vh] overflow-hidden bg-white/[0.86] border border-white/95 shadow-[0_24px_64px_rgba(15,23,42,0.18)] flex flex-col transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
            visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4",
          ].join(" ")}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Toolbar */}
          <div
            style={{ "--reveal-index": 0 } as React.CSSProperties}
            className="animate-box-reveal px-5 py-3 border-b border-white/75 flex items-center justify-between gap-4 shrink-0"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-blue-500/15 text-blue-600 flex items-center justify-center shrink-0">
                <Ruler className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[15px] font-bold text-slate-900 truncate">
                  実寸距離の計測（変換後画像）
                </h2>
                <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                  スケール: {mmPerPx.toFixed(3)} mm/px（{imageWidth} × {imageHeight} px）
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[12px] font-mono tabular-nums text-slate-700 mr-1.5">
                {zoomLabel}
              </span>
              {(["fit", 1, 5, 15, 30] as const).map((z) => (
                <button
                  key={String(z)}
                  type="button"
                  onClick={() => zoomCommandRef.current?.(z)}
                  className="btn-compact px-2.5 py-1 rounded-lg text-[12px] font-mono font-semibold bg-white/65 hover:bg-white text-slate-800 border border-white"
                >
                  {z === "fit" ? "フィット" : `${z}x`}
                </button>
              ))}
              <label className="ml-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-700 cursor-pointer select-none">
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
                onClick={onClose}
                className="btn-compact ml-2 p-1.5 rounded-xl hover:bg-white/70 text-slate-600"
                aria-label="閉じる"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Body: MeasureCanvas + Right Measurement Dock */}
          <div className="flex-1 min-h-0 p-4 flex gap-4">
            <div
              style={{ "--reveal-index": 1 } as React.CSSProperties}
              className="animate-box-reveal flex-1 min-w-0"
            >
              <MeasureCanvas
                imageUrl={imageUrl}
                imageWidth={imageWidth}
                imageHeight={imageHeight}
                mmPerPx={mmPerPx}
                segments={segments}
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
            </div>

            <div
              style={{ "--reveal-index": 2 } as React.CSSProperties}
              className="animate-box-reveal w-[290px] shrink-0 bg-white/65 border border-white/85 shadow-sm rounded-2xl p-4 flex flex-col gap-3 min-h-0"
            >
              {/* Top Card: Selected Segment */}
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
                  <div className="text-[12px] text-slate-500 py-2">
                    画像上で 2 点をクリックして計測
                  </div>
                )}
              </div>

              {/* Middle List: Auto-saved Segments */}
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="flex items-center justify-between mb-1.5 shrink-0">
                  <span className="text-[12px] font-bold text-slate-800">測定一覧</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={segments.length === 0}
                      onClick={() => void handleCopyRecords()}
                      className="btn-compact inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/65 hover:bg-white text-[11px] font-medium text-slate-700 disabled:opacity-40"
                    >
                      <Copy className="w-3 h-3" />
                      コピー
                    </button>
                    <button
                      type="button"
                      disabled={segments.length === 0}
                      onClick={handleClearAll}
                      className="btn-compact inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/65 hover:bg-rose-50 text-[11px] font-medium text-slate-700 hover:text-rose-700 disabled:opacity-40"
                    >
                      <Trash2 className="w-3 h-3" />
                      全削除
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
                  {segments.length === 0 ? (
                    <div className="text-[11px] text-slate-400 text-center py-6">
                      画像上で2点をクリックすると自動で計測・保存されます
                    </div>
                  ) : (
                    segments.map((seg) => {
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
                <div>・左クリック2点で計測（自動保存・複数本OK）</div>
                <div>・線分/頂点クリックで選択（ドラッグ・矢印で微調整）</div>
                <div>・左/右ドラッグで移動 / ホイールで最大 30x 拡大</div>
                <div>・右クリック/Esc で引きかけ取消 / Delete で削除</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
};
