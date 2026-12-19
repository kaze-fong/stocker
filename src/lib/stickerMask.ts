import { NormalizedBox } from "@/lib/overlayGeometry";

export type StickerMaskAssets = {
  fillCanvas: HTMLCanvasElement;
  outlineCanvas: HTMLCanvasElement;
  width: number;
  height: number;
};

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function buildAssetsFromBinaryMask(
  bin: Uint8Array,
  w: number,
  h: number
): StickerMaskAssets | null {
  let insideCount = 0;
  for (let i = 0; i < bin.length; i++) insideCount += bin[i];
  if (insideCount < 60) return null;

  const fillCanvas = document.createElement("canvas");
  fillCanvas.width = w;
  fillCanvas.height = h;
  const fillCtx = fillCanvas.getContext("2d");
  if (!fillCtx) return null;

  const fillData = fillCtx.createImageData(w, h);
  for (let i = 0, p = 0; i < bin.length; i++, p += 4) {
    if (bin[i]) {
      fillData.data[p] = 255;
      fillData.data[p + 1] = 255;
      fillData.data[p + 2] = 255;
      fillData.data[p + 3] = 255;
    }
  }
  fillCtx.putImageData(fillData, 0, 0);

  // Build crisp 3px exterior die-cut sticker perimeter hugging the exact silhouette
  const radius = 3;
  const outlineCanvas = document.createElement("canvas");
  outlineCanvas.width = w;
  outlineCanvas.height = h;
  const outlineCtx = outlineCanvas.getContext("2d");
  if (!outlineCtx) return null;

  const outData = outlineCtx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (bin[idx]) continue;

      let nearEdge = false;
      for (let dy = -radius; dy <= radius && !nearEdge; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        const row = ny * w;
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy > radius * radius) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (bin[row + nx]) {
            nearEdge = true;
            break;
          }
        }
      }

      if (nearEdge) {
        const p = idx * 4;
        outData.data[p] = 255;
        outData.data[p + 1] = 255;
        outData.data[p + 2] = 255;
        outData.data[p + 3] = 255;
      }
    }
  }
  outlineCtx.putImageData(outData, 0, 0);

  return { fillCanvas, outlineCanvas, width: w, height: h };
}

/**
 * Decodes a Gemini segmentation mask PNG (grayscale probability map 0..255)
 * into fillCanvas + outlineCanvas.
 */
export async function buildStickerMaskAssets(
  rawMask: string
): Promise<StickerMaskAssets | null> {
  if (!rawMask || typeof document === "undefined") return null;

  const src = rawMask.startsWith("data:")
    ? rawMask
    : `data:image/png;base64,${rawMask}`;

  try {
    const img = await loadImage(src);
    const w = 160;
    const h = 160;

    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = w;
    srcCanvas.height = h;
    const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
    if (!srcCtx) return null;

    srcCtx.drawImage(img, 0, 0, w, h);
    const pixels = srcCtx.getImageData(0, 0, w, h).data;

    const bin = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < bin.length; i++, p += 4) {
      const lum = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3;
      bin[i] = pixels[p + 3] > 0 && lum >= 120 ? 1 : 0;
    }

    return buildAssetsFromBinaryMask(bin, w, h);
  } catch (err) {
    console.warn("Failed to decode sticker segmentation mask:", err);
    return null;
  }
}

/**
 * Fast (~2ms) client-side edge-aware foreground cutout directly from the live video crop.
 * Flood-fills background from all 4 border edges using color similarity + Sobel edge barrier,
 * carving away desk/shirt corners to hug the object's real physical silhouette (e.g., 3D cube hexagon).
 */
