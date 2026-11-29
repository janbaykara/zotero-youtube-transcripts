import type { TranscriptFrame } from "../transcript/embedded-data";
import type { PdfRect } from "../transcript/format-pdf";
import {
  dataUrlDimensions as dataUrlDimensionsFromBytes,
  decodeFrameDataUrl,
} from "../transcript/frames-pdf";
import { formatTimestamp } from "../transcript/timestamp";
import {
  findFramesPdfAttachment,
  isFramesPdfAttachment,
  parentItemForFrames,
} from "./transcript-frames-pdf";
import {
  isTranscriptPdfAttachment,
} from "./transcript-pdf";
import { findTranscriptAttachment } from "./youtube-item";

/** Standard Zotero Area annotations on the transcript (or legacy frames) PDF. */
export const FRAME_ANNOTATION_TYPE = "image" as const;

/** PDF that hosts frame image annotations (unified transcript or legacy frames). */
export function isFrameHostPdfAttachment(
  item: Zotero.Item | null | undefined,
): boolean {
  return isTranscriptPdfAttachment(item) || isFramesPdfAttachment(item);
}

/** Resolve the PDF that should hold frame image annotations for an item. */
export function findFrameHostPdf(
  item: Zotero.Item,
): Zotero.Item | null {
  const parent = parentItemForFrames(item);
  if (!parent) {
    return isFrameHostPdfAttachment(item) ? item : null;
  }
  const transcript = findTranscriptAttachment(parent);
  if (transcript && isTranscriptPdfAttachment(transcript)) return transcript;
  if (isTranscriptPdfAttachment(item)) return item;
  return findFramesPdfAttachment(parent);
}

export type FrameAnnotationMeta = {
  comment?: string;
  color?: string;
};

export type PdfFrameRecord = TranscriptFrame & FrameAnnotationMeta & {
  pageIndex: number;
};

function annotationKeyForFrame(frameId: string): string {
  if (/^[A-Z0-9]{8}$/i.test(frameId)) return frameId;
  try {
    const utilities = Zotero as unknown as {
      DataObjectUtilities?: { generateKey?: () => string };
      Utilities?: { generateObjectKey?: () => string };
    };
    return (
      utilities.DataObjectUtilities?.generateKey?.() ||
      utilities.Utilities?.generateObjectKey?.() ||
      frameId.slice(0, 8).padEnd(8, "0")
    );
  } catch {
    return frameId.slice(0, 8).padEnd(8, "0");
  }
}

/**
 * PDF annotations require `PPPPP|OOOOOO|TTTTT` (page | char-offset | y-from-top).
 * We encode video time as seconds in OOOOOO and leftover ms in TTTTT (full-bleed
 * snapshots don't need a real y-from-top).
 */
export function sortIndexForOffset(
  offsetMs: number,
  pageIndex = 0,
): string {
  const ms = Math.max(0, Math.floor(offsetMs));
  const page = Math.max(0, Math.floor(pageIndex));
  const seconds = Math.min(999999, Math.floor(ms / 1000));
  const remMs = Math.min(99999, ms % 1000);
  return (
    `${String(page).padStart(5, "0")}` +
    `|${String(seconds).padStart(6, "0")}` +
    `|${String(remMs).padStart(5, "0")}`
  );
}

export function offsetMsFromSortIndex(
  sortIndex: string | null | undefined,
): number {
  const raw = String(sortIndex || "").trim();
  // PDF form: page|seconds|msRemainder (our encoding).
  const pdf = /^(\d{5})\|(\d{6})\|(\d{5})$/.exec(raw);
  if (pdf) {
    return parseInt(pdf[2], 10) * 1000 + parseInt(pdf[3], 10);
  }
  // Legacy HTML-style numeric sortIndex.
  if (/^\d+$/.test(raw)) return Math.max(0, parseInt(raw, 10) || 0);
  const match = raw.match(/(\d+)/);
  return match ? Math.max(0, parseInt(match[1], 10) || 0) : 0;
}

