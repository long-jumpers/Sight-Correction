import React, { useCallback, useEffect, useRef, useState } from "react";

export const POINT_LABELS = ["左下", "右下", "右上", "左上"] as const;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 30.0;
const CRISP_SCALE_THRESHOLD = 2.5;
const LOUPE_SIZE = 152;
const LOUPE_RADIUS = 16;

export function isQuadValid(pts: [number, number][]): boolean {
  if (pts.length !== 4) return false;
  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(pts[i], pts[(i + 1) % 4], pts[(i + 2) % 4]);
    if (Math.abs(c) < 1e-6) return false;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }

  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % 4];
    area2 += x1 * y2 - x2 * y1;
  }
  return Math.abs(area2) * 0.5 >= 20.0;
}

interface PointCanvasProps {
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  points: [number, number][];
  selectedIndex: number | null;
  loupeEnabled: boolean;
  onChangePoints: (pts: [number, number][]) => void;
  onSelectIndex: (index: number | null) => void;
  zoomCommandRef?: React.MutableRefObject<((factor: number | "fit") => void) | null>;
  onZoomLabelChange?: (label: string) => void;
}

export const PointCanvas: React.FC<PointCanvasProps> = ({
  imageUrl,
  imageWidth,
  imageHeight,
  points,
  selectedIndex,
  loupeEnabled,
  onChangePoints,
  onSelectIndex,
  zoomCommandRef,
  onZoomLabelChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [imgLoaded, setImgLoaded] = useState(false);
  const viewRef = useRef({
    fitScale: 1,
    zoom: 1,
    panX: 0,
    panY: 0,
    width: 800,
    height: 520,
  });

  const dragRef = useRef<{
    mode: "none" | "pan" | "vertex";
    vertexIndex: number;
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  }>({
    mode: "none",
    vertexIndex: -1,
    startClientX: 0,
    startClientY: 0,
    startPanX: 0,
    startPanY: 0,
    moved: false,
  });

  const hoverRef = useRef<{ active: boolean; imgX: number; imgY: number }>({
    active: false,
    imgX: 0,
    imgY: 0,
  });

  const rafRef = useRef<number | null>(null);

  const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

  const updateZoomLabel = useCallback(() => {
    const v = viewRef.current;
    onZoomLabelChange?.(`${Math.round(v.zoom * 100)}%`);
  }, [onZoomLabelChange]);

  const clampPan = useCallback(() => {
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    const dispW = imageWidth * totalScale;
    const dispH = imageHeight * totalScale;
    const margin = 80;
    const minX = Math.min(v.width - dispW - margin, (v.width - dispW) / 2);
    const maxX = Math.max(margin, (v.width - dispW) / 2);
    const minY = Math.min(v.height - dispH - margin, (v.height - dispH) / 2);
    const maxY = Math.max(margin, (v.height - dispH) / 2);
    if (dispW <= v.width) {
      v.panX = (v.width - dispW) / 2;
    } else {
      v.panX = Math.max(v.width - dispW - margin, Math.min(margin, v.panX));
    }
    if (dispH <= v.height) {
      v.panY = (v.height - dispH) / 2;
    } else {
      v.panY = Math.max(v.height - dispH - margin, Math.min(margin, v.panY));
    }
    void minX;
    void maxX;
    void minY;
    void maxY;
  }, [imageWidth, imageHeight]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const v = viewRef.current;
    const targetW = Math.max(1, Math.floor(v.width * dpr));
    const targetH = Math.max(1, Math.floor(v.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Optical inspection mat background
    ctx.fillStyle = "#16181D";
    ctx.fillRect(0, 0, v.width, v.height);

    if (!img || !imgLoaded || imageWidth <= 0 || imageHeight <= 0) {
      ctx.fillStyle = "#9CA3AF";
      ctx.font = '13px "Inter", "Yu Gothic UI", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("画像を読み込み中...", v.width / 2, v.height / 2);
      ctx.restore();
      return;
    }

    const totalScale = v.fitScale * v.zoom;
    const dispW = imageWidth * totalScale;
    const dispH = imageHeight * totalScale;

    ctx.imageSmoothingEnabled = totalScale < CRISP_SCALE_THRESHOLD;
    ctx.drawImage(img, v.panX, v.panY, dispW, dispH);

    // Draw polygon & edges
    const toScreen = (pt: [number, number]): [number, number] => [
      v.panX + pt[0] * totalScale,
      v.panY + pt[1] * totalScale,
    ];

    const screenPts = points.map(toScreen);
    const valid = points.length === 4 ? isQuadValid(points) : true;
    const strokeColor = points.length === 4 && !valid ? "#EF4444" : "#2563EB";

    if (screenPts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(screenPts[0][0], screenPts[0][1]);
      for (let i = 1; i < screenPts.length; i++) {
        ctx.lineTo(screenPts[i][0], screenPts[i][1]);
      }
      if (screenPts.length === 4) {
        ctx.closePath();
        ctx.fillStyle = valid ? "rgba(37, 99, 235, 0.14)" : "rgba(239, 68, 68, 0.16)";
        ctx.fill();
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Hover guide line when placing next point
    if (points.length > 0 && points.length < 4 && hoverRef.current.active && dragRef.current.mode === "none") {
      const [hx, hy] = toScreen([hoverRef.current.imgX, hoverRef.current.imgY]);
      const last = screenPts[screenPts.length - 1];
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(96, 165, 250, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(last[0], last[1]);
      ctx.lineTo(hx, hy);
      if (points.length === 3) {
        ctx.lineTo(screenPts[0][0], screenPts[0][1]);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Draw corner vertices
    screenPts.forEach(([sx, sy], idx) => {
      const isSelected = idx === selectedIndex;
      ctx.beginPath();
      ctx.arc(sx, sy, isSelected ? 7.5 : 6, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? "#FFFFFF" : strokeColor;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.5 : 2;
      ctx.strokeStyle = isSelected ? "#2563EB" : "#FFFFFF";
      ctx.stroke();

      // Label tag
      const tagText = `${idx + 1} ${POINT_LABELS[idx]}`;
      ctx.font = '600 11px "Inter", "Yu Gothic UI", sans-serif';
      const textW = ctx.measureText(tagText).width;
      const lx = sx + 10;
      const ly = sy - 10;
      ctx.fillStyle = "rgba(22, 24, 29, 0.88)";
      ctx.beginPath();
      ctx.roundRect(lx, ly - 13, textW + 10, 18, 4);
      ctx.fill();
      ctx.fillStyle = "#F9FAFB";
      ctx.textAlign = "left";
      ctx.fillText(tagText, lx + 5, ly);
    });

    // Optical Loupe overlay (top-right corner)
    if (loupeEnabled && hoverRef.current.active) {
      const pad = 14;
      const lx = v.width - LOUPE_SIZE - pad;
      const ly = pad;
      const srcSize = LOUPE_RADIUS * 2;
      const sx = hoverRef.current.imgX - LOUPE_RADIUS;
      const sy = hoverRef.current.imgY - LOUPE_RADIUS;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE, 8);
      ctx.clip();

      ctx.fillStyle = "#111318";
      ctx.fillRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sx, sy, srcSize, srcSize, lx, ly, LOUPE_SIZE, LOUPE_SIZE);

      // Crosshair in loupe
      const cx = lx + LOUPE_SIZE / 2;
      const cy = ly + LOUPE_SIZE / 2;
      ctx.strokeStyle = "rgba(37, 99, 235, 0.9)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, ly);
      ctx.lineTo(cx, ly + LOUPE_SIZE);
      ctx.moveTo(lx, cy);
      ctx.lineTo(lx + LOUPE_SIZE, cy);
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE, 8);
      ctx.stroke();
    }

    ctx.restore();
  }, [imgLoaded, imageWidth, imageHeight, points, selectedIndex, loupeEnabled]);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      draw();
    });
  }, [draw]);

  useEffect(() => {
    scheduleDraw();
  }, [points, selectedIndex, loupeEnabled, imgLoaded, scheduleDraw]);

  // Load image whenever URL changes
  useEffect(() => {
    setImgLoaded(false);
    if (!imageUrl) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      imgRef.current = img;
      setImgLoaded(true);
      const v = viewRef.current;
      v.fitScale = Math.min(
        Math.max(0.05, (v.width - 32) / Math.max(1, imageWidth)),
        Math.max(0.05, (v.height - 32) / Math.max(1, imageHeight))
      );
      v.zoom = 1.0;
      clampPan();
      updateZoomLabel();
      scheduleDraw();
    };
    img.src = imageUrl;
  }, [imageUrl, imageWidth, imageHeight, clampPan, updateZoomLabel, scheduleDraw]);

  // Resize observer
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
      if (imageWidth > 0 && imageHeight > 0) {
        v.fitScale = Math.min(
          Math.max(0.05, (v.width - 32) / imageWidth),
          Math.max(0.05, (v.height - 32) / imageHeight)
        );
        if (Math.abs(v.zoom - 1.0) < 0.01 && prevFit !== v.fitScale) {
          v.panX = (v.width - imageWidth * v.fitScale) / 2;
          v.panY = (v.height - imageHeight * v.fitScale) / 2;
        }
        clampPan();
      }
      scheduleDraw();
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [imageWidth, imageHeight, clampPan, scheduleDraw]);

  // Expose zoom command to toolbar
  useEffect(() => {
    if (!zoomCommandRef) return;
    zoomCommandRef.current = (target: number | "fit") => {
      const v = viewRef.current;
      const nextZoom = target === "fit" ? 1.0 : clampZoom(target);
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
      updateZoomLabel();
      scheduleDraw();
    };
  }, [zoomCommandRef, clampPan, updateZoomLabel, scheduleDraw]);

  const screenToImage = (clientX: number, clientY: number): [number, number] => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    return [
      Math.max(0, Math.min(imageWidth, (sx - v.panX) / totalScale)),
      Math.max(0, Math.min(imageHeight, (sy - v.panY) / totalScale)),
    ];
  };

  const findHitVertex = (clientX: number, clientY: number): number => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const v = viewRef.current;
    const totalScale = v.fitScale * v.zoom;
    let bestIdx = -1;
    let bestDist = 16;
    points.forEach(([px, py], idx) => {
      const vx = v.panX + px * totalScale;
      const vy = v.panY + py * totalScale;
      const d = Math.hypot(vx - sx, vy - sy);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    return bestIdx;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!imgLoaded) return;
    canvasRef.current?.focus();
    const v = viewRef.current;
    const hit = e.button === 0 ? findHitVertex(e.clientX, e.clientY) : -1;
    if (hit >= 0) {
      onSelectIndex(hit);
      dragRef.current = {
        mode: "vertex",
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
        vertexIndex: -1,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: v.panX,
        startPanY: v.panY,
        moved: false,
      };
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!imgLoaded) return;
    const [ix, iy] = screenToImage(e.clientX, e.clientY);
    hoverRef.current = { active: true, imgX: ix, imgY: iy };

    const d = dragRef.current;
    if (d.mode !== "none") {
      if (Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) >= 3) {
        d.moved = true;
      }
      if (d.mode === "vertex" && d.vertexIndex >= 0) {
        const next = points.map((p, idx) =>
          idx === d.vertexIndex ? ([ix, iy] as [number, number]) : p
        );
        onChangePoints(next);
      } else if (d.mode === "pan" && d.moved) {
        const v = viewRef.current;
        v.panX = d.startPanX + (e.clientX - d.startClientX);
        v.panY = d.startPanY + (e.clientY - d.startClientY);
        clampPan();
      }
    }
    scheduleDraw();
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d.mode === "pan" && !d.moved && e.button === 0 && imgLoaded) {
      const [ix, iy] = screenToImage(e.clientX, e.clientY);
      if (points.length < 4) {
        const next = [...points, [ix, iy] as [number, number]];
        onChangePoints(next);
        onSelectIndex(next.length - 1);
      } else {
        onSelectIndex(null);
      }
    }
    dragRef.current.mode = "none";
    scheduleDraw();
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (!imgLoaded) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const v = viewRef.current;
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZoom = clampZoom(v.zoom * factor);
    const oldScale = v.fitScale * v.zoom;
    const newScale = v.fitScale * nextZoom;
    const imgX = (sx - v.panX) / oldScale;
    const imgY = (sy - v.panY) / oldScale;
    v.zoom = nextZoom;
    v.panX = sx - imgX * newScale;
    v.panY = sy - imgY * newScale;
    clampPan();
    updateZoomLabel();
    scheduleDraw();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (selectedIndex === null || selectedIndex < 0 || selectedIndex >= points.length) return;
    const step = e.shiftKey ? 0.1 : 1.0;
    let dx = 0;
    let dy = 0;
    if (e.key === "ArrowLeft") dx = -step;
    else if (e.key === "ArrowRight") dx = step;
    else if (e.key === "ArrowUp") dy = -step;
    else if (e.key === "ArrowDown") dy = step;
    else return;
    e.preventDefault();
    const next = points.map((p, idx) =>
      idx === selectedIndex
        ? ([
            Math.max(0, Math.min(imageWidth, p[0] + dx)),
            Math.max(0, Math.min(imageHeight, p[1] + dy)),
          ] as [number, number])
        : p
    );
    onChangePoints(next);
  };

  return (
    <div ref={containerRef} className="w-full h-full relative bg-mat overflow-hidden rounded-lg border border-hairline">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          hoverRef.current.active = false;
          dragRef.current.mode = "none";
          scheduleDraw();
        }}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        className="w-full h-full block outline-none cursor-crosshair"
      />
    </div>
  );
};
