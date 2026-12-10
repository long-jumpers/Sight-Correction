import React from "react";
import { Check } from "lucide-react";

export interface StepDef {
  title: string;
  subtitle: string;
}

interface StepSidebarProps {
  steps: StepDef[];
  currentStep: number;
  maxUnlockedStep: number;
  onSelectStep: (index: number) => void;
  hasCalibration: boolean;
  calibrationRmse: number | null;
}

export const StepSidebar: React.FC<StepSidebarProps> = ({
  steps,
  currentStep,
  maxUnlockedStep,
  onSelectStep,
  hasCalibration,
  calibrationRmse,
}) => {
  return (
    <aside className="w-[228px] shrink-0 bg-rail border-r border-hairline flex flex-col justify-between select-none">
      <div>
        <div className="px-5 pt-6 pb-4 border-b border-hairline">
          <div className="text-[15px] font-semibold tracking-tight text-ink-primary">Carry-Graphy</div>
          <div className="text-[12px] text-ink-secondary mt-0.5">キャリブレーションと平面変換</div>
        </div>

        <nav className="px-2.5 py-4 space-y-1" aria-label="作業ステップ">
          {steps.map((step, index) => {
            const isActive = index === currentStep;
            const isCompleted = index < currentStep;
            const isClickable = index <= maxUnlockedStep;

            return (
              <button
                key={step.title}
                type="button"
                disabled={!isClickable}
                onClick={() => isClickable && onSelectStep(index)}
                className={[
                  "w-full text-left px-2.5 py-2 rounded-md flex items-start gap-2.5 transition-colors duration-100",
                  isActive
                    ? "bg-paper border border-hairline text-ink-primary"
                    : isClickable
                    ? "hover:bg-black/[0.035] text-ink-primary cursor-pointer"
                    : "opacity-45 cursor-not-allowed text-ink-muted",
                ].join(" ")}
              >
                <span
                  className={[
                    "mt-0.5 w-5 h-5 rounded-full text-[11px] font-semibold flex items-center justify-center shrink-0 tabular-nums",
                    isActive
                      ? "bg-optic text-white"
                      : isCompleted
                      ? "bg-[#EAF7EF] text-[#15803D]"
                      : "bg-[#EAE9E4] text-ink-secondary",
                  ].join(" ")}
                >
                  {isCompleted ? <Check className="w-3 h-3 stroke-[2.5]" /> : index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium leading-snug truncate">
                    {step.title}
                  </span>
                  <span className="block text-[11px] text-ink-muted leading-tight mt-0.5 truncate">
                    {step.subtitle}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="px-4 py-3.5 border-t border-hairline text-[11px] text-ink-secondary space-y-1">
        <div className="flex items-center justify-between">
          <span>キャリブレーション</span>
          <span className={hasCalibration ? "text-[#15803D] font-medium" : "text-ink-muted"}>
            {hasCalibration ? "準備完了" : "未設定"}
          </span>
        </div>
        {hasCalibration && calibrationRmse !== null && (
          <div className="flex items-center justify-between font-mono tabular-nums text-[11px] text-ink-muted">
            <span>RMSE</span>
            <span>{calibrationRmse.toFixed(4)} px</span>
          </div>
        )}
        <div className="text-[11px] text-ink-muted pt-1">設定とパスは自動保存されます</div>
      </div>
    </aside>
  );
};