/** Frame pages are full-bleed — default rect is the entire page. */
function imagePosition(
  pageIndex: number,
  width: number,
  height: number,
  rect?: PdfRect,
): object {
  const rects = rect
    ? [rect]
    : [[0, 0, Math.max(1, width), Math.max(1, height)]];
  return { pageIndex, rects };
}

function readMeta(item: Zotero.Item): FrameAnnotationMeta {
  const meta: FrameAnnotationMeta = {};
  const comment = String(item.annotationComment || "").trim();
  const color = String(item.annotationColor || "").trim();
  if (comment) meta.comment = comment;
  if (color) meta.color = color;
  return meta;
}

async function loadAnnotations(attachment: Zotero.Item): Promise<Zotero.Item[]> {
  try {
    await attachment.loadDataType?.("childItems");
  } catch {
    // ignore
  }
  try {
    return (attachment.getAnnotations?.(false) || []).filter((a) => !a.deleted);
  } catch {
    return [];
  }
}

/** Legacy HTML note position targeting a durable frame row. */
function isLegacyHtmlFrameNote(item: Zotero.Item): boolean {
  if ((item.annotationType as string) !== "note") return false;
  const pos = String(item.annotationPosition || "");
  return pos.includes("yt-transcript-frame");
}

/**
 * True for image annotations on the frames PDF, or legacy HTML frame notes /
 * unsupported HTML image anns (for purge / sync filtering).
 */
export function isFrameAnnotation(item: Zotero.Item): boolean {
  if (!item?.isAnnotation?.()) return false;
  const type = item.annotationType as string;
  if (type === FRAME_ANNOTATION_TYPE) return true;
  if (type === "note") return isLegacyHtmlFrameNote(item);
  return false;
}

/** Image annotation that belongs on the transcript or legacy frames PDF. */
export function isPdfFrameImageAnnotation(item: Zotero.Item): boolean {
  if (!item?.isAnnotation?.()) return false;
  if ((item.annotationType as string) !== FRAME_ANNOTATION_TYPE) return false;
  const parentID =
    (item as { parentItemID?: number | false }).parentItemID ||
    item.parentID ||
    null;
  if (typeof parentID !== "number" || parentID <= 0) return false;
  const parent = Zotero.Items.get(parentID);
  return isFrameHostPdfAttachment(parent);
}

async function dataUrlDimensions(
  dataUrl: string,
): Promise<{ width: number; height: number }> {
  const fromBytes = dataUrlDimensionsFromBytes(dataUrl);
  if (fromBytes) return fromBytes;

  // Fallback: DOM Image (may fail in non-HTML chrome documents).
  try {
    const doc =
      (typeof document !== "undefined" && document) ||
      ztoolkit.getGlobal("document");
    return await new Promise((resolve, reject) => {
      const img = (doc as Document).createElementNS
        ? (doc as Document).createElementNS(
            "http://www.w3.org/1999/xhtml",
            "img",
          )
        : (doc as Document).createElement("img");
      img.onload = () =>
        resolve({
          width: Math.max(1, (img as HTMLImageElement).naturalWidth || 1),
          height: Math.max(1, (img as HTMLImageElement).naturalHeight || 1),
        });
      img.onerror = () =>
        reject(new Error("Failed to measure frame image dimensions"));
      (img as HTMLImageElement).src = dataUrl;
    });
  } catch {
    // Last resort — still produce a valid full-page rect.
    return { width: 1280, height: 720 };
  }
}

