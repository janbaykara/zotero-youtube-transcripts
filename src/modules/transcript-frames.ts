import type {
  EmbeddedTranscriptData,
  TranscriptFrame,
} from "../transcript/embedded-data";
import {
  extractFramesFromHtml,
  htmlHasTranscriptFrame,
  insertTranscriptFrameInHtml,
  removeTranscriptFrameFromHtml,
  stripAllTranscriptFramesFromHtml,
  stripTranscriptFrameAnnotationChrome,
} from "../transcript/frames-html";
import type { TranscriptPdfFrameInput } from "../transcript/format-pdf";
import {
  deleteFrameImageAnnotation,
  findFrameHostPdf,
  listPdfFrameAnnotations,
  sealFrameAnnotationCaches,
  syncPdfFrameAnnotations,
  updateFrameImageAnnotation,
  type FrameAnnotationMeta,
  type FrameLayoutPlacement,
} from "./transcript-frame-annotations";
import {
  isFramesPdfAttachment,
  parentItemForFrames,
} from "./transcript-frames-pdf";
import {
  isTranscriptPdfAttachment,
  readTranscriptPdfEmbed,
  rebuildTranscriptPdfWithFrames,
  waitForTranscriptPdfFrames,
} from "./transcript-pdf";
import {
  readTranscriptAttachmentData,
  readTranscriptAttachmentHtml,
} from "./transcript-attachment";
import { withReadersSuspended } from "./suspend-pdf-readers";

export type { TranscriptFrame };
export {
  extractFramesFromHtml,
  htmlHasTranscriptFrame,
  insertTranscriptFrameInHtml,
  removeTranscriptFrameFromHtml,
  snapOffsetToCaptionLine,
  stripAllTranscriptFramesFromHtml,
  stripTranscriptFrameAnnotationChrome,
  stripTranscriptFrameFigcaptions,
} from "../transcript/frames-html";

/** Always an 8-char Zotero object key — doubles as the image annotation key. */
export function generateFrameId(): string {
  try {
    const utilities = Zotero as unknown as {
      DataObjectUtilities?: { generateKey?: () => string };
      Utilities?: { generateObjectKey?: () => string };
    };
    const key =
      utilities.DataObjectUtilities?.generateKey?.() ||
      utilities.Utilities?.generateObjectKey?.();
    if (typeof key === "string" && /^[A-Z0-9]{8}$/i.test(key)) return key;
  } catch {
    // fall through
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

async function requireParent(attachment: Zotero.Item): Promise<Zotero.Item> {
  const parent = parentItemForFrames(attachment);
  if (!parent) throw new Error("Transcript PDF requires a parent item");
  return parent;
}

async function readCaptionData(
  attachment: Zotero.Item,
): Promise<EmbeddedTranscriptData> {
  if (isTranscriptPdfAttachment(attachment)) {
    const embed = await readTranscriptPdfEmbed(attachment);
    if (!embed) throw new Error("Failed to parse transcript PDF");
    return {
      videoId: embed.videoId,
      title: embed.title,
      url: embed.url,
      lines: embed.lines,
    };
  }
  const data = await readTranscriptAttachmentData(attachment);
  if (!data) throw new Error("Failed to parse transcript attachment");
  if (data.frames) {
    const { frames: _drop, ...rest } = data;
    return rest;
  }
  return data;
}

function placementMapFromLayout(
  layoutFrames: Array<{
    id: string;
    pageIndex: number;
    imageRect: [number, number, number, number];
  }>,
): Map<string, FrameLayoutPlacement> {
  const map = new Map<string, FrameLayoutPlacement>();
  for (const f of layoutFrames) {
    map.set(f.id, { pageIndex: f.pageIndex, imageRect: f.imageRect });
  }
  return map;
}

async function listExistingFrames(
  attachment: Zotero.Item,
): Promise<
  Array<TranscriptFrame & FrameAnnotationMeta & { pageIndex: number }>
> {
  const pdf = isFrameHost(attachment)
    ? attachment
    : findFrameHostPdf(attachment);
  if (!pdf) return [];
  return listPdfFrameAnnotations(pdf);
}

function isFrameHost(item: Zotero.Item): boolean {
  return isTranscriptPdfAttachment(item) || isFramesPdfAttachment(item);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Locked sequence so sidebar thumbnails cannot race the PDF rewrite:
 * 0) close any open readers for this PDF (they page-crop stale pages into
 *    Area thumbnails when Watch snapshots while the reader is open)
 * 1) rebuild PDF bytes on disk
 * 2) wait until embed lists every frame page
 * 3) sync annotation positions
 * 4) seal caches from captured PNGs
 * 5) reopen readers; seal once more after they settle
 */
