"use client";

import { useEffect, useRef, RefObject, MutableRefObject } from "react";
import {
  CanvasBox,
  NormalizedBox,
  lerp,
  lerpBox,
  mapNormalizedBoxToCanvas,
  mapVideoBoxToCanvas,
} from "@/lib/overlayGeometry";
import { RecognizedPerson, TrackedFaceBox } from "@/hooks/useFaceRecognition";
import { StickerMaskAssets } from "@/lib/stickerMask";

export type OffscreenDirection =
  | "down"
  | "up"
  | "left"
  | "right"
  | "down-left"
  | "down-right"
  | "up-left"
  | "up-right";

export type ActivePointer = {
  id: string;
  itemKey: string;
  itemName: string;
  locationName?: string;
  isVisible: boolean;
  targetBox: NormalizedBox | null;
  offscreenDirection: OffscreenDirection;
  anchorX: number;
  anchorY: number;
  createdAt: number;
  visibleSince: number | null;
  dismissedAt?: number;
};

export type MovementHighlight = {
  id: string;
  itemKey: string;
  itemName: string;
  toLocation: string;
  itemBox: NormalizedBox | null;
  locationBox: NormalizedBox | null;
  itemMask?: StickerMaskAssets | null;
  locationMask?: StickerMaskAssets | null;
  createdAt: number;
  expiresAt: number;
};

type SurveillanceOverlayProps = {
  videoRef: RefObject<HTMLVideoElement>;
  faceBoxRef: MutableRefObject<TrackedFaceBox | null>;
  activePerson: RecognizedPerson | null;
  highlights: MovementHighlight[];
  activePointer: ActivePointer | null;
};

function lerpAngle(current: number, target: number, t: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * t;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawPillLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  anchorX: number,
  anchorY: number,
  canvasWidth: number,
  color: string,
  bgColor: string,
  alpha: number,
  progress?: number
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  const textMetrics = ctx.measureText(text);
  const padX = 10;
  const pillW = textMetrics.width + padX * 2;
  const pillH = 24;

  const clampedX = Math.max(8, Math.min(canvasWidth - pillW - 8, anchorX));
  const clampedY = Math.max(8, anchorY);

  drawRoundedRect(ctx, clampedX, clampedY, pillW, pillH, 999);
  ctx.fillStyle = bgColor;
  ctx.fill();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = color;
  ctx.stroke();

  if (typeof progress === "number" && progress > 0) {
    const barW = Math.max(0, (pillW - 16) * Math.min(1, progress));
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha * 0.65;
    ctx.fillRect(clampedX + 8, clampedY + pillH - 3, barW, 2);
    ctx.globalAlpha = alpha;
  }

  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(text, clampedX + padX, clampedY + pillH / 2);
  ctx.restore();
}

function drawSparkleStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  alpha: number
) {
  if (alpha <= 0.02 || radius <= 0.5) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.beginPath();
  const inner = radius * 0.24;
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? radius : inner;
    const angle = (i * Math.PI) / 4;
    const px = Math.cos(angle) * r;
    const py = Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
}