export function extractClientStickerMask(
  video: HTMLVideoElement,
  box: NormalizedBox
): StickerMaskAssets | null {
  if (
    typeof document === "undefined" ||
    video.readyState < 2 ||
    video.videoWidth === 0 ||
    video.videoHeight === 0
  ) {
    return null;
  }

  const w = 128;
  const h = 128;
  const [ymin, xmin, ymax, xmax] = box;
  const vx = (xmin / 1000) * video.videoWidth;
  const vy = (ymin / 1000) * video.videoHeight;
  const vw = Math.max(8, ((xmax - xmin) / 1000) * video.videoWidth);
  const vh = Math.max(8, ((ymax - ymin) / 1000) * video.videoHeight);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, vx, vy, vw, vh, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const total = w * h;

  // 1. Grayscale luminance + Sobel edge magnitude
  const gray = new Uint8Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }

  const grad = new Float32Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -gray[row - w + x - 1] +
        gray[row - w + x + 1] -
        2 * gray[row + x - 1] +
        2 * gray[row + x + 1] -
        gray[row + w + x - 1] +
        gray[row + w + x + 1];
      const gy =
        -gray[row - w + x - 1] -
        2 * gray[row - w + x] -
        gray[row - w + x + 1] +
        gray[row + w + x - 1] +
        2 * gray[row + w + x] +
        gray[row + w + x + 1];
      grad[row + x] = Math.hypot(gx, gy) * 0.25;
    }
  }

  // 2. Edge-stopped BFS flood-fill from all 4 border edges
  const bg = new Uint8Array(total);
  const seedR = new Uint8Array(total);
  const seedG = new Uint8Array(total);
  const seedB = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueBorder = (x: number, y: number) => {
    const idx = y * w + x;
    if (bg[idx]) return;
    bg[idx] = 1;
    const p = idx * 4;
    seedR[idx] = data[p];
    seedG[idx] = data[p + 1];
    seedB[idx] = data[p + 2];
    queue[tail++] = idx;
  };

  for (let x = 0; x < w; x++) {
    enqueueBorder(x, 0);
    enqueueBorder(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    enqueueBorder(0, y);
    enqueueBorder(w - 1, y);
  }

  const dirs = [-1, 1, -w, w];
  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % w;
    const cy = Math.floor(curr / w);
    const cp = curr * 4;
    const cr = data[cp];
    const cg = data[cp + 1];
    const cb = data[cp + 2];
    const sr = seedR[curr];
    const sg = seedG[curr];
    const sb = seedB[curr];

    for (let d = 0; d < 4; d++) {
      const next = curr + dirs[d];
      if (next < 0 || next >= total || bg[next]) continue;
      const nx = next % w;
      const ny = Math.floor(next / w);
      if (Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;

      // Stop at physical object boundaries (including shaded lower edges on the desk)
      if (grad[next] > 16) continue;

      const np = next * 4;
      const nr = data[np];
      const ng = data[np + 1];
      const nb = data[np + 2];

      const stepDist =
        Math.abs(nr - cr) + Math.abs(ng - cg) + Math.abs(nb - cb);
      const seedDist =
        Math.abs(nr - sr) + Math.abs(ng - sg) + Math.abs(nb - sb);

      if (stepDist < 22 && seedDist < 48) {
        bg[next] = 1;
        seedR[next] = sr;
        seedG[next] = sg;
        seedB[next] = sb;
        queue[tail++] = next;
      }
    }
  }

  // 3. Extract largest connected foreground component (keeps the main object, drops noise)
  const visited = new Uint8Array(total);
  let bestPixels: number[] = [];
  const compQueue: number[] = [];

  for (let i = 0; i < total; i++) {
    if (bg[i] || visited[i]) continue;
    visited[i] = 1;
    compQueue.length = 0;
    compQueue.push(i);
    const pixels: number[] = [];

    while (compQueue.length > 0) {
      const curr = compQueue.pop()!;
      pixels.push(curr);
      const cx = curr % w;
      const cy = Math.floor(curr / w);
      for (let d = 0; d < 4; d++) {
        const next = curr + dirs[d];
        if (next < 0 || next >= total || bg[next] || visited[next]) continue;
        const nx = next % w;
        const ny = Math.floor(next / w);
        if (Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;
        visited[next] = 1;
        compQueue.push(next);
      }
    }

    if (pixels.length > bestPixels.length) {
      bestPixels = pixels;
    }
  }

  const coverage = bestPixels.length / total;
  // Require a meaningful silhouette (carved away at least ~6% corners, kept at least 18% object)
  if (coverage < 0.18 || coverage > 0.94) {
    return null;
  }

  const fg = new Uint8Array(total);
  for (let i = 0; i < bestPixels.length; i++) {
    fg[bestPixels[i]] = 1;
  }

  // 4. Fill interior holes (flood-fill exterior from border on !fg)
  const exterior = new Uint8Array(total);
  head = 0;
  tail = 0;
  const enqueueExt = (idx: number) => {
    if (fg[idx] || exterior[idx]) return;
    exterior[idx] = 1;
    queue[tail++] = idx;
  };
  for (let x = 0; x < w; x++) {
    enqueueExt(x);
    enqueueExt((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    enqueueExt(y * w);
    enqueueExt(y * w + (w - 1));
  }
  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % w;
    const cy = Math.floor(curr / w);
    for (let d = 0; d < 4; d++) {
      const next = curr + dirs[d];
      if (next < 0 || next >= total || fg[next] || exterior[next]) continue;
      const nx = next % w;
      const ny = Math.floor(next / w);
      if (Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;
      exterior[next] = 1;
      queue[tail++] = next;
    }
  }

  // Keep the 128x128 mask aligned back to the inner box (strip the 4% border padding)
  const solidFg = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    solidFg[i] = exterior[i] ? 0 : 1;
  }

  // Light 1-pass morphological closing (dilate then erode) to smooth jagged stair-step edges
  const dilated = new Uint8Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      if (
        solidFg[row + x] ||
        solidFg[row + x - 1] ||
        solidFg[row + x + 1] ||
        solidFg[row - w + x] ||
        solidFg[row + w + x]
      ) {
        dilated[row + x] = 1;
      }
    }
  }
  const smoothed = new Uint8Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      if (
        dilated[row + x] &&
        dilated[row + x - 1] &&
        dilated[row + x + 1] &&
        dilated[row - w + x] &&
        dilated[row + w + x]
      ) {
        smoothed[row + x] = 1;
      }
    }
  }

  return buildAssetsFromBinaryMask(smoothed, w, h);
}
