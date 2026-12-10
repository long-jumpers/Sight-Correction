import React from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export interface ToastItem {
  id: number;
  title?: string;
  message: string;
  tone: "info" | "success" | "warning" | "danger";
}

interface ToastContainerProps {
  items: ToastItem[];
  onDismiss: (id: number) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ items, onDismiss }) => {
  if (items.length === 0) return null;

  return (
    <div className="fixed bottom-20 right-6 z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
      {items.map((item) => {
        const toneClasses = {
          info: "border-[#BFD3FB] bg-paper text-ink-primary",
          success: "border-[#A7DDB8] bg-paper text-ink-primary",
          warning: "border-[#F5CF8A] bg-paper text-ink-primary",
          danger: "border-[#F4B4B4] bg-paper text-ink-primary",
        }[item.tone];

        const Icon =
          item.tone === "success"
            ? CheckCircle2
            : item.tone === "warning" || item.tone === "danger"
            ? AlertCircle
            : Info;

        const iconColor = {
          info: "text-optic",
          success: "text-[#15803D]",
          warning: "text-[#A15C07]",
          danger: "text-[#B91C1C]",
        }[item.tone];

        return (
          <div
            key={item.id}
            className={`pointer-events-auto rounded-lg border px-3.5 py-2.5 flex items-start gap-2.5 shadow-sm ${toneClasses}`}
          >
            <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
            <div className="flex-1 min-w-0">
              {item.title && (
                <div className="text-[12px] font-semibold text-ink-primary">{item.title}</div>
              )}
              <div className="text-[12px] text-ink-secondary break-words">{item.message}</div>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              className="text-ink-muted hover:text-ink-primary p-0.5"
              aria-label="閉じる"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
