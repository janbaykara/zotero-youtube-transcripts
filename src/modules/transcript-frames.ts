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
import {
  deleteFrameImageAnnotation,
  listPdfFrameAnnotations,
  syncPdfFrameAnnotations,
  updateFrameImageAnnotation,
  type FrameAnnotationMeta,
} from "./transcript-frame-annotations";
import {
  ensureFramesPdfAttachment,
  findFramesPdfAttachment,
  parentItemForFrames,
} from "./transcript-frames-pdf";
import {
  readTranscriptAttachmentData,
  readTranscriptAttachmentHtml,
} from "./transcript-attachment";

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
  if (!parent) throw new Error("Frames PDF requires a parent item");
  return parent;
}

async function readCaptionData(
  attachment: Zotero.Item,
): Promise<EmbeddedTranscriptData> {
  const data = await readTranscriptAttachmentData(attachment);
  if (!data) throw new Error("Failed to parse transcript attachment");
  // Captions-only — drop any legacy frames from the in-memory view.
  if (data.frames) {
    const { frames: _drop, ...rest } = data;
    return rest;
  }
  return data;
}

/**
 * Persist a captured frame on the companion PDF as a standard image annotation.
 * Does not write into the HTML transcript.
 */
export async function writeTranscriptFrame(
  attachment: Zotero.Item,
  frame: TranscriptFrame,
  meta: FrameAnnotationMeta = {},
): Promise<EmbeddedTranscriptData> {
  const parent = await requireParent(attachment);
  const existingPdf = findFramesPdfAttachment(parent);
  const existing = existingPdf
    ? await listPdfFrameAnnotations(existingPdf)
    : [];

  const nextFrames: TranscriptFrame[] = [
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

  const pdf = await ensureFramesPdfAttachment(
    parent,
    nextFrames.map((f) => f.dataUrl),
  );
  if (!pdf) throw new Error("Failed to create frames PDF");
  await syncPdfFrameAnnotations(pdf, nextFrames, metaById);

  // Best-effort: drop any leftover legacy HTML frame rows.
  try {
    await stripLegacyHtmlFrames(attachment);
  } catch (err) {
    ztoolkit.log("writeTranscriptFrame: HTML strip failed", err);
  }

  return readCaptionData(attachment);
}

export async function updateTranscriptFrame(
  attachment: Zotero.Item,
  frameId: string,
  patch: FrameAnnotationMeta,
): Promise<EmbeddedTranscriptData> {
  const parent = await requireParent(attachment);
  const pdf = findFramesPdfAttachment(parent);
  if (!pdf) throw new Error("Frames PDF missing");
  await updateFrameImageAnnotation(pdf, frameId, patch);
  return readCaptionData(attachment);
}

/**
 * @deprecated HTML no longer stores frames — prefer rebuild via PDF anns.
 */
export async function removeTranscriptFrameFromAttachment(
  attachment: Zotero.Item,
  frameId: string,
): Promise<EmbeddedTranscriptData> {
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
  const parent = await requireParent(attachment);
  await deleteFrameImageAnnotation(attachment, frameId);

  const pdf = findFramesPdfAttachment(parent);
  const remaining = pdf ? await listPdfFrameAnnotations(pdf) : [];
  const frames: TranscriptFrame[] = remaining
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

  const nextPdf = await ensureFramesPdfAttachment(
    parent,
    frames.map((f) => f.dataUrl),
  );
  if (nextPdf && frames.length > 0) {
    await syncPdfFrameAnnotations(nextPdf, frames, metaById);
  }

  try {
    await stripLegacyHtmlFrames(attachment);
  } catch {
    // ignore
  }

  return readCaptionData(attachment);
}

/**
 * After a PDF image annotation is trashed externally, rebuild the PDF pages
 * from remaining annotation cache images and realign pageIndex.
 */
export async function rebuildFramesPdfFromAnnotations(
  pdfAttachment: Zotero.Item,
): Promise<void> {
  const parent = parentItemForFrames(pdfAttachment);
  if (!parent) return;
  const remaining = await listPdfFrameAnnotations(pdfAttachment);
  const frames: TranscriptFrame[] = remaining.map((f) => ({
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
  const pdf = await ensureFramesPdfAttachment(
    parent,
    frames.map((f) => f.dataUrl),
  );
  if (pdf && frames.length > 0) {
    await syncPdfFrameAnnotations(pdf, frames, metaById);
  }
}

export async function stripLegacyHtmlFrames(
  attachment: Zotero.Item,
): Promise<boolean> {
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
