import React, { useLayoutEffect, useRef, useState } from "react";
import { ArrowDownToLine, Check, Grid, Ruler } from "lucide-react";
import { useGlassBackdropSync } from "../hooks/useGlassBackdropSync";

export interface PhaseDef {
  title: string;
}

interface PhaseHeaderProps {
  phases: PhaseDef[];
  currentPhase: number;
  unlockedPhases: boolean[];
  completedPhases: boolean[];
  onSelectPhase: (index: number) => void;
  onOpenVerifyPage: () => void;
  onOpenBoardModal: () => void;
  updateAvailable?: boolean;
  updateVersion?: string;
  onOpenUpdateModal?: () => void;
}

export const PhaseHeader: React.FC<PhaseHeaderProps> = React.memo(({
  phases,
  currentPhase,
  unlockedPhases,
  completedPhases,
  onSelectPhase,
  onOpenVerifyPage,
  onOpenBoardModal,
  updateAvailable = false,
  updateVersion,
  onOpenUpdateModal,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const verifyBtnRef = useRef<HTMLDivElement | null>(null);
  const boardBtnRef = useRef<HTMLDivElement | null>(null);
  const updateBtnRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const hasMeasuredRef = useRef(false);
  useGlassBackdropSync(trackRef);
  useGlassBackdropSync(verifyBtnRef);
  useGlassBackdropSync(boardBtnRef);
  useGlassBackdropSync(updateBtnRef);
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const update = () => {
      const btn = tabRefs.current[currentPhase];
      if (!btn) return;
      const nextLeft = btn.offsetLeft;
      const nextWidth = btn.offsetWidth;
      setPill((prev) => {
        if (prev.ready && prev.left === nextLeft && prev.width === nextWidth) {
          return prev;
        }
        return { left: nextLeft, width: nextWidth, ready: true };
      });
      if (!hasMeasuredRef.current) {
        window.requestAnimationFrame(() => {
          hasMeasuredRef.current = true;
        });
      }
    };
    update();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(track);
    return () => ro.disconnect();
  }, [currentPhase, phases.length]);

  return (
    <header className="shrink-0 px-5 pt-3.5 pb-1 flex items-center justify-between gap-4 select-none">
      <div
        ref={trackRef}
        className="relative glass-panel rounded-2xl px-2.5 py-2 flex items-center gap-2 flex-1 min-w-0"
      >
        {pill.ready && (
          <div
            aria-hidden="true"
            className={[
              "pointer-events-none absolute top-2 bottom-2 left-0 rounded-xl bg-white/90 shadow-md z-0",
              hasMeasuredRef.current
                ? "transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                : "",
            ].join(" ")}
            style={{
              width: `${pill.width}px`,
              transform: `translateX(${pill.left}px)`,
              willChange: "transform",
            }}
          />
        )}

        {phases.map((phase, idx) => {
          const isActive = idx === currentPhase;
          const isDone = Boolean(completedPhases[idx]) && !isActive;
          const isClickable = Boolean(unlockedPhases[idx]);

          return (
            <button
              key={phase.title}
              ref={(node) => {
                tabRefs.current[idx] = node;
              }}
              type="button"
              disabled={!isClickable}
              onClick={() => isClickable && onSelectPhase(idx)}
              className={[
                "btn-phase-tab relative z-10 flex-1 rounded-xl px-3.5 py-2.5 flex items-center justify-center gap-2 whitespace-nowrap font-semibold text-[13px] transition-colors duration-200 focus:outline-none",
                isActive
                  ? "text-slate-900"
                  : isClickable
                  ? "bg-white/30 hover:bg-blue-50/65 hover:text-blue-800 text-slate-700 cursor-pointer"
                  : "bg-white/15 text-slate-400 opacity-55 cursor-not-allowed",
              ].join(" ")}
            >
              <span
                className={[
                  "w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums transition-colors duration-300",
                  isActive
                    ? "bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm"
                    : isDone
                    ? "bg-emerald-500/20 text-emerald-700"
                    : "bg-slate-400/20 text-slate-600",
                ].join(" ")}
              >
                {isDone ? <Check className="w-3 h-3 stroke-[2.5]" /> : idx + 1}
              </span>
              <span className="truncate">{phase.title}</span>
            </button>
          );
        })}
      </div>

      <div className="shrink-0 flex items-center gap-2">
        <div ref={verifyBtnRef as React.RefObject<HTMLDivElement>} className="glass-bg rounded-2xl">
          <button
            type="button"
            onClick={onOpenVerifyPage}
            title="既存の統合ファイル（.npz）で変換・実寸距離を確認"
            className="glass-surface rounded-2xl px-4 py-3 inline-flex items-center gap-2 text-[13px] font-semibold text-slate-800 hover:bg-white/80"
          >
            <Ruler className="w-4 h-4 text-blue-600" />
            実寸計測・確認
          </button>
        </div>

        <div ref={boardBtnRef as React.RefObject<HTMLDivElement>} className="glass-bg rounded-2xl">
          <button
            type="button"
            onClick={onOpenBoardModal}
            title="ChArUco ボード作成ツールを開く"
            className="glass-surface rounded-2xl px-4 py-3 inline-flex items-center gap-2 text-[13px] font-semibold text-slate-800 hover:bg-white/80"
          >
            <Grid className="w-4 h-4 text-blue-600" />
            ボード作成
          </button>
        </div>

        {updateAvailable && onOpenUpdateModal && (
          <div ref={updateBtnRef as React.RefObject<HTMLDivElement>} className="glass-bg rounded-2xl">
            <button
              type="button"
              onClick={onOpenUpdateModal}
              title={`新しいバージョン (v${updateVersion || ""}) が利用可能です`}
              aria-label="アップデートを確認"
              className="glass-surface rounded-2xl px-3.5 py-3 inline-flex items-center justify-center text-slate-800 hover:bg-white/80 relative"
            >
              <ArrowDownToLine className="w-4 h-4 text-blue-600" />
              <span
                aria-hidden="true"
                className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white"
              />
            </button>
          </div>
        )}
      </div>
    </header>
  );
});