async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  if (/^data:image\/png;base64,/i.test(dataUrl)) {
    const decoded = decodeFrameDataUrl(dataUrl);
    if (decoded) {
      const copy = new Uint8Array(decoded.bytes.byteLength);
      copy.set(decoded.bytes);
      return new Blob([copy], { type: "image/png" });
    }
  }
  const doc =
    (typeof document !== "undefined" && document) ||
    ztoolkit.getGlobal("document");
  const img = (doc as Document).createElement("img");
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to load frame for PNG convert"));
    img.src = dataUrl;
  });
  const canvas = (doc as Document).createElement("canvas");
  canvas.width = Math.max(1, img.naturalWidth || 1);
  canvas.height = Math.max(1, img.naturalHeight || 1);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2d unavailable");
  ctx.drawImage(img, 0, 0);
  if (typeof canvas.toBlob === "function") {
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
        "image/png",
      );
    });
  }
  const data = canvas.toDataURL("image/png");
  const decoded = decodeFrameDataUrl(data);
  if (!decoded) throw new Error("PNG encode failed");
  const copy = new Uint8Array(decoded.bytes.byteLength);
  copy.set(decoded.bytes);
  return new Blob([copy], { type: "image/png" });
}

export async function readAnnotationCacheDataUrl(
  ann: Zotero.Item,
): Promise<string | null> {
  try {
    const path = Zotero.Annotations.getCacheImagePath?.({
      libraryID: ann.libraryID,
      key: ann.key,
    });
    if (!path) return null;
    const has = await Zotero.Annotations.hasCacheImage?.(ann);
    if (has === false) return null;
    const binary = await Zotero.File.getBinaryContentsAsync(path);
    if (typeof binary !== "string" || !binary) return null;
    return `data:image/png;base64,${btoa(binary)}`;
  } catch (err) {
    ztoolkit.log("readAnnotationCacheDataUrl failed", ann.key, err);
    return null;
  }
}

/** List frame image annotations on the companion PDF (sorted by offset). */
export async function listPdfFrameAnnotations(
  pdfAttachment: Zotero.Item,
): Promise<PdfFrameRecord[]> {
  const out: PdfFrameRecord[] = [];
  for (const ann of await loadAnnotations(pdfAttachment)) {
    if ((ann.annotationType as string) !== FRAME_ANNOTATION_TYPE) continue;
    const dataUrl = await readAnnotationCacheDataUrl(ann);
    if (!dataUrl) continue;
    let pageIndex = 0;
    try {
      const pos = JSON.parse(ann.annotationPosition || "{}") as {
        pageIndex?: number;
      };
      if (typeof pos.pageIndex === "number") pageIndex = pos.pageIndex;
    } catch {
      // ignore
    }
    const meta = readMeta(ann);
    out.push({
      id: ann.key,
      offsetMs: offsetMsFromSortIndex(
        String(ann.annotationSortIndex ?? ""),
      ),
      dataUrl,
      pageIndex,
      ...(meta.comment ? { comment: meta.comment } : {}),
      ...(meta.color ? { color: meta.color } : {}),
    });
  }
  out.sort(
    (a, b) => a.offsetMs - b.offsetMs || a.id.localeCompare(b.id),
  );
  return out;
}

/**
 * Purge unsupported frame annotations on the HTML transcript (legacy notes and
 * image anns that crash the snapshot reader).
 */
export async function purgeHtmlFrameAnnotations(
  htmlAttachment: Zotero.Item,
): Promise<Map<string, FrameAnnotationMeta>> {
  const preserved = new Map<string, FrameAnnotationMeta>();
  if (htmlAttachment.attachmentContentType !== "text/html") {
    return preserved;
  }
  const anns = await loadAnnotations(htmlAttachment);
  for (const ann of anns) {
    const type = ann.annotationType as string;
    const isLegacyNote = type === "note" && isLegacyHtmlFrameNote(ann);
    const isImage = type === "image";
    if (!isLegacyNote && !isImage) continue;
    const meta = readMeta(ann);
    if (meta.comment || meta.color) preserved.set(ann.key, meta);
    if (isImage) {
      try {
        await Zotero.Annotations.removeCacheImage?.({
          libraryID: ann.libraryID,
          key: ann.key,
        });
      } catch {
        // cache may already be gone
      }
    }
    try {
      await Zotero.Items.trashTx(ann.id);
      ztoolkit.log(
        "purgeHtmlFrameAnnotations: trashed",
        type,
        ann.key,
        htmlAttachment.id,
      );
    } catch (err) {
      ztoolkit.log("purgeHtmlFrameAnnotations: trash failed", ann.key, err);
    }
  }
  return preserved;
}

