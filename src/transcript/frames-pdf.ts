import { PDFDocument } from "pdf-lib";

export type FramesPdfImage = {
  /** JPEG or PNG bytes. */
  bytes: Uint8Array;
  mime: "image/jpeg" | "image/png";
};

function decodeDataUrl(dataUrl: string): FramesPdfImage | null {
  const match = /^data:(image\/(?:jpeg|jpg|png));base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  const mimeRaw = match[1].toLowerCase();
  const mime: "image/jpeg" | "image/png" =
    mimeRaw === "image/png" ? "image/png" : "image/jpeg";
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes, mime };
  } catch {
    return null;
  }
}

/**
 * Build a PDF with one full-bleed page per frame image (JPEG/PNG).
 * Returns `null` when there are no images (caller should remove the attachment).
 */
export async function buildFramesPdf(
  images: FramesPdfImage[],
): Promise<Uint8Array | null> {
  if (images.length === 0) return null;
  const doc = await PDFDocument.create();
  for (const image of images) {
    const embedded =
      image.mime === "image/png"
        ? await doc.embedPng(image.bytes)
        : await doc.embedJpg(image.bytes);
    const page = doc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height,
    });
  }
  return doc.save();
}

/** Convenience: build from data URLs (skips invalid entries). */
export async function buildFramesPdfFromDataUrls(
  dataUrls: string[],
): Promise<Uint8Array | null> {
  const images: FramesPdfImage[] = [];
  for (const url of dataUrls) {
    const decoded = decodeDataUrl(url);
    if (decoded) images.push(decoded);
  }
  return buildFramesPdf(images);
}

/** Read pixel size from JPEG/PNG bytes without a DOM Image. */
export function readImageDimensions(
  bytes: Uint8Array,
  mime: "image/jpeg" | "image/png",
): { width: number; height: number } | null {
  if (mime === "image/png") {
    // IHDR: signature(8) + len(4) + "IHDR"(4) + width(4) + height(4)
    if (bytes.length < 24) return null;
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
    const width =
      (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
    const height =
      (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // JPEG: scan for SOF0–SOF3 / SOF5–SOF7 / SOF9–SOF11 / SOF13–SOF15
  for (let i = 0; i < bytes.length - 8; i++) {
    if (bytes[i] !== 0xff) continue;
    const marker = bytes[i + 1];
    if (marker === 0xd8 || marker === 0xd9) continue; // SOI/EOI
    if (marker >= 0xd0 && marker <= 0xd7) continue; // RSTn
    if (marker === 0x01) continue; // TEM
    if (marker === 0x00) continue;
    // Markers with length
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      const height = (bytes[i + 5] << 8) | bytes[i + 6];
      const width = (bytes[i + 7] << 8) | bytes[i + 8];
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    if (i + 3 >= bytes.length) break;
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2) break;
    i += len + 1; // loop +1 → skip segment
  }
  return null;
}

export function dataUrlDimensions(
  dataUrl: string,
): { width: number; height: number } | null {
  const decoded = decodeDataUrl(dataUrl);
  if (!decoded) return null;
  return readImageDimensions(decoded.bytes, decoded.mime);
}

export { decodeDataUrl as decodeFrameDataUrl };
