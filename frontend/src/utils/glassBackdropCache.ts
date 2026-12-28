/**
 * Pre-renders the fixed pastel gradient + 3 blurred light orbs + panel blur(14px)
 * into a single cached offscreen canvas image so `.glass-panel` surfaces can sample
 * it via CSS background positioning instead of running per-panel `backdrop-filter`.
 */

const BLUR_SCALE = 0.25; // Low-frequency pastel gradient: 1/4 res uses 1/16 memory & CPU
const ORB_BLUR_PX = 64; // Tailwind `blur-3xl`
const PANEL_BLUR_PX = 14; // `.glass-panel` `backdrop-filter: blur(14px)`
const COMBINED_BLUR_PX = Math.hypot(ORB_BLUR_PX, PANEL_BLUR_PX); // ~65.5px

let currentObjectUrl: string | null = null;
let initialized = false;
let resizeTimer: number | null = null;
let lastWidth = 0;
let lastHeight = 0;

function drawOrb(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  scale: number
): void {
  const r = (size * scale) / 2;
  const cx = x * scale + r;
  const cy = y * scale + r;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
}

function renderGlassBackdrop(width: number, height: number): void {
  if (typeof document === "undefined" || width <= 0 || height <= 0) return;

  const cw = Math.max(1, Math.round(width * BLUR_SCALE));
  const ch = Math.max(1, Math.round(height * BLUR_SCALE));

  // Layer 1: base linear gradient (matches html/body/#root in index.css)
  const outCanvas = document.createElement("canvas");
  outCanvas.width = cw;
  outCanvas.height = ch;
  const outCtx = outCanvas.getContext("2d");
  if (!outCtx) return;

  // CSS `linear-gradient(135deg, ...)` goes from top-left to bottom-right
  const angleRad = (135 * Math.PI) / 180;
  const sinA = Math.sin(angleRad);
  const cosA = -Math.cos(angleRad);
  const halfLen = (Math.abs(cw * sinA) + Math.abs(ch * cosA)) / 2;
  const cx = cw / 2;
  const cy = ch / 2;
  const grad = outCtx.createLinearGradient(
    cx - sinA * halfLen,
    cy - cosA * halfLen,
    cx + sinA * halfLen,
    cy + cosA * halfLen
  );
  grad.addColorStop(0, "#e0e7ff");
  grad.addColorStop(0.38, "#dbeafe");
  grad.addColorStop(0.72, "#ede9fe");
  grad.addColorStop(1, "#fce7f3");
  outCtx.fillStyle = grad;
  outCtx.fillRect(0, 0, cw, ch);

  // Layer 2: 3 fixed pastel orbs matching App.tsx
  // - -top-24 (-96px) -left-20 (-80px) w-[440px] h-[440px] bg-sky-300/45
  // - top-1/3 right-[-80px] w-[480px] h-[480px] bg-indigo-300/40
  // - -bottom-28 (-112px) left-1/3 w-[420px] h-[420px] bg-pink-200/45
  const blurRadius = COMBINED_BLUR_PX * BLUR_SCALE;
  outCtx.save();
  if ("filter" in outCtx) {
    outCtx.filter = `blur(${blurRadius.toFixed(2)}px)`;
  }

  // Tailwind v3 palette colors:
  // sky-300: #7dd3fc (125, 211, 252), 0.45
  // indigo-300: #a5b4fc (165, 180, 252), 0.40
  // pink-200: #fbcfe8 (251, 207, 232), 0.45
  drawOrb(outCtx, -80, -96, 440, "rgba(125, 211, 252, 0.45)", BLUR_SCALE);
  drawOrb(outCtx, width + 80 - 480, height / 3, 480, "rgba(165, 180, 252, 0.40)", BLUR_SCALE);
  drawOrb(outCtx, width / 3, height + 112 - 420, 420, "rgba(251, 207, 232, 0.45)", BLUR_SCALE);
  outCtx.restore();

  const applyVars = (url: string, revokePrev: boolean) => {
    const root = document.documentElement;
    root.style.setProperty("--glass-bg-image", `url("${url}")`);
    root.style.setProperty("--glass-bg-w", `${width}px`);
    root.style.setProperty("--glass-bg-h", `${height}px`);
    root.classList.add("has-glass-bg-cache");

    if (revokePrev && currentObjectUrl && currentObjectUrl !== url) {
      URL.revokeObjectURL(currentObjectUrl);
    }
    currentObjectUrl = revokePrev ? url : null;
  };

  // Synchronous data URL guarantees first paint has the cached texture with zero flicker
  try {
    const dataUrl = outCanvas.toDataURL("image/png");
    applyVars(dataUrl, false);
  } catch {
    if (typeof outCanvas.toBlob === "function") {
      outCanvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        applyVars(url, true);
      }, "image/png");
    }
  }
}

export function initGlassBackdropCache(): () => void {
  if (typeof window === "undefined") return () => {};

  const update = (force = false) => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (!force && w === lastWidth && h === lastHeight) return;
    lastWidth = w;
    lastHeight = h;
    renderGlassBackdrop(w, h);
  };

  if (!initialized) {
    initialized = true;
    update(true);
  } else {
    update(false);
  }

  const onResize = () => {
    if (resizeTimer !== null) {
      window.clearTimeout(resizeTimer);
    }
    resizeTimer = window.setTimeout(() => {
      resizeTimer = null;
      update(false);
      window.dispatchEvent(new CustomEvent("glass-backdrop-updated"));
    }, 120);
  };

  window.addEventListener("resize", onResize, { passive: true });
  return () => {
    window.removeEventListener("resize", onResize);
    if (resizeTimer !== null) {
      window.clearTimeout(resizeTimer);
      resizeTimer = null;
    }
  };
}

