import React, { useCallback, useEffect, useRef, useState } from "react";
import { useGlassBackdropSync } from "../hooks/useGlassBackdropSync";
import { RevealState } from "../hooks/useStagedReveal";
import { scheduleGlassBackdropSync } from "../utils/glassBackdropSync";

const REVEAL_DURATION_MS = 380;
const REVEAL_STEP_MS = 95;

export interface RevealBoxProps {
  revealIndex: number;
  revealState: RevealState;
  className?: string;
  style?: React.CSSProperties;
  onRevealDone?: () => void;
  children: React.ReactNode;
}

/**
 * Outer animation-only layer that owns `clip-path`, `transform`, `opacity`,
 * and temporary `will-change` during the reveal transition.
 * Removes `will-change` once `animationend` fires (with a safety timer fallback).
 */
export const RevealBox: React.FC<RevealBoxProps> = ({
  revealIndex,
  revealState,
  className = "",
  style,
  onRevealDone,
  children,
}) => {
  const [done, setDone] = useState(revealState === "done");
  const doneNotifiedRef = useRef(false);

  const markDone = useCallback(() => {
    setDone(true);
    if (!doneNotifiedRef.current) {
      doneNotifiedRef.current = true;
      onRevealDone?.();
    }
  }, [onRevealDone]);

  useEffect(() => {
    if (revealState === "pending") {
      doneNotifiedRef.current = false;
      setDone(false);
      return;
    }
    if (revealState === "done") {
      markDone();
      return;
    }
    if (revealState === "active") {
      const safetyMs = REVEAL_DURATION_MS + revealIndex * REVEAL_STEP_MS + 140;
      const timer = window.setTimeout(markDone, safetyMs);
      return () => window.clearTimeout(timer);
    }
  }, [revealState, revealIndex, markDone]);

  const handleAnimationEnd = useCallback(
    (e: React.AnimationEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget) {
        markDone();
      }
    },
    [markDone]
  );

  const effectiveState: RevealState = done ? "done" : revealState;

  return (
    <div
      data-reveal-state={effectiveState}
      onAnimationEnd={handleAnimationEnd}
      style={{ "--reveal-index": revealIndex, ...style } as React.CSSProperties}
      className={[
        "reveal-shell",
        effectiveState === "active" ? "is-revealing animate-box-reveal" : "",
        effectiveState === "pending" ? "is-reveal-pending" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>
  );
};

export interface GlassPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  revealIndex?: number;
  revealState?: RevealState;
  outerClassName?: string;
  outerStyle?: React.CSSProperties;
}

/**
 * Two-layer cached-blur glass panel:
 * - `.glass-bg` (parent): non-scrolling blurred backdrop image + box-shadow
 * - `.glass-surface` (child): translucent white fill, hover/drag/warning tints, border, UI
 *
 * When `revealIndex` is provided, wraps both in `RevealBox` so animation properties
 * stay strictly separated from panel paint layers.
 */
export const GlassPanel: React.FC<GlassPanelProps> = React.memo(({
  revealIndex,
  revealState,
  outerClassName = "",
  outerStyle,
  className = "",
  children,
  ...rest
}) => {
  const bgRef = useRef<HTMLDivElement | null>(null);
  useGlassBackdropSync(bgRef, revealState);

  const handleRevealDone = useCallback(() => {
    scheduleGlassBackdropSync();
  }, []);

  const isAnimated = revealIndex !== undefined && revealState !== undefined;
  const surfaceNode = (
    <div
      className={[
        "glass-surface",
        isAnimated ? "w-full h-full" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...rest}
    >
      {children}
    </div>
  );

  const bgNode = (
    <div
      ref={bgRef}
      className={[
        "glass-bg rounded-2xl overflow-hidden",
        isAnimated ? "w-full h-full" : outerClassName,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ contain: "layout style paint", ...(isAnimated ? undefined : outerStyle) }}
    >
      {surfaceNode}
    </div>
  );

  if (isAnimated) {
    return (
      <RevealBox
        revealIndex={revealIndex}
        revealState={revealState}
        className={outerClassName}
        style={outerStyle}
        onRevealDone={handleRevealDone}
      >
        {bgNode}
      </RevealBox>
    );
  }

  return bgNode;
});
