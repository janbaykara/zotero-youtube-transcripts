/**
 * Detect letterbox / pillarbox gutters in a captured player frame and crop to
 * the content rectangle. Samples a mid-band so sparse UI chrome in the gutters
 * (title, buttons) does not defeat the dark-column / dark-row heuristics.
 */

export type CropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FrameCropOptions = {
  /** Max luminance (0–255) treated as “dark” gutter. Default 28. */
  darkLuma?: number;
  /** Fraction of sampled pixels that must be dark for a line to count. Default 0.9. */
  darkRatio?: number;
  /** Refuse crops that keep less than this fraction of width/height. Default 0.35. */
  minKeepFraction?: number;
  /** Sample stride in pixels. Default 2. */
  stride?: number;
};

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function columnIsDark(
  data: ArrayLike<number>,
  width: number,
  x: number,
  y0: number,
  y1: number,
  darkLuma: number,
  darkRatio: number,
  stride: number,
): boolean {
  let dark = 0;
  let total = 0;
  for (let y = y0; y < y1; y += stride) {
    const i = (y * width + x) * 4;
    if (luma(data[i], data[i + 1], data[i + 2]) < darkLuma) dark++;
    total++;
  }
  return total > 0 && dark / total >= darkRatio;
}

function rowIsDark(
  data: ArrayLike<number>,
  width: number,
  y: number,
  x0: number,
  x1: number,
  darkLuma: number,
  darkRatio: number,
  stride: number,
): boolean {
  let dark = 0;
  let total = 0;
  for (let x = x0; x < x1; x += stride) {
    const i = (y * width + x) * 4;
    if (luma(data[i], data[i + 1], data[i + 2]) < darkLuma) dark++;
    total++;
  }
  return total > 0 && dark / total >= darkRatio;
}

/**
 * Given RGBA pixel buffer of a player snapshot, return the content crop
 * (excluding black pillarbox / letterbox gutters). Returns the full frame
 * when no reliable gutters are found.
 */
export function findLetterboxCropBounds(
  data: ArrayLike<number>,
  width: number,
  height: number,
  options: FrameCropOptions = {},
): CropRect {
  const darkLuma = options.darkLuma ?? 28;
  const darkRatio = options.darkRatio ?? 0.9;
  const minKeepFraction = options.minKeepFraction ?? 0.35;
  const stride = Math.max(1, options.stride ?? 2);

  if (width < 8 || height < 8 || data.length < width * height * 4) {
    return { x: 0, y: 0, width, height };
  }

  // Mid horizontal band — avoids top title chrome and bottom control bar.
  const y0 = Math.floor(height * 0.38);
  const y1 = Math.max(y0 + 1, Math.floor(height * 0.62));
  // Mid vertical band — avoids side overlays when detecting letterbox bars.
  const x0 = Math.floor(width * 0.38);
  const x1 = Math.max(x0 + 1, Math.floor(width * 0.62));

  let left = 0;
  while (
    left < width / 2 &&
    columnIsDark(data, width, left, y0, y1, darkLuma, darkRatio, stride)
  ) {
    left++;
  }
  let right = width - 1;
  while (
    right > width / 2 &&
    columnIsDark(data, width, right, y0, y1, darkLuma, darkRatio, stride)
  ) {
    right--;
  }

  let top = 0;
  while (
    top < height / 2 &&
    rowIsDark(data, width, top, x0, x1, darkLuma, darkRatio, stride)
  ) {
    top++;
  }
  let bottom = height - 1;
  while (
    bottom > height / 2 &&
    rowIsDark(data, width, bottom, x0, x1, darkLuma, darkRatio, stride)
  ) {
    bottom--;
  }

  const cropW = right - left + 1;
  const cropH = bottom - top + 1;
  if (
    cropW < width * minKeepFraction ||
    cropH < height * minKeepFraction ||
    cropW < 4 ||
    cropH < 4
  ) {
    return { x: 0, y: 0, width, height };
  }

  // No meaningful crop.
  if (left <= 1 && top <= 1 && right >= width - 2 && bottom >= height - 2) {
    return { x: 0, y: 0, width, height };
  }

  return { x: left, y: top, width: cropW, height: cropH };
}

/** Draw `source` into a new canvas cropped to `rect` (JPEG-ready). */
export function cropCanvasToRect(
  doc: Document,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  rect: CropRect,
): HTMLCanvasElement | null {
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.width > sourceWidth ||
    rect.y + rect.height > sourceHeight
  ) {
    return null;
  }
  if (
    rect.x === 0 &&
    rect.y === 0 &&
    rect.width === sourceWidth &&
    rect.height === sourceHeight
  ) {
    return null; // signal: no crop needed
  }
  const canvas = doc.createElement("canvas");
  canvas.width = rect.width;
  canvas.height = rect.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(
    source,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    0,
    0,
    rect.width,
    rect.height,
  );
  return canvas;
}
