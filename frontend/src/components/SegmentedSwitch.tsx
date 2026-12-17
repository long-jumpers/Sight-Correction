import React, { useLayoutEffect, useRef, useState } from "react";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  title?: string;
}

interface SegmentedSwitchProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: "sm" | "md";
}

function SegmentedSwitchInner<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  size = "sm",
}: SegmentedSwitchProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const hasMeasuredRef = useRef(false);
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const update = () => {
      const btn = btnRefs.current[value];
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
  }, [value, options]);

  const sizeClass =
    size === "md" ? "px-4 py-1.5 text-[13px]" : "px-3.5 py-1.5 text-[12px]";

  return (
    <div
      ref={trackRef}
      className="relative inline-flex items-center rounded-xl bg-slate-200/75 border border-slate-300/60 p-1 gap-1"
    >
      {pill.ready && (
        <div
          aria-hidden="true"
          className={[
            "pointer-events-none absolute top-1 bottom-1 left-0 rounded-lg segment-active",
            hasMeasuredRef.current
              ? "transition-[transform,width] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
              : "",
          ].join(" ")}
          style={{
            width: `${pill.width}px`,
            transform: `translateX(${pill.left}px)`,
          }}
        />
      )}

      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              btnRefs.current[opt.value] = node;
            }}
            type="button"
            disabled={disabled}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={[
              "btn-segment relative z-10 rounded-lg font-semibold whitespace-nowrap transition-colors duration-200 disabled:opacity-55",
              sizeClass,
              active
                ? "text-white"
                : "text-slate-700 hover:text-slate-900",
            ].join(" ")}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export const SegmentedSwitch = React.memo(SegmentedSwitchInner) as typeof SegmentedSwitchInner;
