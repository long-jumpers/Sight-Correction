import React from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export interface ToastItem {
  id: number;
  title?: string;
  message: string;
  tone: "info" | "success" | "warning" | "danger";
  leaving?: boolean;
}

interface ToastContainerProps {
  items: ToastItem[];
  onDismiss: (id: number) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = React.memo(({ items, onDismiss }) => {
  if (items.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
      {items.map((item) => {
        const Icon =
          item.tone === "success"
            ? CheckCircle2
            : item.tone === "warning" || item.tone === "danger"
            ? AlertCircle
            : Info;

        const iconColor = {
          info: "text-blue-600",
          success: "text-emerald-600",
          warning: "text-amber-600",
          danger: "text-rose-600",
        }[item.tone];

        return (
          <div
            key={item.id}
            className={[
              "pointer-events-auto glass-modal rounded-2xl px-4 py-3 flex items-start gap-2.5",
              item.leaving ? "toast-leaving" : "animate-toast-in",
            ].join(" ")}
          >
            <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
            <div className="flex-1 min-w-0">
              {item.title && (
                <div className="text-[12px] font-bold text-slate-900">{item.title}</div>
              )}
              <div className="text-[12px] text-slate-700 break-words">{item.message}</div>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              className="btn-compact text-slate-400 hover:text-slate-700 p-0.5"
              aria-label="閉じる"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
});