function drawStickerShimmer(
  ctx: CanvasRenderingContext2D,
  box: CanvasBox,
  canvasWidth: number,
  canvasHeight: number,
  timeMs: number,
  opts: {
    color: string;
    accentColor: string;
    glowRgba: string;
    bgLabelColor: string;
    label?: string;
    alpha: number;
    progress?: number;
    phaseOffset?: number;
  }
) {
  const {
    color,
    accentColor,
    glowRgba,
    bgLabelColor,
    label,
    alpha,
    progress,
    phaseOffset = 0,
  } = opts;

  const { x, y, width: w, height: h } = box;
  const cornerRadius = Math.max(12, Math.min(26, Math.min(w, h) * 0.22));
  const breathe = 0.5 + 0.5 * Math.sin(timeMs * 0.005 + phaseOffset);

  // 1. Soft outer ambient bloom + subtle frosted tint
  ctx.save();
  ctx.globalAlpha = alpha;
  drawRoundedRect(ctx, x, y, w, h, cornerRadius);
  ctx.shadowColor = color;
  ctx.shadowBlur = 18 + breathe * 12;
  ctx.fillStyle = glowRgba;
  ctx.fill();
  ctx.shadowBlur = 0;

  // 2. Clipped diagonal holographic/iridescent shimmer sweep across the sticker surface
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, cornerRadius);
  ctx.clip();

  // Gentle top-to-bottom glossy sheen
  const surfaceGrad = ctx.createLinearGradient(x, y, x + w, y + h);
  surfaceGrad.addColorStop(0, "rgba(255, 255, 255, 0.16)");
  surfaceGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.02)");
  surfaceGrad.addColorStop(1, "rgba(255, 255, 255, 0.10)");
  ctx.fillStyle = surfaceGrad;
  ctx.fillRect(x, y, w, h);

  // Sweeping diagonal light band (loops smoothly every ~1.65s)
  const sweepCycle = ((timeMs + phaseOffset * 400) % 1650) / 1650;
  const diagSpan = w + h;
  const sweepPos = -0.35 + sweepCycle * 1.7;
  const cx = x + sweepPos * w;
  const cy = y + sweepPos * h;
  const bandHalf = Math.max(38, diagSpan * 0.18);

  const shimmerGrad = ctx.createLinearGradient(
    cx - bandHalf,
    cy - bandHalf * 0.7,
    cx + bandHalf,
    cy + bandHalf * 0.7
  );
  shimmerGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
  shimmerGrad.addColorStop(0.32, glowRgba);
  shimmerGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.58)");
  shimmerGrad.addColorStop(0.68, glowRgba);
  shimmerGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

  ctx.fillStyle = shimmerGrad;
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  // 3. Glossy sticker rim light (animated rotating gradient border)
  const rimAngle = timeMs * 0.0024 + phaseOffset;
  const rx = Math.cos(rimAngle) * (w * 0.65);
  const ry = Math.sin(rimAngle) * (h * 0.65);
  const rimGrad = ctx.createLinearGradient(
    x + w / 2 - rx,
    y + h / 2 - ry,
    x + w / 2 + rx,
    y + h / 2 + ry
  );
  rimGrad.addColorStop(0, color);
  rimGrad.addColorStop(0.35, "#ffffff");
  rimGrad.addColorStop(0.65, accentColor);
  rimGrad.addColorStop(1, color);

  drawRoundedRect(ctx, x, y, w, h, cornerRadius);
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = rimGrad;
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Inner subtle white sticker highlight line
  if (w > 24 && h > 24) {
    drawRoundedRect(ctx, x + 2, y + 2, w - 4, h - 4, Math.max(8, cornerRadius - 2));
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.stroke();
  }
  ctx.restore();

  // 4. Twinkling 4-point sticker sparkles along the contour
  const sparkles: [number, number, number][] = [
    [x + w * 0.14, y + h * 0.08, 0.0],
    [x + w * 0.88, y + h * 0.22, 2.1],
    [x + w * 0.78, y + h * 0.88, 4.2],
  ];
  for (const [sx, sy, sp] of sparkles) {
    const twinkle = Math.pow(0.5 + 0.5 * Math.sin(timeMs * 0.0065 + sp + phaseOffset), 3);
    drawSparkleStar(ctx, sx, sy, 4 + twinkle * 6, color, alpha * (0.25 + 0.75 * twinkle));
  }

  // 5. Floating semantic pill label (when provided)
  if (label) {
    const labelHeight = 24;
    const gap = 8;
    const spaceAbove = y;
    const spaceBelow = canvasHeight - (y + h);

    let labelY: number;
    if (spaceAbove >= labelHeight + gap + 64) {
      labelY = y - labelHeight - gap;
    } else if (spaceBelow >= labelHeight + gap + 12) {
      labelY = y + h + gap;
    } else {
      labelY = Math.max(12, y + 8);
    }

    drawPillLabel(
      ctx,
      label,
      x,
      labelY,
      canvasWidth,
      color,
      bgLabelColor,
      alpha,
      progress
    );
  }
}

