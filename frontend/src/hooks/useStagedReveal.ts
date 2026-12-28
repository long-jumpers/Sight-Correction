import { useEffect, useState } from "react";

export type RevealState = "pending" | "active" | "done";

/**
 * Stages page mount and animation start across `frames` animation frames (default: 2)
 * so React DOM creation, layout, and `will-change` layer promotion complete before
 * the CSS `box-reveal` clock begins at t = 0.
 */
export function useStagedReveal(frames: 1 | 2 = 2): RevealState {
  const [state, setState] = useState<RevealState>(() => {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return "done";
    }
    return "pending";
  });

  useEffect(() => {
    if (state !== "pending") return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      if (frames === 1) {
        setState("active");
        return;
      }
      raf2 = window.requestAnimationFrame(() => {
        setState("active");
      });
    });
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [state, frames]);

  return state;
}