async function commitFramesToTranscriptPdf(
  host: Zotero.Item,
  nextFrames: TranscriptPdfFrameInput[],
  metaById: Map<string, FrameAnnotationMeta>,
): Promise<Zotero.Item> {
  const attachment = await withReadersSuspended(host.id, async () => {
    const rebuilt = await rebuildTranscriptPdfWithFrames(host, nextFrames);
    if (!rebuilt) throw new Error("Failed to rebuild transcript PDF");

    const ready = await waitForTranscriptPdfFrames(
      rebuilt.attachment,
      nextFrames.map((f) => f.id),
    );
    const layoutFrames = ready?.layout.frames ?? rebuilt.layout.frames;
    const placement = placementMapFromLayout(layoutFrames);

    await syncPdfFrameAnnotations(
      rebuilt.attachment,
      nextFrames,
      metaById,
      placement,
    );
    await sealFrameAnnotationCaches(rebuilt.attachment, nextFrames);
    return rebuilt.attachment;
  });
  // Reopen can still trigger a page-crop; win with our captured PNGs.
  await delay(200);
  await sealFrameAnnotationCaches(attachment, nextFrames);
  return attachment;
}

/**
 * Persist a captured frame on the unified transcript PDF as page content +
 * a standard image annotation. Color/comment live only on the annotation.
 */
export async function writeTranscriptFrame(
  attachment: Zotero.Item,
  frame: TranscriptFrame,
  meta: FrameAnnotationMeta = {},
): Promise<EmbeddedTranscriptData> {
  await requireParent(attachment);
  const host = isTranscriptPdfAttachment(attachment)
    ? attachment
    : findFrameHostPdf(attachment);
  if (!host || !isTranscriptPdfAttachment(host)) {
    throw new Error("Unified transcript PDF missing — open Watch to migrate");
  }

  const existing = await listPdfFrameAnnotations(host);
  const nextFrames: TranscriptPdfFrameInput[] = [
    ...existing
      .filter((f) => f.id !== frame.id)
      .map((f) => ({
        id: f.id,
        offsetMs: f.offsetMs,
        dataUrl: f.dataUrl,
      })),
    {
      id: frame.id,
      offsetMs: Math.max(0, Math.floor(frame.offsetMs)),
      dataUrl: frame.dataUrl,
    },
  ].sort((a, b) => a.offsetMs - b.offsetMs || a.id.localeCompare(b.id));

  const metaById = new Map<string, FrameAnnotationMeta>();
  for (const f of existing) {
    const m: FrameAnnotationMeta = {};
    if (f.comment) m.comment = f.comment;
    if (f.color) m.color = f.color;
    if (m.comment || m.color) metaById.set(f.id, m);
  }
  metaById.set(frame.id, {
    ...(meta.comment?.trim() ? { comment: meta.comment.trim() } : {}),
    ...(meta.color?.trim() ? { color: meta.color.trim() } : {}),
  });

  const pdf = await commitFramesToTranscriptPdf(host, nextFrames, metaById);
  return readCaptionData(pdf);
}

export async function updateTranscriptFrame(
  attachment: Zotero.Item,
  frameId: string,
  patch: FrameAnnotationMeta,
): Promise<EmbeddedTranscriptData> {
  const pdf = isFrameHost(attachment)
    ? attachment
    : findFrameHostPdf(attachment);
  if (!pdf) throw new Error("Transcript PDF missing");
  await updateFrameImageAnnotation(pdf, frameId, patch);
  return readCaptionData(
    isTranscriptPdfAttachment(attachment) ? attachment : pdf,
  );
}

/**
 * @deprecated HTML no longer stores frames — prefer rebuild via PDF anns.
 */
export async function removeTranscriptFrameFromAttachment(
  attachment: Zotero.Item,
  frameId: string,
): Promise<EmbeddedTranscriptData> {
  if (attachment.attachmentContentType !== "text/html") {
    return readCaptionData(attachment);
  }
  const file = await readTranscriptAttachmentHtml(attachment);
  if (!file) throw new Error("Transcript attachment file missing");
  if (!htmlHasTranscriptFrame(file.html, frameId)) {
    return readCaptionData(attachment);
  }
  const html = removeTranscriptFrameFromHtml(file.html, frameId);
  await Zotero.File.putContentsAsync(file.path, html);
  return readCaptionData(attachment);
}

