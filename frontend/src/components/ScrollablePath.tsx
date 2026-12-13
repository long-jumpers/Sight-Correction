import React, { useCallback, useEffect, useRef, useState } from "react";

function useOverlayPathScroll<T extends HTMLElement>(
  elRef: React.RefObject<T>,
  trackRef: React.RefObject<HTMLDivElement>,
  textValue: string,
  skipAutoScrollWhenFocused: boolean
) {
  const [metrics, setMetrics] = useState({ overflow: false, leftPct: 0, widthPct: 100 });
  const [dragging, setDragging] = useState(false);

  const syncMetrics = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const sw = el.scrollWidth;
    const cw = el.clientWidth;
    if (sw <= cw + 1 || cw <= 0) {
      setMetrics((prev) =>
        prev.overflow ? { overflow: false, leftPct: 0, widthPct: 100 } : prev
      );
      return;
    }
    const widthPct = Math.max(14, (cw / sw) * 100);
    const maxScroll = Math.max(1, sw - cw);
    const leftPct = (el.scrollLeft / maxScroll) * (100 - widthPct);
    setMetrics({ overflow: true, leftPct, widthPct });
  }, [elRef]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    if (skipAutoScrollWhenFocused && document.activeElement === el) {
      syncMetrics();
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      if (el.scrollWidth > el.clientWidth) {
        el.scrollLeft = el.scrollWidth;
      } else {
        el.scrollLeft = 0;
      }
      syncMetrics();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [elRef, textValue, skipAutoScrollWhenFocused, syncMetrics]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (delta === 0) return;
      e.preventDefault();
      el.scrollLeft += delta;
      syncMetrics();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [elRef, syncMetrics]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const ro = new ResizeObserver(syncMetrics);
    ro.observe(el);
    return () => ro.disconnect();
  }, [elRef, syncMetrics]);

  const handleTrackMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const el = elRef.current;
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
        const nextThumbLeft = Math.max(
          0,
          Math.min(maxThumbLeft, clientX - rect.left - grabOffset)
        );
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
    },
    [elRef, trackRef, metrics.widthPct, metrics.leftPct, syncMetrics]
  );

  return { metrics, dragging, syncMetrics, handleTrackMouseDown };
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
  const { metrics, dragging, syncMetrics, handleTrackMouseDown } = useOverlayPathScroll(
    inputRef,
    trackRef,
    value,
    true
  );

  const wrapperLayout = className.includes("w-full") ? "w-full" : "flex-1 min-w-0";
  const inputClasses = className
    .replace(/\bflex-1\b/g, "")
    .replace(/\bmin-w-0\b/g, "")
    .trim();
  const hasOwnBoxPadding = /\b(?:py|p)-(?:\d|\[)/.test(inputClasses);
  const trackBottomClass = hasOwnBoxPadding ? "bottom-[1px]" : "-bottom-[3px]";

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
        className={`no-scrollbar overflow-x-auto whitespace-nowrap w-full ${inputClasses}`}
        {...rest}
      />
      {metrics.overflow && (
        <div
          ref={trackRef}
          onMouseDown={handleTrackMouseDown}
          title="ドラッグまたはクリックで横スクロール"
          className={`absolute left-1 right-1 ${trackBottomClass} h-[7px] flex items-end cursor-pointer transition-opacity duration-150 ${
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
  const textRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const { metrics, dragging, syncMetrics, handleTrackMouseDown } = useOverlayPathScroll(
    textRef,
    trackRef,
    text,
    false
  );

  const wrapperLayout = className.includes("flex-1") ? "flex-1 min-w-0" : "w-full min-w-0";
  const textClasses = className
    .replace(/\bflex-1\b/g, "")
    .replace(/\bmin-w-0\b/g, "")
    .trim();

  return (
    <div className={`group relative ${wrapperLayout}`}>
      <div
        ref={textRef}
        title={text}
        onScroll={syncMetrics}
        className={`no-scrollbar overflow-x-auto whitespace-nowrap select-text cursor-text ${textClasses}`}
      >
        {text}
      </div>
      {metrics.overflow && (
        <div
          ref={trackRef}
          onMouseDown={handleTrackMouseDown}
          title="ドラッグまたはクリックで横スクロール"
          className={`absolute left-0 right-0 -bottom-[3px] h-[7px] flex items-end cursor-pointer transition-opacity duration-150 ${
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
