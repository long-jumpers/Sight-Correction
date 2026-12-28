import { useLayoutEffect, RefObject } from "react";
import {
  registerGlassBackdropElement,
  scheduleGlassBackdropSync,
} from "../utils/glassBackdropSync";

/**
 * Registers an element with the centralized glass backdrop coordinate coordinator.
 * No per-panel ResizeObserver or window listeners are created.
 */
export function useGlassBackdropSync(
  ref: RefObject<HTMLElement | null>,
  syncKey?: unknown
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerGlassBackdropElement(el);
  }, [ref]);

  useLayoutEffect(() => {
    if (syncKey === undefined) return;
    scheduleGlassBackdropSync();
  }, [syncKey]);
}