function drawMaskedStickerLift(
  ctx: CanvasRenderingContext2D,
  scratchCanvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  normalizedBox: NormalizedBox,
  canvasBox: CanvasBox,
  maskAssets: StickerMaskAssets,
  canvasWidth: number,
  canvasHeight: number,
  timeMs: number,
  opts: {
    color: string;
    accentColor: string;
    glowRgba: string;
    bgLabelColor: string;
    label?: string;
    alpha: number;
    progress?: number;
    phaseOffset?: number;
  }
) {
  const {
    color,
    accentColor,
    glowRgba,
    bgLabelColor,
    label,
    alpha,
    progress,
    phaseOffset = 0,
  } = opts;

  const { x, y, width: w, height: h } = canvasBox;
  const sw = Math.max(16, Math.round(w));
  const sh = Math.max(16, Math.round(h));
  if (scratchCanvas.width !== sw || scratchCanvas.height !== sh) {
    scratchCanvas.width = sw;
    scratchCanvas.height = sh;
  }
  const sctx = scratchCanvas.getContext("2d");
  if (!sctx) return;

  const [ymin, xmin, ymax, xmax] = normalizedBox;
  const vx = (xmin / 1000) * video.videoWidth;
  const vy = (ymin / 1000) * video.videoHeight;
  const vw = Math.max(1, ((xmax - xmin) / 1000) * video.videoWidth);
  const vh = Math.max(1, ((ymax - ymin) / 1000) * video.videoHeight);

  // 1:1 pixel-aligned silhouette (no double-edge scale offset)
  const drawW = w;
  const drawH = h;
  const drawX = x;
  const drawY = y;

  // --- PASS 1: Full-color die-cut cropped object + holographic shimmer masked strictly to its silhouette ---
  sctx.clearRect(0, 0, sw, sh);
  sctx.globalCompositeOperation = "source-over";
  sctx.drawImage(maskAssets.fillCanvas, 0, 0, sw, sh);

  // Crop actual full-color live video pixels strictly inside the object's mask
  sctx.globalCompositeOperation = "source-in";
  sctx.drawImage(video, vx, vy, vw, vh, 0, 0, sw, sh);

  // Diagonal holographic shimmer sweep strictly on top of the cropped item pixels
  sctx.globalCompositeOperation = "source-atop";
  const sweepCycle = ((timeMs + phaseOffset * 400) % 1500) / 1500;
  const sweepPos = -0.35 + sweepCycle * 1.7;
  const cx = sweepPos * sw;
  const cy = sweepPos * sh;
  const bandHalf = Math.max(32, (sw + sh) * 0.18);

  const shimmerGrad = sctx.createLinearGradient(
    cx - bandHalf,
    cy - bandHalf * 0.7,
    cx + bandHalf,
    cy + bandHalf * 0.7
  );
  shimmerGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
  shimmerGrad.addColorStop(0.32, glowRgba);
  shimmerGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.72)");
  shimmerGrad.addColorStop(0.68, glowRgba);
  shimmerGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
  sctx.fillStyle = shimmerGrad;
  sctx.fillRect(0, 0, sw, sh);

  // Blit lifted full-color shimmering cutout onto main canvas
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  ctx.drawImage(scratchCanvas, drawX, drawY, drawW, drawH);
  ctx.restore();

  // --- PASS 2: Glowing animated die-cut sticker outline hugging the EXACT object contour ---
  sctx.clearRect(0, 0, sw, sh);
  sctx.globalCompositeOperation = "source-over";
  sctx.drawImage(maskAssets.outlineCanvas, 0, 0, sw, sh);

  sctx.globalCompositeOperation = "source-in";
  const rimAngle = timeMs * 0.003 + phaseOffset;
  const rx = Math.cos(rimAngle) * (sw * 0.65);
  const ry = Math.sin(rimAngle) * (sh * 0.65);
  const rimGrad = sctx.createLinearGradient(
    sw / 2 - rx,
    sh / 2 - ry,
    sw / 2 + rx,
    sh / 2 + ry
  );
  rimGrad.addColorStop(0, "#ffffff");
  rimGrad.addColorStop(0.35, color);
  rimGrad.addColorStop(0.65, "#ffffff");
  rimGrad.addColorStop(1, accentColor);
  sctx.fillStyle = rimGrad;
  sctx.fillRect(0, 0, sw, sh);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = color;
  ctx.shadowBlur = 16;
  ctx.drawImage(scratchCanvas, drawX, drawY, drawW, drawH);
  ctx.restore();

  // Floating pill label cleanly above the lifted sticker
  if (label) {
    const labelHeight = 24;
    const gap = 8;
    const spaceAbove = drawY;
    const spaceBelow = canvasHeight - (drawY + drawH);
    const labelY =
      spaceAbove >= labelHeight + gap + 64
        ? drawY - labelHeight - gap
        : spaceBelow >= labelHeight + gap + 12
          ? drawY + drawH + gap
          : Math.max(12, drawY + 8);

    drawPillLabel(
      ctx,
      label,
      drawX,
      labelY,
      canvasWidth,
      color,
      bgLabelColor,
      alpha,
      progress
    );
  }
}

