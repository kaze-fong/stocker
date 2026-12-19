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

function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  box: CanvasBox,
  color: string,
  lineWidth: number
) {
  const len = Math.max(12, Math.min(26, Math.min(box.width, box.height) * 0.25));
  const { x, y, width: w, height: h } = box;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";

  // Top-left
  ctx.beginPath();
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);
  ctx.stroke();

  // Top-right
  ctx.beginPath();
  ctx.moveTo(x + w - len, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + len);
  ctx.stroke();

  // Bottom-left
  ctx.beginPath();
  ctx.moveTo(x, y + h - len);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + len, y + h);
  ctx.stroke();

  // Bottom-right
  ctx.beginPath();
  ctx.moveTo(x + w - len, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w, y + h - len);
  ctx.stroke();

  ctx.restore();
}

function drawHudBox(
  ctx: CanvasRenderingContext2D,
  box: CanvasBox,
  canvasWidth: number,
  canvasHeight: number,
  opts: {
    color: string;
    fillColor: string;
    bgLabelColor: string;
    label: string;
    alpha: number;
    dashed?: boolean;
    dashOffset?: number;
    progress?: number;
    preferBottomLabel?: boolean;
  }
) {
  const {
    color,
    fillColor,
    bgLabelColor,
    label,
    alpha,
    dashed = false,
    dashOffset = 0,
    progress,
    preferBottomLabel = false,
  } = opts;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Subtle translucent fill
  drawRoundedRect(ctx, box.x, box.y, box.width, box.height, 8);
  ctx.fillStyle = fillColor;
  ctx.fill();

  // Main outline
  ctx.lineWidth = dashed ? 1.75 : 2;
  ctx.strokeStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  if (dashed) {
    ctx.setLineDash([8, 6]);
    ctx.lineDashOffset = dashOffset;
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;

  // Crisp corner brackets
  drawCornerBrackets(ctx, box, color, 3.25);
  ctx.restore();

  // Smart label placement: keep label visible even near bottom HUD / top header
  const labelHeight = 24;
  const gap = 8;
  const spaceAbove = box.y;
  const spaceBelow = canvasHeight - (box.y + box.height);

  let labelY: number;
  if (preferBottomLabel && spaceBelow >= labelHeight + gap + 12) {
    labelY = box.y + box.height + gap;
  } else if (spaceAbove >= labelHeight + gap + 64) {
    labelY = box.y - labelHeight - gap;
  } else if (spaceBelow >= labelHeight + gap + 12) {
    labelY = box.y + box.height + gap;
  } else {
    labelY = Math.max(12, box.y + 8);
  }

  drawPillLabel(
    ctx,
    label,
    box.x,
    labelY,
    canvasWidth,
    color,
    bgLabelColor,
    alpha,
    progress
  );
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
            drawHudBox(ctx, locCanvasBox, cssWidth, cssHeight, {
              color: "#fbbf24",
              fillColor: "rgba(251, 191, 36, 0.12)",
              bgLabelColor: "rgba(69, 26, 3, 0.88)",
              label: h.toLocation,
              alpha,
              progress,
              preferBottomLabel: false,
            });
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
            drawHudBox(ctx, itemCanvasBox, cssWidth, cssHeight, {
              color: "#c084fc",
              fillColor: "rgba(192, 132, 252, 0.11)",
              bgLabelColor: "rgba(59, 7, 100, 0.88)",
              label: h.itemName,
              alpha,
              progress,
              preferBottomLabel: false,
            });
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

            // Subtle Blue target highlight around the item
            ctx.save();
            ctx.globalAlpha = alpha * 0.9;
            drawRoundedRect(
              ctx,
              smoothedPointerBox.x,
              smoothedPointerBox.y,
              smoothedPointerBox.width,
              smoothedPointerBox.height,
              8
            );
            ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = "#3b82f6";
            ctx.stroke();
            drawCornerBrackets(ctx, smoothedPointerBox, "#93c5fd", 3.5);
            ctx.restore();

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
