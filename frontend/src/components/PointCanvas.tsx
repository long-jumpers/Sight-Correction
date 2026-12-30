import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  DecodedSource,
  getCachedDecodedImage,
  loadAndDecodeImage,
  releaseDecodedImage,
  retainDecodedImage,
} from "../utils/decodedImageCache";

export const POINT_LABELS = ["左下", "右下", "右上", "左上"] as const;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 30.0;
const CRISP_SCALE_THRESHOLD = 2.5;
const LOUPE_SIZE = 152;

export interface QuadValidationResult {
  valid: boolean;
  reason?: "incomplete" | "non_convex" | "clockwise" | "too_small";
}

export function validateQuad(pts: [number, number][]): QuadValidationResult {
  if (pts.length !== 4) return { valid: false, reason: "incomplete" };
  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(pts[i], pts[(i + 1) % 4], pts[(i + 2) % 4]);
    if (Math.abs(c) < 1e-6) return { valid: false, reason: "non_convex" };
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return { valid: false, reason: "non_convex" };
  }

  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % 4];
    area2 += x1 * y2 - x2 * y1;
  }
  const signedArea = area2 * 0.5;
  if (Math.abs(signedArea) < 20.0) return { valid: false, reason: "too_small" };
  if (signedArea > 0) return { valid: false, reason: "clockwise" };
  return { valid: true };
}

export function isQuadValid(pts: [number, number][]): boolean {
  return validateQuad(pts).valid;
}

interface PointCanvasProps {
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  points: [number, number][];
  selectedIndex: number | null;
  loupeEnabled: boolean;
  keyboardDisabled?: boolean;
  onChangePoints: (pts: [number, number][]) => void;
  onSelectIndex: (index: number | null) => void;
  zoomCommandRef?: React.MutableRefObject<((factor: number | "fit" | "1:1") => void) | null>;
  onZoomLabelChange?: (label: string) => void;
}

