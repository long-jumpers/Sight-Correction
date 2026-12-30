import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  DecodedSource,
  getCachedDecodedImage,
  loadAndDecodeImage,
  preloadDecodedImage,
  releaseDecodedImage,
  retainDecodedImage,
} from "../utils/decodedImageCache";

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 30.0;
const CRISP_SCALE_THRESHOLD = 2.5;
const LOUPE_SIZE = 152;

export interface MeasureSegment {
  id: number;
  number: number;
  p1: [number, number];
  p2: [number, number];
}

export interface MeasureSelection {
  segmentId: number;
  pointIndex: 0 | 1 | null;
}

interface MeasureCanvasProps {
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  mmPerPx: number;
  segments: MeasureSegment[];
  draftStart: [number, number] | null;
  selected: MeasureSelection | null;
  loupeEnabled: boolean;
  onSetDraftStart: (pt: [number, number] | null) => void;
  onCompleteSegment: (p1: [number, number], p2: [number, number]) => void;
  onUpdateVertex: (segmentId: number, pointIndex: 0 | 1, pt: [number, number]) => void;
  onSelect: (sel: MeasureSelection | null) => void;
  zoomCommandRef?: React.MutableRefObject<((factor: number | "fit") => void) | null>;
  onZoomLabelChange?: (label: string) => void;
}

export function preloadMeasureImage(url: string): void {
  preloadDecodedImage(url);
}

