import React, { useRef } from "react";

export function isValidNumericString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return Number.isFinite(Number(trimmed));
}

interface NumericParamInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  value: string;
  fallbackValue: string;
  onValueChange: (nextValue: string) => void;
}

export const NumericParamInput: React.FC<NumericParamInputProps> = ({
  value,
  fallbackValue,
  onValueChange,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}) => {
  const baselineRef = useRef<string | null>(null);

  const commitOrRestore = (raw: string) => {
    const trimmed = raw.trim();
    const restoreTarget = baselineRef.current ?? fallbackValue;
    baselineRef.current = null;

    if (isValidNumericString(trimmed)) {
      if (trimmed !== raw) {
        onValueChange(trimmed);
      }
    } else if (raw !== restoreTarget) {
      onValueChange(restoreTarget);
    }
  };

  return (
    <input
      type="text"
      value={value}
      onFocus={(e) => {
        const current = e.currentTarget.value.trim();
        baselineRef.current = isValidNumericString(current) ? current : fallbackValue;
        onFocus?.(e);
      }}
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        commitOrRestore(e.currentTarget.value);
        onBlur?.(e);
      }}
      {...rest}
    />
  );
};
