/**
 * Centralized coordinator for `.glass-panel` / `.glass-bg` backdrop coordinate syncing.
 *
 * - Single ResizeObserver, single window resize / glass-backdrop-updated listener.
 * - Coalesces requests into one animation frame.
 * - Batches ALL layout reads (Measure) before ALL CSS variable writes (Apply).
 * - Walks `offsetParent` chain so CSS `transform` (e.g. reveal `translateY(-8px)`)
 *   does not skew the cached backdrop coordinates.
 */

const registeredElements = new Set<HTMLElement>();
const parentRefCounts = new Map<HTMLElement, number>();
const lastCoords = new WeakMap<HTMLElement, string>();

let sharedObserver: ResizeObserver | null = null;
let listenersAttached = false;
let scheduledRaf = 0;

function getUntransformedOffset(el: HTMLElement): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let cur: HTMLElement | null = el;

  while (cur) {
    left += cur.offsetLeft;
    top += cur.offsetTop;
    const parent = cur.offsetParent as HTMLElement | null;
    if (parent) {
      left += parent.clientLeft - parent.scrollLeft;
      top += parent.clientTop - parent.scrollTop;
    }
    cur = parent;
  }

  return { left, top };
}

function flushSync(): void {
  scheduledRaf = 0;
  if (registeredElements.size === 0) return;

  // Phase 1: Measure all elements together
  const measurements: Array<{ el: HTMLElement; x: number; y: number; key: string }> = [];
  for (const el of registeredElements) {
    if (!el.isConnected) continue;
    const { left, top } = getUntransformedOffset(el);
    const x = -Math.round(left * 10) / 10;
    const y = -Math.round(top * 10) / 10;
    const key = `${x},${y}`;
    if (lastCoords.get(el) !== key) {
      measurements.push({ el, x, y, key });
    }
  }

  // Phase 2: Apply all CSS variable updates together
  for (let i = 0; i < measurements.length; i++) {
    const item = measurements[i];
    item.el.style.setProperty("--glass-bg-x", `${item.x}px`);
    item.el.style.setProperty("--glass-bg-y", `${item.y}px`);
    lastCoords.set(item.el, item.key);
  }
}

export function scheduleGlassBackdropSync(): void {
  if (typeof window === "undefined") return;
  if (scheduledRaf !== 0) return;
  scheduledRaf = window.requestAnimationFrame(flushSync);
}

function ensureListeners(): void {
  if (listenersAttached || typeof window === "undefined") return;
  listenersAttached = true;

  if (typeof ResizeObserver !== "undefined") {
    sharedObserver = new ResizeObserver(() => {
      scheduleGlassBackdropSync();
    });
  }

  window.addEventListener("resize", scheduleGlassBackdropSync, { passive: true });
  window.addEventListener("glass-backdrop-updated", scheduleGlassBackdropSync);
}

function teardownListenersIfEmpty(): void {
  if (registeredElements.size > 0 || !listenersAttached) return;
  listenersAttached = false;

  if (sharedObserver) {
    sharedObserver.disconnect();
    sharedObserver = null;
  }
  parentRefCounts.clear();
  if (scheduledRaf !== 0) {
    window.cancelAnimationFrame(scheduledRaf);
    scheduledRaf = 0;
  }
  window.removeEventListener("resize", scheduleGlassBackdropSync);
  window.removeEventListener("glass-backdrop-updated", scheduleGlassBackdropSync);
}

export function registerGlassBackdropElement(el: HTMLElement): () => void {
  ensureListeners();
  registeredElements.add(el);
  const parent = el.parentElement;
  if (sharedObserver) {
    sharedObserver.observe(el);
    if (parent) {
      const count = parentRefCounts.get(parent) ?? 0;
      parentRefCounts.set(parent, count + 1);
      if (count === 0) {
        sharedObserver.observe(parent);
      }
    }
  }
  scheduleGlassBackdropSync();

  return () => {
    registeredElements.delete(el);
    lastCoords.delete(el);
    if (sharedObserver) {
      sharedObserver.unobserve(el);
      if (parent) {
        const nextCount = (parentRefCounts.get(parent) ?? 1) - 1;
        if (nextCount <= 0) {
          parentRefCounts.delete(parent);
          sharedObserver.unobserve(parent);
        } else {
          parentRefCounts.set(parent, nextCount);
        }
      }
    }
    teardownListenersIfEmpty();
  };
}