/** @deprecated Use purgeHtmlFrameAnnotations. */
export async function purgeUnsupportedImageAnnotations(
  attachment: Zotero.Item,
): Promise<Map<string, FrameAnnotationMeta>> {
  return purgeHtmlFrameAnnotations(attachment);
}

/**
 * Write the captured frame PNG into Zotero's annotation image cache.
 * The sidebar thumbnail reads THIS file — not a live crop of the PDF page.
 * If missing/stale, Zotero (or the reader) may regenerate a page snapshot at
 * `position.rects`, which is how transcript text ends up in the thumbnail
 * while the yellow box correctly outlines the frame.
 */
export async function writeFrameAnnotationCache(
  ann: Zotero.Item,
  dataUrl: string,
): Promise<boolean> {
  try {
    // Drop any reader-generated page crop before writing the real frame.
    try {
      await Zotero.Annotations.removeCacheImage?.({
        libraryID: ann.libraryID,
        key: ann.key,
      });
    } catch {
      // ignore
    }
    const blob = await dataUrlToPngBlob(dataUrl);
    await Zotero.Annotations.saveCacheImage(
      { libraryID: ann.libraryID, key: ann.key },
      blob,
    );
    return true;
  } catch (err) {
    ztoolkit.log("writeFrameAnnotationCache failed", ann.key, err);
    return false;
  }
}

/**
 * Authoritative thumbnail pass: every frame ann gets its captured PNG cache.
 * Call after the PDF is on disk and positions are final — and once more after
 * a short delay to win over the reader regenerating page crops.
 */
export async function sealFrameAnnotationCaches(
  pdfAttachment: Zotero.Item,
  frames: TranscriptFrame[],
): Promise<void> {
  for (const frame of frames) {
    const key = annotationKeyForFrame(frame.id);
    let item: Zotero.Item | false | undefined;
    try {
      item = Zotero.Items.getByLibraryAndKey(pdfAttachment.libraryID, key);
    } catch {
      item = undefined;
    }
    if (!item || !item.isAnnotation?.()) continue;
    if ((item.annotationType as string) !== FRAME_ANNOTATION_TYPE) continue;
    if (!frame.dataUrl) continue;
    const ok = await writeFrameAnnotationCache(item, frame.dataUrl);
    if (!ok) {
      ztoolkit.log("sealFrameAnnotationCaches: failed for", key);
    }
  }
}

export async function createFrameImageAnnotation(
  pdfAttachment: Zotero.Item,
  frame: TranscriptFrame,
  meta: FrameAnnotationMeta = {},
  pageIndex = 0,
  imageRect?: PdfRect,
): Promise<Zotero.Item | null> {
  const key = annotationKeyForFrame(frame.id);
  if (!imageRect) {
    ztoolkit.log(
      "createFrameImageAnnotation: refused without layout imageRect",
      key,
      pageIndex,
    );
    return null;
  }
  try {
    const width = Math.max(1, imageRect[2] - imageRect[0]);
    const height = Math.max(1, imageRect[3] - imageRect[1]);
    const color =
      (meta.color ?? "").trim() ||
      Zotero.Annotations.DEFAULT_COLOR ||
      "#ffd400";

    const item = await Zotero.Annotations.saveFromJSON(pdfAttachment, {
      key,
      type: FRAME_ANNOTATION_TYPE,
      comment: (meta.comment ?? "").trim(),
      color,
      pageLabel: formatTimestamp(frame.offsetMs),
      sortIndex: sortIndexForOffset(frame.offsetMs, pageIndex),
      position: imagePosition(pageIndex, width, height, imageRect),
    } as any);

    // Thumbnail cache is sealed later by sealFrameAnnotationCaches once the
    // PDF rewrite has been confirmed on disk (avoids reader page-crop races).
    return item || null;
  } catch (err) {
    ztoolkit.log(
      "createFrameImageAnnotation failed",
      key,
      pageIndex,
      String(err),
      err,
    );
    return null;
  }
}

