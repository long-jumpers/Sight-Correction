import React, { useCallback, useEffect, useRef, useState } from "react";

export const POINT_LABELS = ["左下", "右下", "右上", "左上"] as const;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 30.0;
const CRISP_SCALE_THRESHOLD = 2.5;
const LOUPE_SIZE = 152;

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

type DecodedSource = ImageBitmap | HTMLImageElement;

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
  const imgRef = useRef<DecodedSource | null>(null);
  const [imgStatus, setImgStatus] = useState<"loading" | "ready" | "error">("loading");

  // Mutable state ref so draw() / scheduleDraw() never recreate or retrigger image loading
  const stateRef = useRef({
    imageWidth,
    imageHeight,
    points,
    selectedIndex,
    loupeEnabled,
    imgStatus: "loading" as "loading" | "ready" | "error",
    onZoomLabelChange,
  });
  stateRef.current.imageWidth = imageWidth;
  stateRef.current.imageHeight = imageHeight;
  stateRef.current.points = points;
  stateRef.current.selectedIndex = selectedIndex;
  stateRef.current.loupeEnabled = loupeEnabled;
  stateRef.current.imgStatus = imgStatus;
  stateRef.current.onZoomLabelChange = onZoomLabelChange;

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
    const margin = 80;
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
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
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
    const targetW = Math.max(1, Math.floor(v.width * dpr));
    const targetH = Math.max(1, Math.floor(v.height * dpr));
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
    ctx.drawImage(img, v.panX, v.panY, dispW, dispH);

    const toScreen = (pt: [number, number]): [number, number] => [
      v.panX + pt[0] * totalScale,
      v.panY + pt[1] * totalScale,
    ];

    const screenPts = pts.map(toScreen);
    const valid = pts.length === 4 ? isQuadValid(pts) : true;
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
      const lx = sx + 10;
      const ly = sy - 10;
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.beginPath();
      ctx.roundRect(lx, ly - 13, textW + 10, 18, 4);
      ctx.fill();
      ctx.fillStyle = "#F8FAFC";
      ctx.textAlign = "left";
      ctx.fillText(tagText, lx + 5, ly);
    });

    if (loupe && hoverRef.current.active) {
      const pad = 14;
      const hoverSx = v.panX + hoverRef.current.imgX * totalScale;
      const hoverSy = v.panY + hoverRef.current.imgY * totalScale;
      const nearTopRight = hoverSx > v.width - LOUPE_SIZE - 40 && hoverSy < LOUPE_SIZE + 40;
      const lx = nearTopRight ? pad : v.width - LOUPE_SIZE - pad;
      const ly = pad;

      const desiredLoupeScale = totalScale * 4.0;
      const maxSrc = Math.max(3.0, Math.min(iw, ih, 240));
      const srcSize = Math.max(3.0, Math.min(maxSrc, LOUPE_SIZE / Math.max(0.01, desiredLoupeScale)));
      const sx = hoverRef.current.imgX - srcSize / 2;
      const sy = hoverRef.current.imgY - srcSize / 2;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE, 10);
      ctx.clip();

      ctx.fillStyle = "#0F172A";
      ctx.fillRect(lx, ly, LOUPE_SIZE, LOUPE_SIZE);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sx, sy, srcSize, srcSize, lx, ly, LOUPE_SIZE, LOUPE_SIZE);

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

  // Redraw without reloading image whenever points/selection/loupe/status change
  useEffect(() => {
    scheduleDraw();
  }, [points, selectedIndex, loupeEnabled, imgStatus, scheduleDraw]);

  // Load & decode image ONLY when imageUrl changes (prevents flicker loop)
  useEffect(() => {
    let cancelled = false;
    const prev = imgRef.current;
    imgRef.current = null;
    if (prev && typeof ImageBitmap !== "undefined" && prev instanceof ImageBitmap) {
      prev.close();
    }

    if (!imageUrl) {
      setImgStatus("loading");
      return;
    }

    setImgStatus("loading");

    const onReady = (decoded: DecodedSource) => {
      if (cancelled) {
        if (typeof ImageBitmap !== "undefined" && decoded instanceof ImageBitmap) {
          decoded.close();
        }
        return;
      }
      imgRef.current = decoded;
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

    if (typeof createImageBitmap === "function") {
      fetch(imageUrl)
        .then((res) => {
          if (!res.ok) throw new Error("Failed to fetch image");
          return res.blob();
        })
        .then((blob) => createImageBitmap(blob))
        .then(onReady)
        .catch(() => {
          if (cancelled) return;
          const fallback = new Image();
          fallback.crossOrigin = "anonymous";
          fallback.onload = () => onReady(fallback);
          fallback.onerror = () => !cancelled && setImgStatus("error");
          fallback.src = imageUrl;
        });
    } else {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => onReady(img);
      img.onerror = () => !cancelled && setImgStatus("error");
      img.src = imageUrl;
    }

    return () => {
      cancelled = true;
    };
  }, [imageUrl, imageWidth, imageHeight, clampPan, scheduleDraw]);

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
      stateRef.current.onZoomLabelChange?.(`${Math.round(v.zoom * 100)}%`);
      scheduleDraw();
    };
  }, [zoomCommandRef, clampPan, scheduleDraw]);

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
    if (imgStatus !== "ready") return;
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
    if (imgStatus !== "ready") return;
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
    if (d.mode === "pan" && !d.moved && e.button === 0 && imgStatus === "ready") {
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
    if (imgStatus !== "ready") return;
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
    stateRef.current.onZoomLabelChange?.(`${Math.round(v.zoom * 100)}%`);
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
    <div
      ref={containerRef}
      className="w-full h-full relative bg-[#16181D] overflow-hidden rounded-2xl border border-white/60 shadow-inner"
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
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
