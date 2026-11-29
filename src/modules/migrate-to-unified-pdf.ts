/**
 * One-shot migration: legacy HTML transcript + optional YouTube Frames PDF →
 * single unified YouTube Transcript PDF with native Zotero annotations.
 */

import {
  extractLegacyFrameAnnotationFields,
  parseEmbeddedTranscriptData,
  type TranscriptFrame,
} from "../transcript/embedded-data";
import { extractFramesFromHtml } from "../transcript/frames-html";
import { extractVideoId } from "../youtube/url";
import {
  createTranscriptHighlights,
  offsetMsFromHighlightAnnotation,
  type TranscriptSelectionRange,
} from "./transcript-annotations";
import {
  findFrameHostPdf,
  listPdfFrameAnnotations,
  sealFrameAnnotationCaches,
  syncPdfFrameAnnotations,
  type FrameAnnotationMeta,
  type FrameLayoutPlacement,
} from "./transcript-frame-annotations";
import {
  findFramesPdfAttachment,
  isFramesPdfAttachment,
} from "./transcript-frames-pdf";
import {
  ensureTranscriptPdfAttachment,
  isLegacyHtmlTranscriptAttachment,
  isTranscriptPdfAttachment,
  readTranscriptPdfEmbed,
} from "./transcript-pdf";
import {
  findTranscriptAttachment,
  getRegularItem,
  getYouTubeUrlFromItem,
} from "./youtube-item";

type LegacyHighlightSnapshot = {
  text: string;
  comment: string;
  color: string;
  tags: string[];
  lineOffsetMs: number;
};

async function readHtmlFile(
  attachment: Zotero.Item,
): Promise<{ path: string; html: string } | null> {
  try {
    const path = (await attachment.getFilePathAsync()) as string | false;
    if (!path) return null;
    const html = await Zotero.File.getContentsAsync(path);
    if (typeof html !== "string") return null;
    return { path, html };
  } catch {
    return null;
  }
}