export async function updateFrameImageAnnotation(
  pdfAttachment: Zotero.Item,
  frameId: string,
  patch: FrameAnnotationMeta & {
    pageIndex?: number;
    offsetMs?: number;
    dataUrl?: string;
    imageRect?: PdfRect;
  },
): Promise<void> {
  const key = annotationKeyForFrame(frameId);
  let item: Zotero.Item | false | undefined;
  try {
    item = Zotero.Items.getByLibraryAndKey(pdfAttachment.libraryID, key);
  } catch {
    item = undefined;
  }
  if (!item || !item.isAnnotation?.()) return;
  if ((item.annotationType as string) !== FRAME_ANNOTATION_TYPE) return;

  let dirty = false;
  if (patch.comment !== undefined) {
    item.annotationComment = patch.comment.trim();
    dirty = true;
  }
  if (patch.color !== undefined && patch.color.trim()) {
    item.annotationColor = patch.color.trim();
    dirty = true;
  }
  let pageIndexForSort = patch.pageIndex;
  if (pageIndexForSort === undefined) {
    try {
      const pos = JSON.parse(item.annotationPosition || "{}") as {
        pageIndex?: number;
      };
      if (typeof pos.pageIndex === "number") pageIndexForSort = pos.pageIndex;
    } catch {
      pageIndexForSort = 0;
    }
  }
  if (patch.offsetMs !== undefined) {
    item.annotationPageLabel = formatTimestamp(patch.offsetMs);
    (item as unknown as { annotationSortIndex: string }).annotationSortIndex =
      sortIndexForOffset(patch.offsetMs, pageIndexForSort ?? 0);
    dirty = true;
  } else if (patch.pageIndex !== undefined) {
    const offsetMs = offsetMsFromSortIndex(
      String(item.annotationSortIndex ?? ""),
    );
    (item as unknown as { annotationSortIndex: string }).annotationSortIndex =
      sortIndexForOffset(offsetMs, patch.pageIndex);
    dirty = true;
  }
  if (patch.pageIndex !== undefined || patch.dataUrl || patch.imageRect) {
    let width = 1;
    let height = 1;
    let pageIndex = patch.pageIndex ?? pageIndexForSort ?? 0;
    let imageRect = patch.imageRect;
    if (patch.dataUrl && !imageRect) {
      const dims = await dataUrlDimensions(patch.dataUrl);
      width = dims.width;
      height = dims.height;
    } else if (!imageRect) {
      try {
        const pos = JSON.parse(item.annotationPosition || "{}") as {
          pageIndex?: number;
          rects?: number[][];
        };
        if (typeof pos.pageIndex === "number" && patch.pageIndex === undefined) {
          pageIndex = pos.pageIndex;
        }
        const rect = pos.rects?.[0];
        if (rect && rect.length >= 4) {
          width = Math.max(1, rect[2] - rect[0]);
          height = Math.max(1, rect[3] - rect[1]);
          imageRect = [rect[0], rect[1], rect[2], rect[3]];
        }
      } catch {
        // ignore
      }
    }
    if (patch.pageIndex !== undefined) pageIndex = patch.pageIndex;
    if (imageRect) {
      width = Math.max(1, imageRect[2] - imageRect[0]);
      height = Math.max(1, imageRect[3] - imageRect[1]);
    }
    item.annotationPosition = JSON.stringify(
      imagePosition(pageIndex, width, height, imageRect),
    );
    dirty = true;
  }
  if (dirty) {
    await item.saveTx({ skipSelect: true } as any);
  }
  // Re-write the frame PNG whenever we have it. Position-only updates used to
  // leave a stale page-crop thumbnail (transcript text) while the yellow box
  // already outlined the correct imageRect.
  if (patch.dataUrl) {
    await writeFrameAnnotationCache(item, patch.dataUrl);
  }
}

