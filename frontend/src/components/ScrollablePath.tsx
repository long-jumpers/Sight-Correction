import React, { useCallback, useEffect, useRef, useState } from "react";

function useHorizontalPathScroll<T extends HTMLElement>(
  ref: React.RefObject<T>,
  textValue: string,
  skipAutoScrollWhenFocused = false,
  onSync?: () => void
) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (skipAutoScrollWhenFocused && document.activeElement === el) {
      onSync?.();
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      if (el.scrollWidth > el.clientWidth) {
        el.scrollLeft = el.scrollWidth;
      } else {
        el.scrollLeft = 0;
      }
      onSync?.();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [ref, textValue, skipAutoScrollWhenFocused, onSync]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta === 0) return;
      e.preventDefault();
      el.scrollLeft += delta;
      onSync?.();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [ref, onSync]);
}

interface ScrollablePathInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  value: string;
}

export const ScrollablePathInput: React.FC<ScrollablePathInputProps> = ({
  value,
  className = "",
  onScroll,
  ...rest
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState({ overflow: false, leftPct: 0, widthPct: 100 });
  const [dragging, setDragging] = useState(false);

  const syncMetrics = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const sw = el.scrollWidth;
    const cw = el.clientWidth;
    if (sw <= cw + 1 || cw <= 0) {
      setMetrics((prev) => (prev.overflow ? { overflow: false, leftPct: 0, widthPct: 100 } : prev));
      return;
    }
    const widthPct = Math.max(14, (cw / sw) * 100);
    const maxScroll = Math.max(1, sw - cw);
    const leftPct = (el.scrollLeft / maxScroll) * (100 - widthPct);
    setMetrics({ overflow: true, leftPct, widthPct });
  }, []);

  useHorizontalPathScroll(inputRef, value, true, syncMetrics);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const ro = new ResizeObserver(syncMetrics);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncMetrics]);

  const handleTrackMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = inputRef.current;
    const track = trackRef.current;
    if (!el || !track || el.scrollWidth <= el.clientWidth) return;
    e.preventDefault();
    setDragging(true);
    const rect = track.getBoundingClientRect();
    const trackW = Math.max(1, rect.width);
    const thumbW = (metrics.widthPct / 100) * trackW;
    const thumbLeft = (metrics.leftPct / 100) * trackW;
    const maxThumbLeft = Math.max(1, trackW - thumbW);
    const clickX = e.clientX - rect.left;
    const clickedThumb = clickX >= thumbLeft && clickX <= thumbLeft + thumbW;
    const grabOffset = clickedThumb ? clickX - thumbLeft : thumbW / 2;

    const updateFromClientX = (clientX: number) => {
      const nextThumbLeft = Math.max(0, Math.min(maxThumbLeft, clientX - rect.left - grabOffset));
      const ratio = nextThumbLeft / maxThumbLeft;
      el.scrollLeft = ratio * (el.scrollWidth - el.clientWidth);
      syncMetrics();
    };
    if (!clickedThumb) {
      updateFromClientX(e.clientX);
    }
    const onMove = (ev: MouseEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const wrapperLayout = className.includes("w-full") ? "w-full" : "flex-1 min-w-0";
  const inputClasses = className
    .replace(/\bflex-1\b/g, "")
    .replace(/\bmin-w-0\b/g, "")
    .trim();

  return (
    <div className={`group relative ${wrapperLayout}`}>
      <input
        ref={inputRef}
        type="text"
        value={value}
        title={rest.title ?? value}
        onScroll={(e) => {
          syncMetrics();
          onScroll?.(e);
        }}
        className={`no-scrollbar overflow-x-auto whitespace-nowrap w-full ${
          metrics.overflow ? "pb-[4px]" : ""
        } ${inputClasses}`}
        {...rest}
      />
      {metrics.overflow && (
        <div
          ref={trackRef}
          onMouseDown={handleTrackMouseDown}
          title="ドラッグまたはクリックで横スクロール"
          className={`absolute left-1 right-1 bottom-0 h-[8px] flex items-end pb-[1px] cursor-pointer transition-opacity duration-150 ${
            dragging ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          <div
            className="h-[2.5px] rounded-full bg-slate-500/50 hover:bg-blue-500/80 transition-colors duration-100"
            style={{
              width: `${metrics.widthPct}%`,
              marginLeft: `${metrics.leftPct}%`,
            }}
          />
        </div>
      )}
    </div>
  );
};

interface ScrollablePathTextProps {
  text: string;
  className?: string;
}

export const ScrollablePathText: React.FC<ScrollablePathTextProps> = ({
  text,
  className = "",
}) => {
  const ref = useRef<HTMLDivElement>(null);
  useHorizontalPathScroll(ref, text, false);

  return (
    <div
      ref={ref}
      title={text}
      className={`thin-path-scrollbar overflow-x-auto whitespace-nowrap pb-1 select-text cursor-text ${className}`}
    >
      {text}
    </div>
  );
};