function readTags(ann: Zotero.Item): string[] {
  try {
    const raw = (ann.getTags?.() ?? []) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .map((entry: unknown) => {
        if (typeof entry === "string") return entry.trim();
        if (entry && typeof entry === "object" && "tag" in entry) {
          return String((entry as { tag?: unknown }).tag ?? "").trim();
        }
        return "";
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function snapshotHtmlHighlights(
  htmlAttachment: Zotero.Item,
): Promise<LegacyHighlightSnapshot[]> {
  try {
    await htmlAttachment.loadDataType?.("childItems");
  } catch {
    // ignore
  }
  let anns: Zotero.Item[] = [];
  try {
    anns = htmlAttachment.getAnnotations?.(false) || [];
  } catch {
    return [];
  }
  const out: LegacyHighlightSnapshot[] = [];
  for (const ann of anns) {
    if (ann.deleted) continue;
    const type = ann.annotationType as string;
    if (type !== "highlight" && type !== "underline") continue;
    const text = String(ann.annotationText || "").trim();
    if (!text) continue;
    const offsetMs = offsetMsFromHighlightAnnotation(ann) ?? 0;
    out.push({
      text,
      comment: String(ann.annotationComment || ""),
      color: String(ann.annotationColor || "") || "#ffd400",
      tags: readTags(ann),
      lineOffsetMs: offsetMs,
    });
  }
  return out;
}

async function recreateHighlightsOnPdf(
  pdf: Zotero.Item,
  snapshots: LegacyHighlightSnapshot[],
): Promise<void> {
  for (const snap of snapshots) {
    const ranges: TranscriptSelectionRange[] = [
      {
        lineOffsetMs: snap.lineOffsetMs,
        start: 0,
        end: Math.max(1, snap.text.length),
        text: snap.text,
      },
    ];
    try {
      await createTranscriptHighlights(pdf, ranges, snap.color, {
        comment: snap.comment,
        tags: snap.tags,
      });
    } catch (err) {
      ztoolkit.log("migrate: recreate highlight failed", err);
    }
  }
}

/**
 * If the parent still has HTML and/or a companion frames PDF, build the unified
 * PDF, recreate annotations best-effort, and trash legacy attachments.
 * Returns the unified PDF attachment when migration ran or already complete.
 */
export async function migrateDualStoreToUnifiedPdf(
  item: Zotero.Item,
): Promise<Zotero.Item | null> {
  const parent = getRegularItem(item);
  if (!parent) return null;

  const url = getYouTubeUrlFromItem(parent) || "";
  const existing = findTranscriptAttachment(parent);

  // Already on unified PDF — optionally trash leftover frames companion.
  if (existing && isTranscriptPdfAttachment(existing)) {
    const embed = await readTranscriptPdfEmbed(existing);
    if (embed) {
      const legacyFrames = findFramesPdfAttachment(parent);
      if (legacyFrames && legacyFrames.id !== existing.id) {
        try {
          // Pull any frames not already on the unified PDF.
          const onUnified = await listPdfFrameAnnotations(existing);
          if (onUnified.length === 0) {
            const fromLegacy = await listPdfFrameAnnotations(legacyFrames);
            if (fromLegacy.length > 0) {
              const frames = fromLegacy.map((f) => ({
                id: f.id,
                offsetMs: f.offsetMs,
                dataUrl: f.dataUrl,
              }));
              const metaById = new Map<string, FrameAnnotationMeta>();
              for (const f of fromLegacy) {
                const m: FrameAnnotationMeta = {};
                if (f.comment) m.comment = f.comment;
                if (f.color) m.color = f.color;
                if (m.comment || m.color) metaById.set(f.id, m);
              }
              const rebuilt = await ensureTranscriptPdfAttachment(
                parent,
                { title: embed.title, lines: embed.lines },
                {
                  videoId: embed.videoId,
                  url: embed.url || url,
                  frames,
                  existing,
                },
              );
              if (rebuilt) {
                const placement = new Map<string, FrameLayoutPlacement>();
                for (const f of rebuilt.layout.frames) {
                  placement.set(f.id, {
                    pageIndex: f.pageIndex,
                    imageRect: f.imageRect,
                  });
                }
                await syncPdfFrameAnnotations(
                  rebuilt.attachment,
                  frames,
                  metaById,
                  placement,
                );
                await sealFrameAnnotationCaches(rebuilt.attachment, frames);
              }
            }
          }
          await Zotero.Items.trashTx(legacyFrames.id);
          ztoolkit.log("migrate: trashed legacy YouTube Frames PDF");
        } catch (err) {
          ztoolkit.log("migrate: legacy frames PDF cleanup failed", err);
        }
      }
      return existing;
    }
  }

  const html =
    existing && isLegacyHtmlTranscriptAttachment(existing)
      ? existing
      : (() => {
          for (const id of parent.getAttachments()) {
            const att = Zotero.Items.get(id);
            if (isLegacyHtmlTranscriptAttachment(att)) return att;
          }
          return null;
        })();

  if (!html) {
    // No HTML to migrate; maybe only a frames PDF exists without captions.
    return existing && isTranscriptPdfAttachment(existing) ? existing : null;
  }

  const file = await readHtmlFile(html);
  if (!file) return null;
  const data = parseEmbeddedTranscriptData(file.html);
  if (!data?.lines?.length) return null;

  const videoId = data.videoId || extractVideoId(data.url || url) || "";
  if (!videoId) return null;

  const highlightSnapshots = await snapshotHtmlHighlights(html);
  const legacyHtmlFrames = extractFramesFromHtml(file.html);
  const legacyFields = extractLegacyFrameAnnotationFields(file.html);

  const framesPdf = findFramesPdfAttachment(parent);
  let frames: TranscriptFrame[] = [];
  const metaById = new Map<string, FrameAnnotationMeta>();

  if (framesPdf) {
    try {
      const records = await listPdfFrameAnnotations(framesPdf);
      frames = records.map((f) => ({
        id: f.id,
        offsetMs: f.offsetMs,
        dataUrl: f.dataUrl,
      }));
      for (const f of records) {
        const m: FrameAnnotationMeta = {};
        if (f.comment) m.comment = f.comment;
        if (f.color) m.color = f.color;
        if (m.comment || m.color) metaById.set(f.id, m);
      }
    } catch (err) {
      ztoolkit.log("migrate: list frames PDF anns failed", err);
    }
  }

  if (frames.length === 0 && legacyHtmlFrames.length > 0) {
    frames = legacyHtmlFrames;
    for (const [id, fields] of legacyFields) {
      metaById.set(id, fields);
    }
  } else {
    for (const [id, fields] of legacyFields) {
      if (!metaById.has(id)) metaById.set(id, fields);
    }
  }

  const created = await ensureTranscriptPdfAttachment(
    parent,
    { title: data.title, lines: data.lines },
    {
      videoId,
      url: data.url || url,
      frames: frames.map((f) => ({
        id: f.id,
        offsetMs: f.offsetMs,
        dataUrl: f.dataUrl,
      })),
      existing: null,
    },
  );
  if (!created) return null;

  if (frames.length > 0) {
    const placement = new Map<string, FrameLayoutPlacement>();
    for (const f of created.layout.frames) {
      placement.set(f.id, {
        pageIndex: f.pageIndex,
        imageRect: f.imageRect,
      });
    }
    await syncPdfFrameAnnotations(
      created.attachment,
      frames,
      metaById,
      placement,
    );
    await sealFrameAnnotationCaches(created.attachment, frames);
  }

  await recreateHighlightsOnPdf(created.attachment, highlightSnapshots);

  try {
    await Zotero.Items.trashTx(html.id);
    ztoolkit.log("migrate: trashed legacy HTML transcript");
  } catch (err) {
    ztoolkit.log("migrate: trash HTML failed", err);
  }

  if (framesPdf) {
    try {
      await Zotero.Items.trashTx(framesPdf.id);
      ztoolkit.log("migrate: trashed legacy YouTube Frames PDF");
    } catch (err) {
      ztoolkit.log("migrate: trash frames PDF failed", err);
    }
  }

  return created.attachment;
}

/** @deprecated */
export async function ensureMigratedTranscriptPdf(
  item: Zotero.Item,
): Promise<Zotero.Item | null> {
  return migrateDualStoreToUnifiedPdf(item);
}

export { findFrameHostPdf, isFramesPdfAttachment };
