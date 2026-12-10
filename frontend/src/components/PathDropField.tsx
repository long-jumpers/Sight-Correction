import React, { useState } from "react";
import { FolderOpen } from "lucide-react";

interface PathDropFieldProps {
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => Promise<void>;
  placeholder?: string;
  dropExtensions?: string[];
  acceptDrop?: boolean;
  hint?: string;
}

export const PathDropField: React.FC<PathDropFieldProps> = ({
  value,
  onChange,
  onBrowse,
  placeholder,
  dropExtensions,
  acceptDrop = true,
  hint,
}) => {
  const [dragOver, setDragOver] = useState(false);

  const handleDragOver = (e: React.DragEvent) => {
    if (!acceptDrop) return;
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => {
    if (!acceptDrop) return;
    setDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!acceptDrop) return;
    e.preventDefault();
    setDragOver(false);
    // PyWebView native DOM drop handler dispatches pywebview:files-dropped,
    // which is handled by the active page; keep fallback for File.path if exposed.
    const file = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
    const rawPath = file?.path;
    if (rawPath) {
      if (
        !dropExtensions ||
        dropExtensions.some((ext) => rawPath.toLowerCase().endsWith(ext.toLowerCase()))
      ) {
        onChange(rawPath);
      }
    }
  };

  return (
    <div className="w-full">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={[
          "flex items-center gap-2 rounded-md border px-2.5 py-1.5 transition-colors duration-100",
          dragOver
            ? "border-optic bg-optic-soft/60"
            : "border-hairline bg-paper focus-within:border-optic",
        ].join(" ")}
      >
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 min-w-0 bg-transparent text-[13px] font-mono text-ink-primary placeholder:font-sans placeholder:text-ink-muted focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void onBrowse()}
          className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium text-ink-primary bg-rail hover:bg-[#ECEBE6] border border-hairline transition-colors duration-100"
        >
          <FolderOpen className="w-3.5 h-3.5 text-ink-secondary" />
          参照
        </button>
      </div>
      {hint && <p className="text-[12px] text-ink-muted mt-1">{hint}</p>}
    </div>
  );
};