export async function deleteTranscriptFrame(
  attachment: Zotero.Item,
  frameId: string,
): Promise<EmbeddedTranscriptData> {
  const host = isTranscriptPdfAttachment(attachment)
    ? attachment
    : findFrameHostPdf(attachment);
  if (!host) {
    return readCaptionData(attachment);
  }

  await deleteFrameImageAnnotation(host, frameId);

  if (!isTranscriptPdfAttachment(host)) {
    // Legacy frames-only PDF path — leave rebuild to sync helper.
    return readCaptionData(attachment);
  }

  const remaining = await listPdfFrameAnnotations(host);
  const frames: TranscriptPdfFrameInput[] = remaining
    .filter((f) => f.id !== frameId)
    .map((f) => ({
      id: f.id,
      offsetMs: f.offsetMs,
      dataUrl: f.dataUrl,
    }));
  const metaById = new Map<string, FrameAnnotationMeta>();
  for (const f of remaining) {
    if (f.id === frameId) continue;
    const m: FrameAnnotationMeta = {};
    if (f.comment) m.comment = f.comment;
    if (f.color) m.color = f.color;
    if (m.comment || m.color) metaById.set(f.id, m);
  }

  if (frames.length === 0) {
    const rebuilt = await rebuildTranscriptPdfWithFrames(host, []);
    if (!rebuilt) throw new Error("Failed to rebuild transcript PDF");
    return readCaptionData(rebuilt.attachment);
  }
  const pdf = await commitFramesToTranscriptPdf(host, frames, metaById);
  return readCaptionData(pdf);
}

/**
 * After a PDF image annotation is trashed externally, rebuild page content
 * from remaining annotation cache images and realign pageIndex.
 */
export async function rebuildFramesPdfFromAnnotations(
  pdfAttachment: Zotero.Item,
): Promise<void> {
  const remaining = await listPdfFrameAnnotations(pdfAttachment);
  const frames: TranscriptPdfFrameInput[] = remaining.map((f) => ({
    id: f.id,
    offsetMs: f.offsetMs,
    dataUrl: f.dataUrl,
  }));
  const metaById = new Map<string, FrameAnnotationMeta>();
  for (const f of remaining) {
    const m: FrameAnnotationMeta = {};
    if (f.comment) m.comment = f.comment;
    if (f.color) m.color = f.color;
    if (m.comment || m.color) metaById.set(f.id, m);
  }

  if (isTranscriptPdfAttachment(pdfAttachment)) {
    if (frames.length === 0) {
      await rebuildTranscriptPdfWithFrames(pdfAttachment, []);
      return;
    }
    await commitFramesToTranscriptPdf(pdfAttachment, frames, metaById);
    return;
  }

  // Legacy companion frames PDF — rebuild full-bleed pages only.
  const { ensureFramesPdfAttachment } = await import("./transcript-frames-pdf");
  const { dataUrlDimensions } = await import("../transcript/frames-pdf");
  const parent = parentItemForFrames(pdfAttachment);
  if (!parent) return;
  const pdf = await ensureFramesPdfAttachment(
    parent,
    frames.map((f) => f.dataUrl),
  );
  if (pdf && frames.length > 0) {
    const placement = new Map<string, FrameLayoutPlacement>();
    for (let i = 0; i < frames.length; i++) {
      const dims = dataUrlDimensions(frames[i].dataUrl) || {
        width: 1280,
        height: 720,
      };
      placement.set(frames[i].id, {
        pageIndex: i,
        imageRect: [0, 0, dims.width, dims.height],
      });
    }
    await syncPdfFrameAnnotations(pdf, frames, metaById, placement);
    await sealFrameAnnotationCaches(pdf, frames);
    await delay(120);
    await sealFrameAnnotationCaches(pdf, frames);
  }
}

export async function stripLegacyHtmlFrames(
  attachment: Zotero.Item,
): Promise<boolean> {
  if (attachment.attachmentContentType !== "text/html") return false;
  const file = await readTranscriptAttachmentHtml(attachment);
  if (!file) return false;
  const next = stripAllTranscriptFramesFromHtml(file.html);
  if (next === file.html) return false;
  await Zotero.File.putContentsAsync(file.path, next);
  return true;
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () =>
        reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
  }
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const mime = blob.type || "image/jpeg";
  return `data:${mime};base64,${btoa(binary)}`;
}

export { listExistingFrames };