function draw3DBlueChevrons(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  angleRad: number,
  size: number,
  timeMs: number,
  alpha: number
) {
  const count = 3;
  const spacing = size * 0.34;

  ctx.save();
  ctx.translate(tipX, tipY);
  ctx.rotate(angleRad);

  // Draw back-to-front (painter's order) for authentic 3D AR depth
  for (let i = 0; i < count; i++) {
    const scale = 0.8 + i * 0.1; // 0.80, 0.90, 1.00
    const xOffset = -(count - 1 - i) * spacing;
    const wave = 0.5 + 0.5 * Math.sin(timeMs * 0.0065 - i * 1.15);
    const chevronAlpha = alpha * (0.65 + 0.35 * wave);

    const halfH = size * 0.46 * scale;
    const armX = size * 0.32 * scale;
    const thickness = size * 0.19 * scale;

    // 6-vertex chevron pointing along +X
    const front: [number, number][] = [
      [xOffset, 0],
      [xOffset - armX, -halfH],
      [xOffset - armX - thickness, -halfH],
      [xOffset - thickness, 0],
      [xOffset - armX - thickness, halfH],
      [xOffset - armX, halfH],
    ];

    // 3D extrusion vector (thick solid Google Maps-style blue side walls)
    const ex = -size * 0.15 * scale;
    const ey = size * 0.075 * scale;
    const back: [number, number][] = front.map(([x, y]) => [x + ex, y + ey]);

    ctx.save();
    ctx.globalAlpha = chevronAlpha;

    // Soft blue AR glow behind the 3D block
    ctx.shadowColor = "#3b82f6";
    ctx.shadowBlur = 12 + wave * 12;

    // 1. Extruded back silhouette
    ctx.beginPath();
    back.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = "#1e3a8a";
    ctx.fill();
    ctx.shadowBlur = 0;

    // 2. Side walls connecting front and back vertices (shaded Google Maps blue for 3D depth)
    const sideColors = [
      "#2563eb", // outer top slope
      "#1d4ed8", // top cap
      "#1e40af", // inner top slope
      "#1d4ed8", // inner bottom slope
      "#1e3a8a", // bottom cap
      "#3b82f6", // outer bottom slope (lit edge)
    ];

    for (let k = 0; k < front.length; k++) {
      const next = (k + 1) % front.length;
      ctx.beginPath();
      ctx.moveTo(front[k][0], front[k][1]);
      ctx.lineTo(front[next][0], front[next][1]);
      ctx.lineTo(back[next][0], back[next][1]);
      ctx.lineTo(back[k][0], back[k][1]);
      ctx.closePath();
      ctx.fillStyle = sideColors[k];
      ctx.fill();
    }

    // 3. Crisp pure-white front face (Google Maps Live View look)
    const grad = ctx.createLinearGradient(xOffset - armX - thickness, -halfH, xOffset, halfH);
    grad.addColorStop(0, "#ffffff");
    grad.addColorStop(0.6, "#f0f9ff");
    grad.addColorStop(1, "#dbeafe");

    ctx.beginPath();
    front.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "#2563eb";
    ctx.lineJoin = "round";
    ctx.stroke();

    ctx.restore();
  }

  ctx.restore();
}

