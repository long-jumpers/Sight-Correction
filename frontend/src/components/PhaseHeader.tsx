import React from "react";
import { Check, Grid, Ruler } from "lucide-react";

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
}

export const PhaseHeader: React.FC<PhaseHeaderProps> = ({
  phases,
  currentPhase,
  unlockedPhases,
  completedPhases,
  onSelectPhase,
  onOpenVerifyPage,
  onOpenBoardModal,
}) => {
  return (
    <header className="shrink-0 px-5 pt-3.5 pb-1 flex items-center justify-between gap-4 select-none">
      <div className="glass-panel rounded-2xl px-2.5 py-2 flex items-center gap-2 flex-1 min-w-0">
        {phases.map((phase, idx) => {
          const isActive = idx === currentPhase;
          const isDone = Boolean(completedPhases[idx]) && !isActive;
          const isClickable = Boolean(unlockedPhases[idx]);

          return (
            <button
              key={phase.title}
              type="button"
              disabled={!isClickable}
              onClick={() => isClickable && onSelectPhase(idx)}
                className={[
                "relative rounded-xl flex items-center justify-center gap-2 transition-all duration-300 ease-out whitespace-nowrap",
                isActive
                  ? "btn-phase-active flex-[1.55] px-5 py-2.5 scale-[1.03] bg-white/85 text-slate-900 shadow-md font-semibold text-[14px]"
                  : isClickable
                  ? "flex-1 px-3.5 py-2 bg-white/35 hover:bg-blue-50/75 hover:text-blue-800 text-slate-700 font-medium text-[13px] cursor-pointer"
                  : "flex-1 px-3.5 py-2 bg-white/20 text-slate-400 font-medium text-[13px] opacity-65 cursor-not-allowed",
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
        <button
          type="button"
          onClick={onOpenVerifyPage}
          title="既存の統合ファイル（.npz）で変換・実寸距離を確認"
          className="glass-panel rounded-2xl px-4 py-3 inline-flex items-center gap-2 text-[13px] font-semibold text-slate-800 hover:bg-white/80 transition-all duration-200"
        >
          <Ruler className="w-4 h-4 text-blue-600" />
          実寸計測・確認
        </button>

        <button
          type="button"
          onClick={onOpenBoardModal}
          title="ChArUco ボード作成ツールを開く"
          className="glass-panel rounded-2xl px-4 py-3 inline-flex items-center gap-2 text-[13px] font-semibold text-slate-800 hover:bg-white/80 transition-all duration-200"
        >
          <Grid className="w-4 h-4 text-blue-600" />
          ボード作成
        </button>
      </div>
    </header>
  );
};
