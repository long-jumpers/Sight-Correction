import React from "react";

interface PropertyRowProps {
  label: string;
  hint?: string;
  children: React.ReactNode;
}

export const PropertyRow: React.FC<PropertyRowProps> = ({ label, hint, children }) => (
  <div className="grid grid-cols-[176px_minmax(0,1fr)] gap-4 items-start py-2.5 border-b border-hairline last:border-b-0">
    <div className="pt-1.5">
      <div className="text-[13px] font-medium text-ink-primary">{label}</div>
      {hint && <div className="text-[11px] text-ink-muted mt-0.5 leading-snug">{hint}</div>}
    </div>
    <div className="min-w-0">{children}</div>
  </div>
);
