import React, { useRef } from "react";

export interface NumericValidationOptions {
  integerOnly?: boolean;
  allowNegative?: boolean;
}

const RE_INT = /^\d+$/;
const RE_INT_NEG = /^-?\d+$/;
const RE_FLOAT = /^\d+(\.\d+)?$/;
const RE_FLOAT_NEG = /^-?\d+(\.\d+)?$/;

export function isValidNumericString(
  raw: string,
  options?: NumericValidationOptions
): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const allowNeg = Boolean(options?.allowNegative);
  const pattern = options?.integerOnly
    ? (allowNeg ? RE_INT_NEG : RE_INT)
    : (allowNeg ? RE_FLOAT_NEG : RE_FLOAT);
  return pattern.test(trimmed) && Number.isFinite(Number(trimmed));
}

interface NumericParamInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  value: string;
  fallbackValue: string;
  integerOnly?: boolean;
  allowEmpty?: boolean;
  onValueChange: (nextValue: string) => void;
}

export const NumericParamInput: React.FC<NumericParamInputProps> = React.memo(({
  value,
  fallbackValue,
  integerOnly = false,
  allowEmpty = false,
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

    if (allowEmpty && trimmed === "") {
      if (raw !== "") {
        onValueChange("");
      }
      return;
    }

    if (isValidNumericString(trimmed, { integerOnly })) {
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
        if (allowEmpty && current === "") {
          baselineRef.current = "";
        } else {
          baselineRef.current = isValidNumericString(current, { integerOnly })
            ? current
            : fallbackValue;
        }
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
});