function getOffscreenArrowGeometry(
  direction: OffscreenDirection,
  anchorX: number,
  anchorY: number,
  canvasWidth: number,
  canvasHeight: number
): { tipX: number; tipY: number; angle: number } {
  const clampedX = Math.max(120, Math.min(canvasWidth - 120, (anchorX / 1000) * canvasWidth));
  const clampedY = Math.max(140, Math.min(canvasHeight - 140, (anchorY / 1000) * canvasHeight));
  const edgeMargin = 42;

  switch (direction) {
    case "down":
      return { tipX: clampedX, tipY: canvasHeight - edgeMargin, angle: Math.PI / 2 };
    case "up":
      return { tipX: clampedX, tipY: edgeMargin + 68, angle: -Math.PI / 2 };
    case "left":
      return { tipX: edgeMargin, tipY: clampedY, angle: Math.PI };
    case "right":
      return { tipX: canvasWidth - edgeMargin, tipY: clampedY, angle: 0 };
    case "down-left":
      return { tipX: edgeMargin + 36, tipY: canvasHeight - edgeMargin, angle: (3 * Math.PI) / 4 };
    case "down-right":
      return { tipX: canvasWidth - edgeMargin - 36, tipY: canvasHeight - edgeMargin, angle: Math.PI / 4 };
    case "up-left":
      return { tipX: edgeMargin + 36, tipY: edgeMargin + 68, angle: (-3 * Math.PI) / 4 };
    case "up-right":
      return { tipX: canvasWidth - edgeMargin - 36, tipY: edgeMargin + 68, angle: -Math.PI / 4 };
    default:
      return { tipX: clampedX, tipY: canvasHeight - edgeMargin, angle: Math.PI / 2 };
  }
}