export async function readFrameAnnotationMeta(
  pdfOrHtmlAttachment: Zotero.Item,
): Promise<Map<string, FrameAnnotationMeta>> {
  const out = new Map<string, FrameAnnotationMeta>();
  const target = isFrameHostPdfAttachment(pdfOrHtmlAttachment)
    ? pdfOrHtmlAttachment
    : findFrameHostPdf(pdfOrHtmlAttachment);
  if (!target) return out;
  for (const ann of await loadAnnotations(target)) {
    if ((ann.annotationType as string) !== FRAME_ANNOTATION_TYPE) continue;
    const meta = readMeta(ann);
    if (meta.comment || meta.color) out.set(ann.key, meta);
  }
  return out;
}

/** @deprecated Use readFrameAnnotationMeta. */
export async function readFrameAnnotationComments(
  attachment: Zotero.Item,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [key, meta] of await readFrameAnnotationMeta(attachment)) {
    if (meta.comment) out.set(key, meta.comment);
  }
  return out;
}

/**
 * Apply legacy embedded-JSON annotation fields onto PDF image annotations when
 * those fields are empty.
 */
export async function migrateLegacyFrameFieldsToAnnotations(
  pdfAttachment: Zotero.Item,
  legacy: Map<string, FrameAnnotationMeta>,
): Promise<boolean> {
  if (!legacy.size) return false;
  let changed = false;
  for (const [frameId, fields] of legacy) {
    const key = annotationKeyForFrame(frameId);
    let item: Zotero.Item | false | undefined;
    try {
      item = Zotero.Items.getByLibraryAndKey(pdfAttachment.libraryID, key);
    } catch {
      item = undefined;
    }
    if (!item || !item.isAnnotation?.()) continue;
    if ((item.annotationType as string) !== FRAME_ANNOTATION_TYPE) continue;

    let dirty = false;
    if (fields.comment && !String(item.annotationComment || "").trim()) {
      item.annotationComment = fields.comment;
      dirty = true;
    }
    if (fields.color && !String(item.annotationColor || "").trim()) {
      item.annotationColor = fields.color;
      dirty = true;
    }
    if (!dirty) continue;
    try {
      await item.saveTx({ skipSelect: true } as any);
      changed = true;
    } catch (err) {
      ztoolkit.log("migrateLegacyFrameFieldsToAnnotations failed", key, err);
    }
  }
  return changed;
}

/** @deprecated Use migrateLegacyFrameFieldsToAnnotations. */
export async function migrateLegacyFrameCommentsToAnnotations(
  attachment: Zotero.Item,
  legacyComments: Map<string, string>,
): Promise<boolean> {
  const legacy = new Map<string, FrameAnnotationMeta>();
  for (const [id, comment] of legacyComments) {
    legacy.set(id, { comment });
  }
  return migrateLegacyFrameFieldsToAnnotations(attachment, legacy);
}

export type FrameLayoutPlacement = {
  pageIndex: number;
  imageRect?: PdfRect;
};

/**
 * Align image annotations with layout positions. Does NOT write thumbnail
 * caches — call `sealFrameAnnotationCaches` after the PDF is confirmed on
 * disk so the reader cannot race a page-crop into the sidebar preview.
 */
