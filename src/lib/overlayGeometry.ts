export type VideoBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * Gemini 2D bounding box format: [ymin, xmin, ymax, xmax] normalized to 0..1000
 */
export type NormalizedBox = [number, number, number, number];

export type CanvasBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function isValidNormalizedBox(value: unknown): value is NormalizedBox {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const nums = value.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return false;
  const [ymin, xmin, ymax, xmax] = nums;
  if (ymin < 0 || xmin < 0 || ymax > 1000 || xmax > 1000) return false;
  if (ymax - ymin < 12 || xmax - xmin < 12) return false;
  return true;
}

export function normalizeBoxCandidate(value: unknown): NormalizedBox | null {
  if (!isValidNormalizedBox(value)) return null;
  return [
    Math.max(0, Math.min(1000, Number(value[0]))),
    Math.max(0, Math.min(1000, Number(value[1]))),
    Math.max(0, Math.min(1000, Number(value[2]))),
    Math.max(0, Math.min(1000, Number(value[3]))),
  ];
}

export function getObjectCoverMetrics(
  videoWidth: number,
  videoHeight: number,
  containerWidth: number,
  containerHeight: number
) {
  const scale = Math.max(containerWidth / videoWidth, containerHeight / videoHeight);
  const renderedWidth = videoWidth * scale;
  const renderedHeight = videoHeight * scale;
  const offsetX = (containerWidth - renderedWidth) / 2;
  const offsetY = (containerHeight - renderedHeight) / 2;
  return { scale, offsetX, offsetY, renderedWidth, renderedHeight };
}

export function mapVideoBoxToCanvas(
  box: VideoBox,
  videoWidth: number,
  videoHeight: number,
  canvasWidth: number,
  canvasHeight: number
): CanvasBox | null {
  if (videoWidth <= 0 || videoHeight <= 0 || canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const { scale, offsetX, offsetY } = getObjectCoverMetrics(
    videoWidth,
    videoHeight,
    canvasWidth,
    canvasHeight
  );
  return {
    x: offsetX + box.x * scale,
    y: offsetY + box.y * scale,
    width: box.width * scale,
    height: box.height * scale,
  };
}

export function mapNormalizedBoxToCanvas(
  box: NormalizedBox,
  videoWidth: number,
  videoHeight: number,
  canvasWidth: number,
  canvasHeight: number
): CanvasBox | null {
  if (videoWidth <= 0 || videoHeight <= 0 || canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const [ymin, xmin, ymax, xmax] = box;
  const videoBox: VideoBox = {
    x: (xmin / 1000) * videoWidth,
    y: (ymin / 1000) * videoHeight,
    width: ((xmax - xmin) / 1000) * videoWidth,
    height: ((ymax - ymin) / 1000) * videoHeight,
  };
  return mapVideoBoxToCanvas(videoBox, videoWidth, videoHeight, canvasWidth, canvasHeight);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpBox(current: CanvasBox, target: CanvasBox, t: number): CanvasBox {
  return {
    x: lerp(current.x, target.x, t),
    y: lerp(current.y, target.y, t),
    width: lerp(current.width, target.width, t),
    height: lerp(current.height, target.height, t),
  };
}
