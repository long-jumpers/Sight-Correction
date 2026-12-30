import { useEffect, useState } from "react";

export type RevealState = "pending" | "active" | "done";

/**
 * Stages page mount and animation start across `frames` animation frames (default: 2)
 * so React DOM creation, layout, and layer promotion complete before `box-reveal` begins.
 * When `active` flips back to `true` on kept-alive tabs, replays the reveal animation cleanly.
 */
export function useStagedReveal(frames: 1 | 2 = 2, active = true): RevealState {
  const prefersReduced = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const [state, setState] = useState<RevealState>(() => (prefersReduced() ? "done" : "pending"));

  useEffect(() => {
    if (prefersReduced()) {
      setState("done");
      return;
    }
    if (!active) {
      setState("pending");
      return;
    }
    setState("pending");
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
  }, [active, frames]);

  return state;
}