export async function syncPdfFrameAnnotations(
  pdfAttachment: Zotero.Item,
  frames: TranscriptFrame[],
  metaById: Map<string, FrameAnnotationMeta> = new Map(),
  placementById: Map<string, FrameLayoutPlacement> = new Map(),
): Promise<void> {
  const ordered = frames
    .slice()
    .sort((a, b) => a.offsetMs - b.offsetMs || a.id.localeCompare(b.id));
  const anns = await loadAnnotations(pdfAttachment);
  const byKey = new Map(
    anns
      .filter((a) => (a.annotationType as string) === FRAME_ANNOTATION_TYPE)
      .map((a) => [a.key, a] as const),
  );
  const keep = new Set(ordered.map((f) => annotationKeyForFrame(f.id)));

  for (const [key, ann] of byKey) {
    if (keep.has(key)) continue;
    try {
      await Zotero.Annotations.removeCacheImage?.({
        libraryID: ann.libraryID,
        key: ann.key,
      });
    } catch {
      // ignore
    }
    try {
      await Zotero.Items.trashTx(ann.id);
    } catch (err) {
      ztoolkit.log("syncPdfFrameAnnotations: trash orphan failed", key, err);
    }
  }

  for (const frame of ordered) {
    const key = annotationKeyForFrame(frame.id);
    const meta = metaById.get(key) || metaById.get(frame.id) || {};
    const placement =
      placementById.get(key) || placementById.get(frame.id) || null;
    if (!placement?.imageRect) {
      ztoolkit.log(
        "syncPdfFrameAnnotations: missing layout placement for frame",
        frame.id,
        "skipping until layout has imageRect",
      );
      continue;
    }
    if (byKey.has(key) && keep.has(key)) {
      // Position only — cache sealed in a later pass.
      await updateFrameImageAnnotation(pdfAttachment, frame.id, {
        ...meta,
        pageIndex: placement.pageIndex,
        offsetMs: frame.offsetMs,
        imageRect: placement.imageRect,
      });
    } else {
      await createFrameImageAnnotation(
        pdfAttachment,
        frame,
        meta,
        placement.pageIndex,
        placement.imageRect,
      );
    }
  }
}

/**
 * Ensure frames exist as PDF image annotations on the unified transcript PDF
 * (or legacy frames PDF). Migrates legacy HTML frames when the host is empty.
 */
export async function ensureFrameImageAnnotations(
  transcriptAttachment: Zotero.Item,
  legacyFrames: TranscriptFrame[] | undefined,
): Promise<Zotero.Item | null> {
  const parent = parentItemForFrames(transcriptAttachment);
  if (!parent) return null;

  if (transcriptAttachment.attachmentContentType === "text/html") {
    await purgeHtmlFrameAnnotations(transcriptAttachment);
  }

  const pdf = findFrameHostPdf(parent);
  if (!pdf) return null;
  const existing = await listPdfFrameAnnotations(pdf);

  if (existing.length > 0) {
    return pdf;
  }

  // Legacy HTML→PDF migration is handled by migrateDualStoreToUnifiedPdf.
  if (!legacyFrames?.length) {
    return pdf;
  }

  return pdf;
}

export async function deleteFrameImageAnnotation(
  pdfOrHtmlAttachment: Zotero.Item,
  frameId: string,
): Promise<void> {
  const pdf = isFrameHostPdfAttachment(pdfOrHtmlAttachment)
    ? pdfOrHtmlAttachment
    : findFrameHostPdf(pdfOrHtmlAttachment);
  if (!pdf) return;

  const key = annotationKeyForFrame(frameId);
  let item: Zotero.Item | false | undefined;
  try {
    item = Zotero.Items.getByLibraryAndKey(pdf.libraryID, key);
  } catch {
    item = undefined;
  }
  if (!item || !item.isAnnotation?.()) return;
  if ((item.annotationType as string) !== FRAME_ANNOTATION_TYPE) return;

  try {
    await Zotero.Annotations.removeCacheImage?.({
      libraryID: item.libraryID,
      key: item.key,
    });
  } catch {
    // cache may already be gone
  }
  try {
    await Zotero.Items.trashTx(item.id);
  } catch (err) {
    ztoolkit.log("deleteFrameImageAnnotation failed", err);
  }
}
