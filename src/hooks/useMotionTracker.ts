import { useEffect, useRef, RefObject, MutableRefObject } from "react";
import { VideoBox } from "@/lib/overlayGeometry";
import { TrackedFaceBox } from "@/hooks/useFaceRecognition";

export type TrackedMotionBox = VideoBox & {
  updatedAt: number;
};

type UseMotionTrackerOptions = {
  videoRef: RefObject<HTMLVideoElement>;
  faceBoxRef: MutableRefObject<TrackedFaceBox | null>;
  enabled: boolean;
};

const SAMPLE_WIDTH = 160;
const CELL_SIZE = 5;
const PIXEL_DIFF_THRESHOLD = 28;
const CELL_ACTIVE_PIXEL_RATIO = 0.28;
const MIN_CLUSTER_CELLS = 3;
const MAX_FRAME_COVERAGE_RATIO = 0.65;
const MOTION_HOLD_MS = 550;

export function useMotionTracker({
  videoRef,
  faceBoxRef,
  enabled,
}: UseMotionTrackerOptions) {
  const motionBoxRef = useRef<TrackedMotionBox | null>(null);

  useEffect(() => {
    if (!enabled) {
      motionBoxRef.current = null;
      return;
    }

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    let prevGray: Uint8Array | null = null;
    let lastWidth = 0;
    let lastHeight = 0;

    const interval = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const sw = SAMPLE_WIDTH;
      const sh = Math.max(40, Math.round((vh / vw) * sw));

      if (canvas.width !== sw || canvas.height !== sh) {
        canvas.width = sw;
        canvas.height = sh;
        prevGray = null;
        lastWidth = sw;
        lastHeight = sh;
      }

      ctx.drawImage(video, 0, 0, sw, sh);
      const imageData = ctx.getImageData(0, 0, sw, sh).data;
      const currGray = new Uint8Array(sw * sh);

      for (let i = 0, p = 0; i < currGray.length; i++, p += 4) {
        currGray[i] = (imageData[p] * 77 + imageData[p + 1] * 150 + imageData[p + 2] * 29) >> 8;
      }

      if (!prevGray || lastWidth !== sw || lastHeight !== sh) {
        prevGray = currGray;
        lastWidth = sw;
        lastHeight = sh;
        return;
      }

      const now = Date.now();
      const face = faceBoxRef.current;
      let maskX0 = -1;
      let maskY0 = -1;
      let maskX1 = -1;
      let maskY1 = -1;

      if (face && now - face.updatedAt < 1200) {
        const scaleX = sw / vw;
        const scaleY = sh / vh;
        const padX = face.width * 0.3;
        const padY = face.height * 0.35;
        maskX0 = (face.x - padX) * scaleX;
        maskY0 = (face.y - padY) * scaleY;
        maskX1 = (face.x + face.width + padX) * scaleX;
        maskY1 = (face.y + face.height + padY) * scaleY;
      }

      const cols = Math.floor(sw / CELL_SIZE);
      const rows = Math.floor(sh / CELL_SIZE);
      const activeGrid = new Uint8Array(cols * rows);
      const minActivePixelsPerCell = Math.ceil(CELL_SIZE * CELL_SIZE * CELL_ACTIVE_PIXEL_RATIO);

      let totalActiveCells = 0;

      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const cx = gx * CELL_SIZE + CELL_SIZE * 0.5;
          const cy = gy * CELL_SIZE + CELL_SIZE * 0.5;
          if (cx >= maskX0 && cx <= maskX1 && cy >= maskY0 && cy <= maskY1) {
            continue;
          }

          let activePixels = 0;
          const startY = gy * CELL_SIZE;
          const startX = gx * CELL_SIZE;
          for (let y = startY; y < startY + CELL_SIZE; y++) {
            const rowOffset = y * sw;
            for (let x = startX; x < startX + CELL_SIZE; x++) {
              const idx = rowOffset + x;
              if (Math.abs(currGray[idx] - prevGray[idx]) > PIXEL_DIFF_THRESHOLD) {
                activePixels++;
              }
            }
          }

          if (activePixels >= minActivePixelsPerCell) {
            activeGrid[gy * cols + gx] = 1;
            totalActiveCells++;
          }
        }
      }

      prevGray = currGray;

      // Ignore tiny noise or full-frame camera tilt/exposure flashes
      const totalCells = cols * rows;
      if (
        totalActiveCells < MIN_CLUSTER_CELLS ||
        totalActiveCells / totalCells > MAX_FRAME_COVERAGE_RATIO
      ) {
        if (motionBoxRef.current && now - motionBoxRef.current.updatedAt > MOTION_HOLD_MS) {
          motionBoxRef.current = null;
        }
        return;
      }

      // Find largest connected component of active cells (8-connected)
      const visited = new Uint8Array(cols * rows);
      let bestSize = 0;
      let bestMinX = cols;
      let bestMinY = rows;
      let bestMaxX = 0;
      let bestMaxY = 0;

      const queue: number[] = [];
      for (let i = 0; i < activeGrid.length; i++) {
        if (!activeGrid[i] || visited[i]) continue;

        visited[i] = 1;
        queue.length = 0;
        queue.push(i);

        let size = 0;
        let minX = cols;
        let minY = rows;
        let maxX = 0;
        let maxY = 0;

        while (queue.length > 0) {
          const curr = queue.pop()!;
          const gx = curr % cols;
          const gy = Math.floor(curr / cols);
          size++;
          if (gx < minX) minX = gx;
          if (gy < minY) minY = gy;
          if (gx > maxX) maxX = gx;
          if (gy > maxY) maxY = gy;

          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = gx + dx;
              const ny = gy + dy;
              if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
              const nIdx = ny * cols + nx;
              if (activeGrid[nIdx] && !visited[nIdx]) {
                visited[nIdx] = 1;
                queue.push(nIdx);
              }
            }
          }
        }

        if (size > bestSize) {
          bestSize = size;
          bestMinX = minX;
          bestMinY = minY;
          bestMaxX = maxX;
          bestMaxY = maxY;
        }
      }

      if (bestSize < MIN_CLUSTER_CELLS) {
        if (motionBoxRef.current && now - motionBoxRef.current.updatedAt > MOTION_HOLD_MS) {
          motionBoxRef.current = null;
        }
        return;
      }

      const scaleX = vw / sw;
      const scaleY = vh / sh;
      const padCells = 0.6;
      const rawX = Math.max(0, (bestMinX - padCells) * CELL_SIZE * scaleX);
      const rawY = Math.max(0, (bestMinY - padCells) * CELL_SIZE * scaleY);
      const rawX2 = Math.min(vw, (bestMaxX + 1 + padCells) * CELL_SIZE * scaleX);
      const rawY2 = Math.min(vh, (bestMaxY + 1 + padCells) * CELL_SIZE * scaleY);

      const target: VideoBox = {
        x: rawX,
        y: rawY,
        width: Math.max(40, rawX2 - rawX),
        height: Math.max(40, rawY2 - rawY),
      };

      const prev = motionBoxRef.current;
      if (prev && now - prev.updatedAt < MOTION_HOLD_MS) {
        const alpha = 0.38;
        motionBoxRef.current = {
          x: prev.x + (target.x - prev.x) * alpha,
          y: prev.y + (target.y - prev.y) * alpha,
          width: prev.width + (target.width - prev.width) * alpha,
          height: prev.height + (target.height - prev.height) * alpha,
          updatedAt: now,
        };
      } else {
        motionBoxRef.current = {
          ...target,
          updatedAt: now,
        };
      }
    }, 66);

    return () => {
      clearInterval(interval);
      motionBoxRef.current = null;
    };
  }, [videoRef, faceBoxRef, enabled]);

  return { motionBoxRef };
}