function forEachOrderedSegment(
  segs: MeasureSegment[],
  sel: MeasureSelection | null,
  fn: (seg: MeasureSegment, isSelected: boolean) => void
): void {
  let selectedSeg: MeasureSegment | null = null;
  const selId = sel?.segmentId;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (selId !== undefined && seg.id === selId) {
      selectedSeg = seg;
    } else {
      fn(seg, false);
    }
  }
  if (selectedSeg !== null) {
    fn(selectedSeg, true);
  }
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export const MeasureCanvas: React.FC<MeasureCanvasProps> = React.memo(({
  imageUrl,
  imageWidth,
  imageHeight,
  mmPerPx,
  segments,
  draftStart,
  selected,
  loupeEnabled,
  onSetDraftStart,
  onCompleteSegment,
  onUpdateVertex,
  onSelect,
  zoomCommandRef,
  onZoomLabelChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<DecodedSource | null>(null);
  const [imgStatus, setImgStatus] = useState<"loading" | "ready" | "error">(() =>
    imageUrl && getCachedDecodedImage(imageUrl) ? "ready" : "loading"
  );

  const pendingDraftRef = useRef<[number, number] | null>(null);
  const pendingVertexRef = useRef<{ segmentId: number; pointIndex: 0 | 1; pt: [number, number] } | null>(null);
  const emitRafRef = useRef<number | null>(null);

  // Mutable state ref so draw() / scheduleDraw() never recreate or retrigger image loading
  const stateRef = useRef({
    imageWidth,
    imageHeight,
    mmPerPx,
    segments,
    draftStart,
    selected,
    loupeEnabled,
    imgStatus: "loading" as "loading" | "ready" | "error",
    onZoomLabelChange,
    onSetDraftStart,
    onCompleteSegment,
    onUpdateVertex,
    onSelect,
  });
  stateRef.current.imageWidth = imageWidth;
  stateRef.current.imageHeight = imageHeight;
  stateRef.current.mmPerPx = mmPerPx;
  if (pendingVertexRef.current === null) {
    stateRef.current.segments = segments;
  }
  if (pendingDraftRef.current === null) {
    stateRef.current.draftStart = draftStart;
  }
  stateRef.current.selected = selected;
  stateRef.current.loupeEnabled = loupeEnabled;
  stateRef.current.imgStatus = imgStatus;
  stateRef.current.onZoomLabelChange = onZoomLabelChange;
  stateRef.current.onSetDraftStart = onSetDraftStart;
  stateRef.current.onCompleteSegment = onCompleteSegment;
  stateRef.current.onUpdateVertex = onUpdateVertex;
  stateRef.current.onSelect = onSelect;

  const viewRef = useRef({
    fitScale: 1,
    zoom: 1,
    panX: 0,
    panY: 0,
    width: 800,
    height: 520,
  });

  const dragRef = useRef({
    mode: "none" as "none" | "pan" | "vertex" | "draft",
    pointerId: -1,
    vertexSegmentId: -1,
    vertexIndex: 0 as 0 | 1,
    hitSegmentId: null as number | null,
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
      mmPerPx: scaleMm,
      segments: segs,
      draftStart: draft,
      selected: sel,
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

    // Draw non-selected segments first, then the selected segment on top
    forEachOrderedSegment(segs, sel, (seg, isSegSelected) => {
      const [x1, y1] = toScreen(seg.p1);
      const [x2, y2] = toScreen(seg.p2);

      ctx.save();
      ctx.globalAlpha = isSegSelected ? 1.0 : 0.65;
      ctx.lineCap = "round";

      // Blue outline + white fill line
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = "#2563EB";
      ctx.lineWidth = isSegSelected ? 5.5 : 4.0;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = isSegSelected ? 2.5 : 1.8;
      ctx.stroke();

      // Vertices (white fill + blue outline, NO A/B labels)
      const screenPts: [number, number][] = [
        [x1, y1],
        [x2, y2],
      ];
      screenPts.forEach(([sx, sy], idx) => {
        const isPtSelected = isSegSelected && sel?.pointIndex === idx;
        ctx.beginPath();
        ctx.arc(sx, sy, isPtSelected ? 7.5 : isSegSelected ? 6 : 5, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.lineWidth = isPtSelected ? 2.5 : isSegSelected ? 2 : 1.8;
        ctx.strokeStyle = "#2563EB";
        ctx.stroke();
      });

      // Distance badge (#N X.XXX m) at midpoint
      const distM = (Math.hypot(seg.p2[0] - seg.p1[0], seg.p2[1] - seg.p1[1]) * scaleMm) / 1000.0;
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const tag = `#${seg.number} ${distM.toFixed(3)} m`;
      ctx.font = isSegSelected
        ? '600 12px "JetBrains Mono", "Cascadia Mono", monospace'
        : '600 11px "JetBrains Mono", "Cascadia Mono", monospace';
      const padX = isSegSelected ? 14 : 12;
      const boxH = isSegSelected ? 22 : 20;
      const tw = ctx.measureText(tag).width + padX;
      ctx.fillStyle = isSegSelected ? "rgba(15, 23, 42, 0.92)" : "rgba(15, 23, 42, 0.8)";
      ctx.beginPath();
      ctx.roundRect(midX - tw / 2, midY - boxH - 4, tw, boxH, 6);
      ctx.fill();
      ctx.strokeStyle = "#3B82F6";
      ctx.lineWidth = isSegSelected ? 1.5 : 1;
      ctx.stroke();
      ctx.fillStyle = "#F8FAFC";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, midX, midY - boxH / 2 - 4);

      ctx.restore();
    });

    // Draft start point & dashed preview line
    if (draft !== null) {
      const [dx, dy] = toScreen(draft);
      if (hoverRef.current.active && dragRef.current.mode === "none") {
        const [hx, hy] = toScreen([hoverRef.current.imgX, hoverRef.current.imgY]);
        ctx.save();
        ctx.setLineDash([6, 5]);
        ctx.lineCap = "round";

        ctx.beginPath();
        ctx.moveTo(dx, dy);
        ctx.lineTo(hx, hy);
        ctx.strokeStyle = "#2563EB";
        ctx.lineWidth = 3.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(dx, dy);
        ctx.lineTo(hx, hy);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      ctx.beginPath();
      ctx.arc(dx, dy, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#2563EB";
      ctx.stroke();
    }

    // Fixed-corner loupe
    if (loupe && hoverRef.current.active) {
      const pad = 14;
      const hoverSx = v.panX + (hoverRef.current.imgX + 0.5) * totalScale;
      const hoverSy = v.panY + (hoverRef.current.imgY + 0.5) * totalScale;
      const nearTopRight = hoverSx > v.width - LOUPE_SIZE - 40 && hoverSy < LOUPE_SIZE + 40;
      const lx = nearTopRight ? pad : v.width - LOUPE_SIZE - pad;
      const ly = pad;

      const desiredLoupeScale = totalScale * 4.0;
      const maxSrc = Math.max(3.0, Math.min(iw, ih, 240));
      const srcSize = Math.max(
        3.0,
        Math.min(maxSrc, LOUPE_SIZE / Math.max(0.01, desiredLoupeScale))
      );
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

      const toLoupe = (pt: [number, number]): [number, number] => [
        lx + ((pt[0] + 0.5 - sx) / srcSize) * LOUPE_SIZE,
        ly + ((pt[1] + 0.5 - sy) / srcSize) * LOUPE_SIZE,
      ];

      forEachOrderedSegment(segs, sel, (seg, isSegSelected) => {
        const [lx1, ly1] = toLoupe(seg.p1);
        const [lx2, ly2] = toLoupe(seg.p2);

        ctx.save();
        ctx.globalAlpha = isSegSelected ? 1.0 : 0.7;
        ctx.lineCap = "round";

        ctx.beginPath();
        ctx.moveTo(lx1, ly1);
        ctx.lineTo(lx2, ly2);
        ctx.strokeStyle = "#2563EB";
        ctx.lineWidth = isSegSelected ? 3.5 : 2.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(lx1, ly1);
        ctx.lineTo(lx2, ly2);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = isSegSelected ? 1.5 : 1.0;
        ctx.stroke();

        (
          [
            [lx1, ly1],
            [lx2, ly2],
          ] as [number, number][]
        ).forEach(([lpx, lpy], idx) => {
          const isPtSelected = isSegSelected && sel?.pointIndex === idx;
          ctx.beginPath();
          ctx.arc(lpx, lpy, isPtSelected ? 5 : 4, 0, Math.PI * 2);
          ctx.fillStyle = "#FFFFFF";
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = "#2563EB";
          ctx.stroke();
        });
        ctx.restore();
      });

      if (draft !== null) {
        const [ldx, ldy] = toLoupe(draft);
        ctx.beginPath();
        ctx.arc(ldx, ldy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#2563EB";
        ctx.stroke();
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

      const effectiveMag = LOUPE_SIZE / srcSize;
      const magLabel = `${effectiveMag >= 10 ? effectiveMag.toFixed(0) : effectiveMag.toFixed(1)}x`;
      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.fillRect(lx, ly + LOUPE_SIZE - 20, LOUPE_SIZE, 20);
      ctx.fillStyle = "#E2E8F0";
      ctx.font = '600 10px "JetBrains Mono", "Cascadia Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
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

  const flushPendingEmit = useCallback(() => {
    if (emitRafRef.current !== null) {
      window.cancelAnimationFrame(emitRafRef.current);
      emitRafRef.current = null;
    }
    const draft = pendingDraftRef.current;
    if (draft !== null) {
      pendingDraftRef.current = null;
      stateRef.current.onSetDraftStart(draft);
    }
    const vertex = pendingVertexRef.current;
    if (vertex !== null) {
      pendingVertexRef.current = null;
      stateRef.current.onUpdateVertex(vertex.segmentId, vertex.pointIndex, vertex.pt);
    }
  }, []);

  const scheduleEmit = useCallback(() => {
    if (emitRafRef.current !== null) return;
    emitRafRef.current = window.requestAnimationFrame(() => {
      emitRafRef.current = null;
      const draft = pendingDraftRef.current;
      if (draft !== null) {
        pendingDraftRef.current = null;
        stateRef.current.onSetDraftStart(draft);
      }
      const vertex = pendingVertexRef.current;
      if (vertex !== null) {
        pendingVertexRef.current = null;
        stateRef.current.onUpdateVertex(vertex.segmentId, vertex.pointIndex, vertex.pt);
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

  // Redraw without reloading image whenever segments/draft/selection/loupe/status change
  useEffect(() => {
    scheduleDraw();
  }, [segments, draftStart, selected, loupeEnabled, imgStatus, scheduleDraw]);

  // Load & decode image ONLY when imageUrl changes (uses pre-decoded cache & ref-counted release)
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
      releaseDecodedImage(imgRef.current);
      imgRef.current = null;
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
    zoomCommandRef.current = (target: number | "fit") => {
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
      const nextZoom = clampZoom(target);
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

  const findHitVertexAt = (sx: number, sy: number): { segmentId: number; pointIndex: 0 | 1 } | null => {
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    const { segments: segs, selected: sel } = stateRef.current;
    const selId = sel?.segmentId;

    let best: { segmentId: number; pointIndex: 0 | 1 } | null = null;
    let bestDist = 14;
    let bestIsSelected = false;

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const isSelected = selId !== undefined && seg.id === selId;
      const pts: [number, number][] = [seg.p1, seg.p2];
      for (const idx of [0, 1] as const) {
        const vx = v.panX + (pts[idx][0] + 0.5) * totalScale;
        const vy = v.panY + (pts[idx][1] + 0.5) * totalScale;
        const d = Math.hypot(vx - sx, vy - sy);
        if (d <= 14 && (d < bestDist - 0.01 || (isSelected && !bestIsSelected && d <= bestDist + 0.01))) {
          bestDist = d;
          best = { segmentId: seg.id, pointIndex: idx };
          bestIsSelected = isSelected;
        }
      }
    }
    return best;
  };

  const isHitDraftAt = (sx: number, sy: number): boolean => {
    const draft = stateRef.current.draftStart;
    if (!draft) return false;
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    const dx = v.panX + (draft[0] + 0.5) * totalScale;
    const dy = v.panY + (draft[1] + 0.5) * totalScale;
    return Math.hypot(dx - sx, dy - sy) <= 14;
  };

  const findHitSegmentAt = (sx: number, sy: number): number | null => {
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    const { segments: segs } = stateRef.current;

    let bestId: number | null = null;
    let bestDist = 8;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const x1 = v.panX + (seg.p1[0] + 0.5) * totalScale;
      const y1 = v.panY + (seg.p1[1] + 0.5) * totalScale;
      const x2 = v.panX + (seg.p2[0] + 0.5) * totalScale;
      const y2 = v.panY + (seg.p2[1] + 0.5) * totalScale;
      const d = distToSegment(sx, sy, x1, y1, x2, y2);
      if (d <= bestDist) {
        bestDist = d;
        bestId = seg.id;
      }
    }
    return bestId;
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
        selected: sel,
        segments: segs,
        imageWidth: iw,
        imageHeight: ih,
        imgStatus: status,
        onUpdateVertex: updateVertex,
      } = stateRef.current;
      if (status !== "ready" || !sel || sel.pointIndex === null) return;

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

      const targetSeg = segs.find((s) => s.id === sel.segmentId);
      if (!targetSeg) return;

      const step = e.shiftKey ? 0.1 : 1.0;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -step;
      else if (e.key === "ArrowRight") dx = step;
      else if (e.key === "ArrowUp") dy = -step;
      else if (e.key === "ArrowDown") dy = step;
      else return;

      e.preventDefault();
      const pt = sel.pointIndex === 0 ? targetSeg.p1 : targetSeg.p2;
      const maxX = Math.max(0, iw - 1);
      const maxY = Math.max(0, ih - 1);
      const nx = Math.max(0, Math.min(maxX, pt[0] + dx));
      const ny = Math.max(0, Math.min(maxY, pt[1] + dy));
      hoverRef.current = { active: true, imgX: nx, imgY: ny };
      updateVertex(sel.segmentId, sel.pointIndex, [nx, ny]);
      scheduleDraw();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [scheduleDraw]);

  const updateIdleCursorAt = (sx: number, sy: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isGrabbable =
      isHitDraftAt(sx, sy) ||
      findHitVertexAt(sx, sy) !== null ||
      (stateRef.current.draftStart === null && findHitSegmentAt(sx, sy) !== null);
    canvas.style.cursor = isGrabbable ? "grab" : "crosshair";
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (imgStatus !== "ready") return;
    if (e.button === 1) {
      e.preventDefault();
    }
    canvasRef.current?.focus();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const v = viewRef.current;
    if (e.button === 0 && isHitDraftAt(sx, sy)) {
      e.currentTarget.style.cursor = "grabbing";
      dragRef.current = {
        mode: "draft",
        pointerId: e.pointerId,
        vertexSegmentId: -1,
        vertexIndex: 0,
        hitSegmentId: null,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: v.panX,
        startPanY: v.panY,
        moved: false,
      };
      return;
    }
    const hitVertex = e.button === 0 ? findHitVertexAt(sx, sy) : null;
    if (hitVertex) {
      e.currentTarget.style.cursor = "grabbing";
      onSelect(hitVertex);
      dragRef.current = {
        mode: "vertex",
        pointerId: e.pointerId,
        vertexSegmentId: hitVertex.segmentId,
        vertexIndex: hitVertex.pointIndex,
        hitSegmentId: null,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: v.panX,
        startPanY: v.panY,
        moved: false,
      };
    } else {
      const hitSegId =
        e.button === 0 && stateRef.current.draftStart === null
          ? findHitSegmentAt(sx, sy)
          : null;
      dragRef.current = {
        mode: "pan",
        pointerId: e.pointerId,
        vertexSegmentId: -1,
        vertexIndex: 0,
        hitSegmentId: hitSegId,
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
      if (d.mode === "draft") {
        e.currentTarget.style.cursor = "grabbing";
        const pt: [number, number] = [ix, iy];
        stateRef.current.draftStart = pt;
        pendingDraftRef.current = pt;
        scheduleEmit();
        scheduleDraw();
      } else if (d.mode === "vertex" && d.vertexSegmentId >= 0) {
        e.currentTarget.style.cursor = "grabbing";
        const pt: [number, number] = [ix, iy];
        stateRef.current.segments = stateRef.current.segments.map((seg) => {
          if (seg.id !== d.vertexSegmentId) return seg;
          return d.vertexIndex === 0 ? { ...seg, p1: pt } : { ...seg, p2: pt };
        });
        pendingVertexRef.current = {
          segmentId: d.vertexSegmentId,
          pointIndex: d.vertexIndex,
          pt,
        };
        scheduleEmit();
        scheduleDraw();
      } else if (d.mode === "pan" && d.moved) {
        e.currentTarget.style.cursor = "grabbing";
        const v = viewRef.current;
        v.panX = d.startPanX + (e.clientX - d.startClientX);
        v.panY = d.startPanY + (e.clientY - d.startClientY);
        clampPan();
        scheduleDraw();
      }
    } else if (d.mode === "none") {
      updateIdleCursorAt(sx, sy);
      if (stateRef.current.loupeEnabled || stateRef.current.draftStart !== null) {
        scheduleDraw();
      }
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
    flushPendingEmit();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const d = dragRef.current;
    if (!cancelled && d.mode === "pan" && !d.moved && imgStatus === "ready") {
      if (e.button === 2 && stateRef.current.draftStart !== null) {
        onSetDraftStart(null);
      } else if (e.button === 0) {
        const [ix, iy] = screenOffsetToImage(sx, sy);
        if (stateRef.current.draftStart !== null) {
          onCompleteSegment(stateRef.current.draftStart, [ix, iy]);
        } else if (d.hitSegmentId !== null) {
          onSelect({ segmentId: d.hitSegmentId, pointIndex: null });
        } else {
          onSetDraftStart([ix, iy]);
        }
      }
    }
    dragRef.current.mode = "none";
    dragRef.current.pointerId = -1;
    dragRef.current.hitSegmentId = null;
    updateIdleCursorAt(sx, sy);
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
        onPointerLeave={(e) => {
          if (dragRef.current.mode === "none") {
            hoverRef.current.active = false;
            e.currentTarget.style.cursor = "crosshair";
            if (stateRef.current.loupeEnabled || stateRef.current.draftStart !== null) {
              scheduleDraw();
            }
          }
        }}
        className="w-full h-full block outline-none cursor-crosshair touch-none"
      />
    </div>
  );
});
