import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useModalPresence } from "../hooks/useModalPresence";

export interface GlassSelectOption {
  value: string;
  label: string;
}

interface GlassSelectProps {
  value: string;
  options: readonly (string | GlassSelectOption)[];
  onChange: (value: string) => void;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  ariaLabel?: string;
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  openUp: boolean;
}

export const GlassSelect: React.FC<GlassSelectProps> = React.memo(({
  value,
  options,
  onChange,
  disabled = false,
  size = "md",
  className = "",
  ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords>({ top: 0, left: 0, width: 160, openUp: false });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { rendered, visible } = useModalPresence(open, 150);

  const items = useMemo<GlassSelectOption[]>(
    () => options.map((opt) => (typeof opt === "string" ? { value: opt, label: opt } : opt)),
    [options]
  );

  const selectedIdx = useMemo(
    () => items.findIndex((item) => item.value === value),
    [items, value]
  );
  const selectedLabel = selectedIdx >= 0 ? items[selectedIdx].label : value;

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedMenuHeight = Math.min(280, items.length * 36 + 14);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const openUp = spaceBelow < estimatedMenuHeight && rect.top > estimatedMenuHeight;
    setCoords({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: rect.left,
      width: Math.max(rect.width, 136),
      openUp,
    });
  }, [items.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    setActiveIdx(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, selectedIdx, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((prev) => (items.length === 0 ? -1 : (prev + 1) % items.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((prev) =>
          items.length === 0 ? -1 : (prev - 1 + items.length) % items.length
        );
      } else if (e.key === "Enter" && activeIdx >= 0 && activeIdx < items.length) {
        e.preventDefault();
        onChange(items[activeIdx].value);
        setOpen(false);
      }
    };
    const onViewportChange = () => setOpen(false);

    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [open, activeIdx, items, onChange]);

  const sizeClass =
    size === "sm"
      ? "px-2.5 py-1.5 text-[12px] rounded-xl"
      : "px-3 py-2 text-[13px] rounded-xl";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        className={[
          "btn-segment inline-flex items-center justify-between gap-2 font-mono text-slate-900 glass-subtle transition-[border-color,background-color] duration-150 disabled:opacity-55",
          open ? "border-blue-400/75 bg-white/85" : "hover:bg-white/70",
          sizeClass,
          className,
        ].join(" ")}
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown
          className={[
            "w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform duration-150 ease-out",
            open ? "rotate-180 text-blue-600" : "",
          ].join(" ")}
        />
      </button>

      {rendered &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              minWidth: `${coords.width}px`,
              transformOrigin: coords.openUp ? "bottom center" : "top center",
              transform: coords.openUp
                ? `translateY(-100%) ${visible ? "scale(1)" : "translateY(4px) scale(0.98)"}`
                : visible
                  ? "translateY(0) scale(1)"
                  : "translateY(-4px) scale(0.98)",
            }}
            className={[
              "z-[80] max-h-[280px] overflow-y-auto rounded-2xl glass-modal p-1.5 transition-[opacity,transform] duration-150 ease-out",
              visible ? "opacity-100" : "opacity-0 pointer-events-none",
            ].join(" ")}
          >
            {items.map((item, idx) => {
              const selected = item.value === value;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    onChange(item.value);
                    setOpen(false);
                  }}
                  className={[
                    "btn-segment w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-xl text-[12px] font-mono text-left transition-colors duration-100",
                    selected
                      ? "bg-blue-500/15 text-blue-700 font-semibold"
                      : active
                        ? "bg-blue-500/10 text-blue-700"
                        : "text-slate-700 hover:bg-blue-500/10 hover:text-blue-700",
                  ].join(" ")}
                >
                  <span className="truncate">{item.label}</span>
                  {selected && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
});
