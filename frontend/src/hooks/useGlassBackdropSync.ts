import { useLayoutEffect, RefObject } from "react";

/**
 * Syncs an element's viewport offset into CSS variables (`--glass-bg-x`, `--glass-bg-y`)
 * so `.glass-panel` can sample the exact region of the cached blurred backdrop image
 * without relying on `background-attachment: fixed` (which breaks under ancestor transforms).
 */
export function useGlassBackdropSync(
  ref: RefObject<HTMLElement | null>,
  syncKey?: unknown
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = () => {
      const node = ref.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      node.style.setProperty("--glass-bg-x", `${-rect.left}px`);
      node.style.setProperty("--glass-bg-y", `${-rect.top}px`);
    };

    update();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(update);
      ro.observe(el);
      if (el.parentElement) {
        ro.observe(el.parentElement);
      }
    }

    const onUpdated = () => update();
    window.addEventListener("resize", onUpdated, { passive: true });
    window.addEventListener("glass-backdrop-updated", onUpdated);

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onUpdated);
      window.removeEventListener("glass-backdrop-updated", onUpdated);
    };
  }, [ref, syncKey]);
}

