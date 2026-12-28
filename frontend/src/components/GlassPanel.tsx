import React, { useCallback, useEffect, useRef, useState } from "react";
import { useGlassBackdropSync } from "../hooks/useGlassBackdropSync";
import { RevealState } from "../hooks/useStagedReveal";

const REVEAL_DURATION_MS = 380;
const REVEAL_STEP_MS = 95;

export interface RevealBoxProps {
  revealIndex: number;
  revealState: RevealState;
  className?: string;
  style?: React.CSSProperties;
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
  children,
}) => {
  const [done, setDone] = useState(revealState === "done");

  useEffect(() => {
    if (revealState === "done") {
      setDone(true);
      return;
    }
    if (revealState === "active") {
      const safetyMs = REVEAL_DURATION_MS + revealIndex * REVEAL_STEP_MS + 140;
      const timer = window.setTimeout(() => {
        setDone(true);
      }, safetyMs);
      return () => window.clearTimeout(timer);
    }
  }, [revealState, revealIndex]);

  const handleAnimationEnd = useCallback((e: React.AnimationEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      setDone(true);
    }
  }, []);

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
 * Cached-blur glass panel.
 * When `revealIndex` is provided, automatically separates the outer animation layer
 * (`RevealBox`) from the inner static paint layer (`.glass-panel`).
 */
export const GlassPanel: React.FC<GlassPanelProps> = ({
  revealIndex,
  revealState,
  outerClassName = "",
  outerStyle,
  className = "",
  children,
  ...rest
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  useGlassBackdropSync(panelRef, revealState);

  const panelNode = (
    <div
      ref={panelRef}
      className={[
        "glass-panel",
        revealIndex !== undefined && revealState !== undefined ? "w-full h-full" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...rest}
    >
      {children}
    </div>
  );

  if (revealIndex !== undefined && revealState !== undefined) {
    return (
      <RevealBox
        revealIndex={revealIndex}
        revealState={revealState}
        className={outerClassName}
        style={outerStyle}
      >
        {panelNode}
      </RevealBox>
    );
  }

  return panelNode;
};