export function SurveillanceOverlay({
  videoRef,
  faceBoxRef,
  activePerson,
  highlights,
  activePointer,
}: SurveillanceOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activePersonRef = useRef<RecognizedPerson | null>(activePerson);
  const highlightsRef = useRef<MovementHighlight[]>(highlights);
  const activePointerRef = useRef<ActivePointer | null>(activePointer);

  useEffect(() => {
    activePersonRef.current = activePerson;
  }, [activePerson]);

  useEffect(() => {
    highlightsRef.current = highlights;
  }, [highlights]);

  useEffect(() => {
    activePointerRef.current = activePointer;
  }, [activePointer]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cssWidth = canvas.clientWidth || window.innerWidth;
    let cssHeight = canvas.clientHeight || window.innerHeight;

    const resize = () => {
      const parent = canvas.parentElement;
      cssWidth = parent ? parent.clientWidth : window.innerWidth;
      cssHeight = parent ? parent.clientHeight : window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const observer = new ResizeObserver(resize);
    if (canvas.parentElement) {
      observer.observe(canvas.parentElement);
    }

    let smoothedFace: { cx: number; cy: number; r: number } | null = null;
    let faceAlpha = 0;
    let smoothedPointerBox: CanvasBox | null = null;
    let smoothedArrowPos: { x: number; y: number } | null = null;
    let smoothedArrowAngle: number | null = null;
    const scratchCanvas = document.createElement("canvas");
    let rafId = 0;

    const render = (timeMs: number) => {
      rafId = requestAnimationFrame(render);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const now = Date.now();

      // 1. Face Bounding Circle (Cyan if named, Amber if unknown)
      const rawFace = faceBoxRef.current;
      const faceVisible = Boolean(rawFace && now - rawFace.updatedAt < 1000);
      if (faceVisible && rawFace) {
        const mapped = mapVideoBoxToCanvas(rawFace, vw, vh, cssWidth, cssHeight);
        if (mapped) {
          const target = {
            cx: mapped.x + mapped.width / 2,
            cy: mapped.y + mapped.height / 2,
            r: Math.max(mapped.width, mapped.height) * 0.62,
          };
          if (!smoothedFace) {
            smoothedFace = target;
          } else {
            smoothedFace = {
              cx: lerp(smoothedFace.cx, target.cx, 0.24),
              cy: lerp(smoothedFace.cy, target.cy, 0.24),
              r: lerp(smoothedFace.r, target.r, 0.24),
            };
          }
        }
        faceAlpha = Math.min(1, faceAlpha + 0.14);
      } else {
        faceAlpha = Math.max(0, faceAlpha - 0.08);
        if (faceAlpha <= 0.01) {
          smoothedFace = null;
        }
      }

      if (smoothedFace && faceAlpha > 0.01) {
        const person = activePersonRef.current;
        const isNamed = Boolean(person?.isNamed);
        const faceColor = isNamed ? "#22d3ee" : "#fbbf24";
        const faceFill = isNamed ? "rgba(34, 211, 238, 0.07)" : "rgba(251, 191, 36, 0.07)";
        const faceBg = isNamed ? "rgba(8, 51, 68, 0.85)" : "rgba(69, 26, 3, 0.85)";
        const faceLabel = person ? person.label : "Scanning Face...";

        ctx.save();
        ctx.globalAlpha = faceAlpha;

        // Subtle circular glow fill
        ctx.beginPath();
        ctx.arc(smoothedFace.cx, smoothedFace.cy, smoothedFace.r, 0, Math.PI * 2);
        ctx.fillStyle = faceFill;
        ctx.fill();

        // Main circle
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = faceColor;
        ctx.shadowColor = faceColor;
        ctx.shadowBlur = 12;
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Rotating outer segmented HUD arcs
        const outerR = smoothedFace.r + 8;
        const spin = (timeMs * 0.0007) % (Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = faceColor;
        ctx.globalAlpha = faceAlpha * 0.65;
        for (let i = 0; i < 4; i++) {
          const start = spin + (i * Math.PI) / 2;
          ctx.beginPath();
          ctx.arc(smoothedFace.cx, smoothedFace.cy, outerR, start, start + Math.PI / 4);
          ctx.stroke();
        }
        ctx.restore();

        const labelY =
          smoothedFace.cy - smoothedFace.r - 36 > 72
            ? smoothedFace.cy - smoothedFace.r - 36
            : smoothedFace.cy + smoothedFace.r + 14;

        drawPillLabel(
          ctx,
          faceLabel,
          smoothedFace.cx - 42,
          labelY,
          cssWidth,
          faceColor,
          faceBg,
          faceAlpha
        );
      }

      // 2. Confirmed Item (Purple) & Destination Location (Amber) Boxes — 5s TTL
      for (const h of highlightsRef.current) {
        if (now >= h.expiresAt) continue;
        const totalMs = Math.max(1, h.expiresAt - h.createdAt);
        const remainingMs = h.expiresAt - now;
        const elapsedMs = now - h.createdAt;
        const fadeIn = Math.min(1, elapsedMs / 180);
        const fadeOut = Math.min(1, remainingMs / 500);
        const alpha = Math.max(0, Math.min(fadeIn, fadeOut));
        const progress = remainingMs / totalMs;

        if (h.locationBox) {
          const locCanvasBox = mapNormalizedBoxToCanvas(
            h.locationBox,
            vw,
            vh,
            cssWidth,
            cssHeight
          );
          if (locCanvasBox) {
            if (h.locationMask) {
              drawMaskedStickerLift(
                ctx,
                scratchCanvas,
                video,
                h.locationBox,
                locCanvasBox,
                h.locationMask,
                cssWidth,
                cssHeight,
                timeMs,
                {
                  color: "#fbbf24",
                  accentColor: "#fde047",
                  glowRgba: "rgba(251, 191, 36, 0.28)",
                  bgLabelColor: "rgba(69, 26, 3, 0.88)",
                  label: h.toLocation,
                  alpha,
                  progress,
                  phaseOffset: 1.4,
                }
              );
            } else {
              drawStickerShimmer(ctx, locCanvasBox, cssWidth, cssHeight, timeMs, {
                color: "#fbbf24",
                accentColor: "#fde047",
                glowRgba: "rgba(251, 191, 36, 0.16)",
                bgLabelColor: "rgba(69, 26, 3, 0.88)",
                label: h.toLocation,
                alpha,
                progress,
                phaseOffset: 1.4,
              });
            }
          }
        }

        if (h.itemBox) {
          const itemCanvasBox = mapNormalizedBoxToCanvas(
            h.itemBox,
            vw,
            vh,
            cssWidth,
            cssHeight
          );
          if (itemCanvasBox) {
            if (h.itemMask) {
              drawMaskedStickerLift(
                ctx,
                scratchCanvas,
                video,
                h.itemBox,
                itemCanvasBox,
                h.itemMask,
                cssWidth,
                cssHeight,
                timeMs,
                {
                  color: "#c084fc",
                  accentColor: "#f0abfc",
                  glowRgba: "rgba(192, 132, 252, 0.30)",
                  bgLabelColor: "rgba(59, 7, 100, 0.88)",
                  label: h.itemName,
                  alpha,
                  progress,
                  phaseOffset: 0,
                }
              );
            } else {
              drawStickerShimmer(ctx, itemCanvasBox, cssWidth, cssHeight, timeMs, {
                color: "#c084fc",
                accentColor: "#f0abfc",
                glowRgba: "rgba(192, 132, 252, 0.18)",
                bgLabelColor: "rgba(59, 7, 100, 0.88)",
                label: h.itemName,
                alpha,
                progress,
                phaseOffset: 0,
              });
            }
          }
        }
      }

      // 4. Active 3D Rose Pointing Chevrons (360° Follow + Rotate In-Frame, or Off-Screen)
      const pointer = activePointerRef.current;
      if (!pointer) {
        smoothedPointerBox = null;
        smoothedArrowPos = null;
        smoothedArrowAngle = null;
      } else {
        const fadeIn = Math.min(1, (now - pointer.createdAt) / 200);
        const fadeOut = pointer.dismissedAt
          ? Math.max(0, 1 - (now - pointer.dismissedAt) / 350)
          : 1;
        const alpha = Math.max(0, Math.min(fadeIn, fadeOut));

        if (alpha > 0.01) {
          const bounce = Math.sin(timeMs * 0.0075) * 9;
          const labelText = pointer.locationName
            ? `${pointer.itemName} · ${pointer.locationName}`
            : pointer.itemName;

          const liveBox = pointer.isVisible ? pointer.targetBox : null;
          const mappedTarget = liveBox
            ? mapNormalizedBoxToCanvas(liveBox, vw, vh, cssWidth, cssHeight)
            : null;

          if (mappedTarget) {
            smoothedPointerBox = smoothedPointerBox
              ? lerpBox(smoothedPointerBox, mappedTarget, 0.35)
              : mappedTarget;

            // Blue Sticker Shimmer around the pointed item
            drawStickerShimmer(ctx, smoothedPointerBox, cssWidth, cssHeight, timeMs, {
              color: "#60a5fa",
              accentColor: "#bfdbfe",
              glowRgba: "rgba(59, 130, 246, 0.18)",
              bgLabelColor: "rgba(23, 37, 84, 0.92)",
              alpha: alpha * 0.95,
              phaseOffset: 2.6,
            });

            // 360° Follow + Rotate: point from viewer perspective anchor directly into item center
            const chevronSize = 72;
            const stackLength = chevronSize * 1.25;
            const itemCX = smoothedPointerBox.x + smoothedPointerBox.width / 2;
            const itemCY = smoothedPointerBox.y + smoothedPointerBox.height / 2;
            const halfW = Math.max(24, smoothedPointerBox.width / 2);
            const halfH = Math.max(24, smoothedPointerBox.height / 2);

            // Anchor from lower-center when item has room below (e.g. lifted or mid-screen),
            // or upper-center when item sits near the bottom edge so chevrons never clip off-screen.
            const nearBottomEdge = itemCY > cssHeight * 0.74;
            const originX = cssWidth * 0.5;
            const originY = nearBottomEdge ? cssHeight * 0.16 : cssHeight * 0.92;

            let dx = itemCX - originX;
            let dy = itemCY - originY;
            if (Math.hypot(dx, dy) < 20) {
              dx = 0;
              dy = nearBottomEdge ? 1 : -1;
            }
            const targetAngle = Math.atan2(dy, dx);

            smoothedArrowAngle =
              smoothedArrowAngle === null
                ? targetAngle
                : lerpAngle(smoothedArrowAngle, targetAngle, 0.28);

            const cosA = Math.cos(smoothedArrowAngle);
            const sinA = Math.sin(smoothedArrowAngle);
            const radialDist =
              1 / Math.max(Math.abs(cosA) / halfW, Math.abs(sinA) / halfH);

            const rawTipX = itemCX - cosA * (radialDist + 14);
            const rawTipY = itemCY - sinA * (radialDist + 14);
            const targetTipX = Math.max(64, Math.min(cssWidth - 64, rawTipX));
            const targetTipY = Math.max(88, Math.min(cssHeight - 52, rawTipY));

            smoothedArrowPos = smoothedArrowPos
              ? {
                  x: lerp(smoothedArrowPos.x, targetTipX, 0.35),
                  y: lerp(smoothedArrowPos.y, targetTipY, 0.35),
                }
              : { x: targetTipX, y: targetTipY };

            const tipX = smoothedArrowPos.x + cosA * bounce;
            const tipY = smoothedArrowPos.y + sinA * bounce;

            draw3DBlueChevrons(ctx, tipX, tipY, smoothedArrowAngle, chevronSize, timeMs, alpha);

            const tailX = tipX - cosA * (stackLength + 16);
            const tailY = tipY - sinA * (stackLength + 16);
            drawPillLabel(
              ctx,
              labelText,
              tailX - 85,
              Math.max(80, Math.min(cssHeight - 38, tailY - 12)),
              cssWidth,
              "#60a5fa",
              "rgba(23, 37, 84, 0.92)",
              alpha
            );
          } else {
            // Off-screen 3D AR White & Blue chevrons anchored along the screen edge
            smoothedPointerBox = null;
            const chevronSize = 86;
            const stackLength = chevronSize * 1.25;
            const geom = getOffscreenArrowGeometry(
              pointer.offscreenDirection,
              pointer.anchorX,
              pointer.anchorY,
              cssWidth,
              cssHeight
            );

            smoothedArrowAngle =
              smoothedArrowAngle === null
                ? geom.angle
                : lerpAngle(smoothedArrowAngle, geom.angle, 0.35);

            smoothedArrowPos = smoothedArrowPos
              ? {
                  x: lerp(smoothedArrowPos.x, geom.tipX, 0.45),
                  y: lerp(smoothedArrowPos.y, geom.tipY, 0.45),
                }
              : { x: geom.tipX, y: geom.tipY };

            const cosA = Math.cos(smoothedArrowAngle);
            const sinA = Math.sin(smoothedArrowAngle);
            const tipX = smoothedArrowPos.x + cosA * bounce;
            const tipY = smoothedArrowPos.y + sinA * bounce;

            draw3DBlueChevrons(ctx, tipX, tipY, smoothedArrowAngle, chevronSize, timeMs, alpha);

            // Position label cleanly behind the tail of the 3D chevron stack
            const tailX = tipX - cosA * (stackLength + 16);
            const tailY = tipY - sinA * (stackLength + 16);
            drawPillLabel(
              ctx,
              labelText,
              tailX - 85,
              Math.max(82, Math.min(cssHeight - 40, tailY - 12)),
              cssWidth,
              "#60a5fa",
              "rgba(23, 37, 84, 0.92)",
              alpha
            );
          }
        }
      }
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [videoRef, faceBoxRef]);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 z-[5] w-full h-full pointer-events-none"
    />
  );
}