export const PointCanvas: React.FC<PointCanvasProps> = React.memo(({
  imageUrl,
  imageWidth,
  imageHeight,
  points,
  selectedIndex,
  loupeEnabled,
  keyboardDisabled = false,
  onChangePoints,
  onSelectIndex,
  zoomCommandRef,
  onZoomLabelChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<DecodedSource | null>(null);
  const [imgStatus, setImgStatus] = useState<"loading" | "ready" | "error">(() =>
    imageUrl && getCachedDecodedImage(imageUrl) ? "ready" : "loading"
  );

  const pendingEmitPointsRef = useRef<[number, number][] | null>(null);
  const lastEmittedPointsRef = useRef<[number, number][] | null>(null);
  const emitRafRef = useRef<number | null>(null);

  // Mutable state ref so draw() / scheduleDraw() never recreate or retrigger image loading
  const stateRef = useRef({
    imageWidth,
    imageHeight,
    points,
    selectedIndex,
    loupeEnabled,
    keyboardDisabled,
    imgStatus: "loading" as "loading" | "ready" | "error",
    onZoomLabelChange,
    onChangePoints,
  });
  stateRef.current.imageWidth = imageWidth;
  stateRef.current.imageHeight = imageHeight;
  if (pendingEmitPointsRef.current === null) {
    stateRef.current.points = points;
  }
  stateRef.current.selectedIndex = selectedIndex;
  stateRef.current.loupeEnabled = loupeEnabled;
  stateRef.current.keyboardDisabled = keyboardDisabled;
  stateRef.current.imgStatus = imgStatus;
  stateRef.current.onZoomLabelChange = onZoomLabelChange;
  stateRef.current.onChangePoints = onChangePoints;

  const viewRef = useRef({
    fitScale: 1,
    zoom: 1,
    panX: 0,
    panY: 0,
    width: 800,
    height: 520,
  });

  const dragRef = useRef({
    mode: "none" as "none" | "pan" | "vertex",
    pointerId: -1,
    vertexIndex: -1,
    startClientX: 0,
    startClientY: 0,
    startPanX: 0,
    startPanY: 0,
    moved: false,
  });

  const hoverRef = useRef({ active: false, imgX: 0, imgY: 0 });
  const rafRef = useRef<number | null>(null);

  const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

  const clampPan = useCallback(() => {
    const v = viewRef.current;
    const { imageWidth: iw, imageHeight: ih } = stateRef.current;
    const totalScale = v.fitScale * v.zoom;
    const dispW = iw * totalScale;
    const dispH = ih * totalScale;
    const marginX = Math.max(80, v.width / 2);
    const marginY = Math.max(80, v.height / 2);
    if (dispW <= v.width) {
      v.panX = (v.width - dispW) / 2;
    } else {
      v.panX = Math.max(v.width - dispW - marginX, Math.min(marginX, v.panX));
    }
    if (dispH <= v.height) {
      v.panY = (v.height - dispH) / 2;
    } else {
      v.panY = Math.max(v.height - dispH - marginY, Math.min(marginY, v.panY));
    }
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (!ctx) return;

    const {
      imageWidth: iw,
      imageHeight: ih,
      points: pts,
      selectedIndex: selIdx,
      loupeEnabled: loupe,
      imgStatus: status,
    } = stateRef.current;
    const img = imgRef.current;

    const dpr = window.devicePixelRatio || 1;
    const v = viewRef.current;
    const targetW = Math.max(1, Math.round(v.width * dpr));
    const targetH = Math.max(1, Math.round(v.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = "#16181D";
    ctx.fillRect(0, 0, v.width, v.height);

    if (!img || status !== "ready" || iw <= 0 || ih <= 0) {
      ctx.fillStyle = status === "error" ? "#FCA5A5" : "#CBD5E1";
      ctx.font = '13px "Inter", "Yu Gothic UI", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText(
        status === "error" ? "画像の読み込みに失敗しました" : "画像を読み込み中...",
        v.width / 2,
        v.height / 2
      );
      ctx.restore();
      return;
    }

    const totalScale = v.fitScale * v.zoom;
    const dispW = iw * totalScale;
    const dispH = ih * totalScale;

    ctx.imageSmoothingEnabled = totalScale < CRISP_SCALE_THRESHOLD;
    // 9-arg visible-rect clipping avoids full-image sampling when zoomed in
    const visDx0 = Math.max(0, v.panX);
    const visDy0 = Math.max(0, v.panY);
    const visDx1 = Math.min(v.width, v.panX + dispW);
    const visDy1 = Math.min(v.height, v.panY + dispH);
    if (visDx1 > visDx0 && visDy1 > visDy0) {
      const sx = Math.max(0, (visDx0 - v.panX) / totalScale);
      const sy = Math.max(0, (visDy0 - v.panY) / totalScale);
      const sw = Math.min(iw - sx, (visDx1 - visDx0) / totalScale);
      const sh = Math.min(ih - sy, (visDy1 - visDy0) / totalScale);
      if (sw > 0 && sh > 0) {
        ctx.drawImage(img, sx, sy, sw, sh, visDx0, visDy0, visDx1 - visDx0, visDy1 - visDy0);
      }
    }

    const toScreen = (pt: [number, number]): [number, number] => [
      v.panX + (pt[0] + 0.5) * totalScale,
      v.panY + (pt[1] + 0.5) * totalScale,
    ];

    const screenPts = pts.map(toScreen);
    const quadCheck = pts.length === 4 ? validateQuad(pts) : { valid: true };
    const valid = quadCheck.valid;
    const strokeColor = pts.length === 4 && !valid ? "#EF4444" : "#3B82F6";

    if (screenPts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(screenPts[0][0], screenPts[0][1]);
      for (let i = 1; i < screenPts.length; i++) {
        ctx.lineTo(screenPts[i][0], screenPts[i][1]);
      }
      if (screenPts.length === 4) {
        ctx.closePath();
        ctx.fillStyle = valid ? "rgba(59, 130, 246, 0.16)" : "rgba(239, 68, 68, 0.18)";
        ctx.fill();
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    if (pts.length > 0 && pts.length < 4 && hoverRef.current.active && dragRef.current.mode === "none") {
      const [hx, hy] = toScreen([hoverRef.current.imgX, hoverRef.current.imgY]);
      const last = screenPts[screenPts.length - 1];
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(96, 165, 250, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(last[0], last[1]);
      ctx.lineTo(hx, hy);
      if (pts.length === 3) {
        ctx.lineTo(screenPts[0][0], screenPts[0][1]);
      }
      ctx.stroke();
      ctx.restore();
    }

    screenPts.forEach(([sx, sy], idx) => {
      const isSelected = idx === selIdx;
      ctx.beginPath();
      ctx.arc(sx, sy, isSelected ? 7.5 : 6, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? "#FFFFFF" : strokeColor;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.5 : 2;
      ctx.strokeStyle = isSelected ? "#2563EB" : "#FFFFFF";
      ctx.stroke();

      const tagText = `${idx + 1} ${POINT_LABELS[idx]}`;
      ctx.font = '600 11px "Inter", "Yu Gothic UI", sans-serif';
      const textW = ctx.measureText(tagText).width;
      const boxW = textW + 10;
      const boxH = 18;
      const flipLeft = sx + 10 + boxW > v.width - 6;
      const flipDown = sy - 23 < 6;
      const lx = flipLeft ? Math.max(6, sx - 10 - boxW) : sx + 10;
      const boxY = flipDown ? sy + 10 : sy - 23;
      const ly = boxY + 13;
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.beginPath();
      ctx.roundRect(lx, boxY, boxW, boxH, 4);
      ctx.fill();
      ctx.fillStyle = "#F8FAFC";
      ctx.textAlign = "left";
      ctx.fillText(tagText, lx + 5, ly);
    });

    if (loupe && hoverRef.current.active) {
      const pad = 14;
      const hoverSx = v.panX + (hoverRef.current.imgX + 0.5) * totalScale;
      const hoverSy = v.panY + (hoverRef.current.imgY + 0.5) * totalScale;
      const nearTopRight = hoverSx > v.width - LOUPE_SIZE - 40 && hoverSy < LOUPE_SIZE + 40;
      const lx = nearTopRight ? pad : v.width - LOUPE_SIZE - pad;
      const ly = pad;

      const desiredLoupeScale = totalScale * 4.0;
      const maxSrc = Math.max(3.0, Math.min(iw, ih, 240));
      const srcSize = Math.max(3.0, Math.min(maxSrc, LOUPE_SIZE / Math.max(0.01, desiredLoupeScale)));
      const sx = hoverRef.current.imgX + 0.5 - srcSize / 2;
      const sy = hoverRef.current.imgY + 0.5 - srcSize / 2;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE, 10);
      ctx.clip();

      ctx.fillStyle = "#0F172A";
      ctx.fillRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sx, sy, srcSize, srcSize, lx, ly, LOUPE_SIZE, LOUPE_SIZE);

      if (pts.length > 0) {
        const toLoupe = (pt: [number, number]): [number, number] => [
          lx + ((pt[0] + 0.5 - sx) / srcSize) * LOUPE_SIZE,
          ly + ((pt[1] + 0.5 - sy) / srcSize) * LOUPE_SIZE,
        ];
        const loupePts = pts.map(toLoupe);
        if (loupePts.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(loupePts[0][0], loupePts[0][1]);
          for (let i = 1; i < loupePts.length; i++) {
            ctx.lineTo(loupePts[i][0], loupePts[i][1]);
          }
          if (loupePts.length === 4) {
            ctx.closePath();
          }
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        loupePts.forEach(([lpx, lpy], idx) => {
          const isSelected = idx === selIdx;
          ctx.beginPath();
          ctx.arc(lpx, lpy, isSelected ? 5 : 4, 0, Math.PI * 2);
          ctx.fillStyle = isSelected ? "#FFFFFF" : strokeColor;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = isSelected ? "#2563EB" : "#FFFFFF";
          ctx.stroke();
        });
      }

      const cx = lx + LOUPE_SIZE / 2;
      const cy = ly + LOUPE_SIZE / 2;
      ctx.strokeStyle = "rgba(59, 130, 246, 0.9)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, ly);
      ctx.lineTo(cx, ly + LOUPE_SIZE);
      ctx.moveTo(lx, cy);
      ctx.lineTo(lx + LOUPE_SIZE, cy);
      ctx.stroke();

      // Subtle magnification badge inside loupe
      const effectiveMag = LOUPE_SIZE / srcSize;
      const magLabel = `${effectiveMag >= 10 ? effectiveMag.toFixed(0) : effectiveMag.toFixed(1)}x`;
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fillRect(lx, ly + LOUPE_SIZE - 20, LOUPE_SIZE, 20);
      ctx.fillStyle = "#E2E8F0";
      ctx.font = '600 10px "JetBrains Mono", "Cascadia Mono", monospace';
      ctx.textAlign = "center";
      ctx.fillText(
        `${magLabel} (${hoverRef.current.imgX.toFixed(1)}, ${hoverRef.current.imgY.toFixed(1)})`,
        lx + LOUPE_SIZE / 2,
        ly + LOUPE_SIZE - 6
      );
      ctx.restore();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE, 10);
      ctx.stroke();
    }

    ctx.restore();
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      draw();
    });
  }, [draw]);

  const flushPendingPoints = useCallback(() => {
    if (emitRafRef.current !== null) {
      window.cancelAnimationFrame(emitRafRef.current);
      emitRafRef.current = null;
    }
    const next = pendingEmitPointsRef.current;
    if (next !== null) {
      pendingEmitPointsRef.current = null;
      lastEmittedPointsRef.current = next;
      stateRef.current.onChangePoints(next);
    }
  }, []);

  const scheduleEmitPoints = useCallback((next: [number, number][]) => {
    pendingEmitPointsRef.current = next;
    stateRef.current.points = next;
    if (emitRafRef.current !== null) return;
    emitRafRef.current = window.requestAnimationFrame(() => {
      emitRafRef.current = null;
      const latest = pendingEmitPointsRef.current;
      if (latest !== null) {
        pendingEmitPointsRef.current = null;
        lastEmittedPointsRef.current = latest;
        stateRef.current.onChangePoints(latest);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (emitRafRef.current !== null) {
        window.cancelAnimationFrame(emitRafRef.current);
        emitRafRef.current = null;
      }
    };
  }, []);

  // Redraw without reloading image whenever points/selection/loupe/status change
  useEffect(() => {
    if (points === lastEmittedPointsRef.current) {
      lastEmittedPointsRef.current = null;
      return;
    }
    scheduleDraw();
  }, [points, selectedIndex, loupeEnabled, imgStatus, scheduleDraw]);

  // Load & decode image ONLY when imageUrl changes (caches latest per slot & releases old ImageBitmap)
  useEffect(() => {
    let cancelled = false;

    if (!imageUrl) {
      releaseDecodedImage(imgRef.current);
      imgRef.current = null;
      setImgStatus("loading");
      return;
    }

    const onReady = (decoded: DecodedSource) => {
      if (cancelled) return;
      retainDecodedImage(decoded);
      const prev = imgRef.current;
      imgRef.current = decoded;
      if (prev && prev !== decoded) {
        releaseDecodedImage(prev);
      }
      const v = viewRef.current;
      v.fitScale = Math.min(
        Math.max(0.05, (v.width - 32) / Math.max(1, imageWidth)),
        Math.max(0.05, (v.height - 32) / Math.max(1, imageHeight))
      );
      v.zoom = 1.0;
      clampPan();
      stateRef.current.onZoomLabelChange?.("100%");
      setImgStatus("ready");
      scheduleDraw();
    };

    const cached = getCachedDecodedImage(imageUrl);
    if (cached) {
      onReady(cached);
    } else {
      setImgStatus("loading");
      loadAndDecodeImage(imageUrl)
        .then(onReady)
        .catch(() => {
          if (!cancelled) setImgStatus("error");
        });
    }

    return () => {
      cancelled = true;
      const current = imgRef.current;
      imgRef.current = null;
      releaseDecodedImage(current);
    };
  }, [imageUrl, clampPan, scheduleDraw]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const v = viewRef.current;
      const prevFit = v.fitScale;
      v.width = rect.width;
      v.height = rect.height;
      const { imageWidth: iw, imageHeight: ih } = stateRef.current;
      if (iw > 0 && ih > 0) {
        v.fitScale = Math.min(
          Math.max(0.05, (v.width - 32) / iw),
          Math.max(0.05, (v.height - 32) / ih)
        );
        if (Math.abs(v.zoom - 1.0) < 0.01 && prevFit !== v.fitScale) {
          v.panX = (v.width - iw * v.fitScale) / 2;
          v.panY = (v.height - ih * v.fitScale) / 2;
        }
        clampPan();
      }
      scheduleDraw();
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [clampPan, scheduleDraw]);

  useEffect(() => {
    if (!zoomCommandRef) return;
    zoomCommandRef.current = (target: number | "fit" | "1:1") => {
      const v = viewRef.current;
      const { imageWidth: iw, imageHeight: ih } = stateRef.current;
      if (target === "fit") {
        v.zoom = 1.0;
        v.panX = (v.width - iw * v.fitScale) / 2;
        v.panY = (v.height - ih * v.fitScale) / 2;
        clampPan();
        stateRef.current.onZoomLabelChange?.(`${Math.round(v.zoom * 100)}%`);
        scheduleDraw();
        return;
      }
      const nextZoom =
        target === "1:1" ? clampZoom(1 / Math.max(0.01, v.fitScale)) : clampZoom(target);
      const oldScale = v.fitScale * v.zoom;
      const newScale = v.fitScale * nextZoom;
      const cx = v.width / 2;
      const cy = v.height / 2;
      const imgCx = (cx - v.panX) / oldScale;
      const imgCy = (cy - v.panY) / oldScale;
      v.zoom = nextZoom;
      v.panX = cx - imgCx * newScale;
      v.panY = cy - imgCy * newScale;
      clampPan();
      stateRef.current.onZoomLabelChange?.(`${Math.round(v.zoom * 100)}%`);
      scheduleDraw();
    };
  }, [zoomCommandRef, clampPan, scheduleDraw]);

  const screenOffsetToImage = useCallback((sx: number, sy: number): [number, number] => {
    const v = viewRef.current;
    const { imageWidth: iw, imageHeight: ih } = stateRef.current;
    const totalScale = v.fitScale * v.zoom;
    const maxX = Math.max(0, iw - 1);
    const maxY = Math.max(0, ih - 1);
    return [
      Math.max(0, Math.min(maxX, (sx - v.panX) / totalScale - 0.5)),
      Math.max(0, Math.min(maxY, (sy - v.panY) / totalScale - 0.5)),
    ];
  }, []);

  const findHitVertexAt = (sx: number, sy: number): number => {
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    const pts = stateRef.current.points;
    let bestIdx = -1;
    let bestDist = 16;
    for (let idx = 0; idx < pts.length; idx++) {
      const [px, py] = pts[idx];
      const vx = v.panX + (px + 0.5) * totalScale;
      const vy = v.panY + (py + 0.5) * totalScale;
      const d = Math.hypot(vx - sx, vy - sy);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    }
    return bestIdx;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (stateRef.current.imgStatus !== "ready") return;
      if (e.deltaY === 0) return;

      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= 400;
      dy = Math.max(-240, Math.min(240, dy));

      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const v = viewRef.current;
      const factor = Math.exp(-dy * 0.0022);
      const nextZoom = clampZoom(v.zoom * factor);
      const oldScale = v.fitScale * v.zoom;
      const newScale = v.fitScale * nextZoom;
      const imgX = (sx - v.panX) / oldScale;
      const imgY = (sy - v.panY) / oldScale;
      v.zoom = nextZoom;
      v.panX = sx - imgX * newScale;
      v.panY = sy - imgY * newScale;
      clampPan();

      const [ix, iy] = screenOffsetToImage(sx, sy);
      hoverRef.current = { active: true, imgX: ix, imgY: iy };
      stateRef.current.onZoomLabelChange?.(`${Math.round(v.zoom * 100)}%`);
      scheduleDraw();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [clampPan, scheduleDraw, screenOffsetToImage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const {
        selectedIndex: selIdx,
        points: pts,
        imageWidth: iw,
        imageHeight: ih,
        keyboardDisabled: disabled,
        imgStatus: status,
        onChangePoints: updatePts,
      } = stateRef.current;
      if (disabled || status !== "ready") return;
      if (selIdx === null || selIdx < 0 || selIdx >= pts.length) return;

      const active = document.activeElement;
      if (
        active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }

      const step = e.shiftKey ? 0.1 : 1.0;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -step;
      else if (e.key === "ArrowRight") dx = step;
      else if (e.key === "ArrowUp") dy = -step;
      else if (e.key === "ArrowDown") dy = step;
      else return;

      e.preventDefault();
      const maxX = Math.max(0, iw - 1);
      const maxY = Math.max(0, ih - 1);
      const nx = Math.max(0, Math.min(maxX, pts[selIdx][0] + dx));
      const ny = Math.max(0, Math.min(maxY, pts[selIdx][1] + dy));
      const next = pts.map((p, idx) =>
        idx === selIdx ? ([nx, ny] as [number, number]) : p
      );
      hoverRef.current = { active: true, imgX: nx, imgY: ny };
      updatePts(next);
      scheduleDraw();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [scheduleDraw]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (imgStatus !== "ready") return;
    if (e.button === 1) {
      e.preventDefault();
    }
    canvasRef.current?.focus();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if pointer capture is unsupported
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const v = viewRef.current;
    const hit = e.button === 0 ? findHitVertexAt(sx, sy) : -1;
    if (hit >= 0) {
      onSelectIndex(hit);
      dragRef.current = {
        mode: "vertex",
        pointerId: e.pointerId,
        vertexIndex: hit,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: v.panX,
        startPanY: v.panY,
        moved: false,
      };
    } else {
      dragRef.current = {
        mode: "pan",
        pointerId: e.pointerId,
        vertexIndex: -1,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: v.panX,
        startPanY: v.panY,
        moved: false,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (imgStatus !== "ready") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [ix, iy] = screenOffsetToImage(sx, sy);
    hoverRef.current = { active: true, imgX: ix, imgY: iy };

    const d = dragRef.current;
    if (d.mode !== "none" && d.pointerId === e.pointerId) {
      if (Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) >= 6) {
        d.moved = true;
      }
      if (d.mode === "vertex" && d.vertexIndex >= 0) {
        const currentPts = stateRef.current.points;
        const next = currentPts.map((p, idx) =>
          idx === d.vertexIndex ? ([ix, iy] as [number, number]) : p
        );
        scheduleEmitPoints(next);
        scheduleDraw();
      } else if (d.mode === "pan" && d.moved) {
        const v = viewRef.current;
        v.panX = d.startPanX + (e.clientX - d.startClientX);
        v.panY = d.startPanY + (e.clientY - d.startClientY);
        clampPan();
        scheduleDraw();
      }
    } else if (
      stateRef.current.loupeEnabled ||
      (stateRef.current.points.length > 0 && stateRef.current.points.length < 4)
    ) {
      scheduleDraw();
    }
  };

  const finishPointerDrag = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    flushPendingPoints();
    const d = dragRef.current;
    if (!cancelled && d.mode === "pan" && !d.moved && e.button === 0 && imgStatus === "ready") {
      const rect = e.currentTarget.getBoundingClientRect();
      const [ix, iy] = screenOffsetToImage(e.clientX - rect.left, e.clientY - rect.top);
      const currentPts = stateRef.current.points;
      if (currentPts.length < 4) {
        const next = [...currentPts, [ix, iy] as [number, number]];
        onChangePoints(next);
        onSelectIndex(next.length - 1);
      } else {
        onSelectIndex(null);
      }
    }
    dragRef.current.mode = "none";
    dragRef.current.pointerId = -1;
    scheduleDraw();
  };

  return (
    <div
      ref={containerRef}
      className="w-full h-full relative bg-[#16181D] overflow-hidden rounded-2xl border border-white/60 shadow-inner"
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
        onAuxClick={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointerDrag(e, false)}
        onPointerCancel={(e) => finishPointerDrag(e, true)}
        onPointerLeave={() => {
          if (dragRef.current.mode === "none") {
            hoverRef.current.active = false;
            if (
              stateRef.current.loupeEnabled ||
              (stateRef.current.points.length > 0 && stateRef.current.points.length < 4)
            ) {
              scheduleDraw();
            }
          }
        }}
        className="w-full h-full block outline-none cursor-crosshair touch-none"
      />
    </div>
  );
});
