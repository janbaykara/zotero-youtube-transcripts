import { getCachedItem } from "@janbaykara/zotero-cache";

import {
  type EmbeddedTranscriptData,
  parseEmbeddedTranscriptData,
} from "../transcript/embedded-data";
import { ensureHighlightAnnotationPageLabels } from "./transcript-annotations";
import { fetchAndAttachTranscript } from "./fetch-and-attach";
import { migrateDualStoreToUnifiedPdf } from "./migrate-to-unified-pdf";
import {
  isLegacyHtmlTranscriptAttachment,
  isTranscriptPdfAttachment,
  readTranscriptPdfEmbed,
} from "./transcript-pdf";
import {
  findTranscriptAttachment,
  getRegularItem,
  getYouTubeUrlFromItem,
} from "./youtube-item";

/** @deprecated HTML-only helper — prefer readTranscriptAttachmentData. */
export async function readTranscriptAttachmentHtml(
  attachment: Zotero.Item,
): Promise<{ path: string; html: string } | null> {
  if (attachment.attachmentContentType !== "text/html") return null;
  try {
    const path = (await attachment.getFilePathAsync()) as string | false;
    if (!path) return null;
    const html = await Zotero.File.getContentsAsync(path);
    if (typeof html !== "string") return null;
    return { path, html };
  } catch (err) {
    ztoolkit.log("readTranscriptAttachmentHtml failed", err);
    return null;
  }
}

export async function readTranscriptAttachmentData(
  attachment: Zotero.Item,
): Promise<EmbeddedTranscriptData | null> {
  if (isTranscriptPdfAttachment(attachment)) {
    const embed = await readTranscriptPdfEmbed(attachment);
    if (!embed) return null;
    return {
      videoId: embed.videoId,
      title: embed.title,
      url: embed.url,
      lines: embed.lines,
    };
  }

  if (isLegacyHtmlTranscriptAttachment(attachment)) {
    const file = await readTranscriptAttachmentHtml(attachment);
    if (!file) return null;
    const data = parseEmbeddedTranscriptData(file.html);
    if (!data) return null;
    if (data.frames) {
      const { frames: _drop, ...rest } = data;
      return rest;
    }
    return data;
  }

  return null;
}

/**
 * Ensure a unified transcript PDF exists for the item (migrating HTML/frames
 * dual-store when needed), and return captions for the Watch UI.
 */
export async function ensureTranscriptAttachment(item: Zotero.Item): Promise<{
  parent: Zotero.Item;
  attachment: Zotero.Item;
  data: EmbeddedTranscriptData;
} | null> {
  const parent = getRegularItem(item);
  if (!parent || !getYouTubeUrlFromItem(parent)) {
    return null;
  }

  // Migrate dual-store → unified PDF when legacy attachments remain.
  try {
    await migrateDualStoreToUnifiedPdf(parent);
  } catch (err) {
    ztoolkit.log("ensureTranscriptAttachment: migration failed", err);
  }

  let attachment = findTranscriptAttachment(parent);
  if (!attachment || !isTranscriptPdfAttachment(attachment)) {
    const result = await fetchAndAttachTranscript(parent, {
      replaceExisting: false,
      showProgress: true,
    });
    if (result !== "attached" && result !== "skipped") {
      return null;
    }
    // Migration may have produced the PDF; fetch may have created one.
    try {
      await migrateDualStoreToUnifiedPdf(parent);
    } catch {
      // ignore
    }
    attachment = findTranscriptAttachment(parent);
  }

  if (!attachment || !isTranscriptPdfAttachment(attachment)) {
    return null;
  }

  let data = await readTranscriptAttachmentData(attachment);
  if (!data) {
    const result = await fetchAndAttachTranscript(parent, {
      replaceExisting: true,
      showProgress: true,
    });
    if (result !== "attached") return null;
    attachment = findTranscriptAttachment(parent);
    if (!attachment || !isTranscriptPdfAttachment(attachment)) return null;
    data = await readTranscriptAttachmentData(attachment);
  }

  if (!data) return null;

  try {
    const n = await ensureHighlightAnnotationPageLabels(attachment);
    if (n > 0) {
      ztoolkit.log(
        "ensureTranscriptAttachment: set timestamp pageLabels on",
        n,
        "highlights",
      );
    }
  } catch (err) {
    ztoolkit.log("ensureHighlightAnnotationPageLabels failed", err);
  }

  return { parent, attachment, data };
}

export function getCachedRegularItem(itemID: number): Zotero.Item | null {
  const item = getCachedItem(itemID) ?? Zotero.Items.get(itemID);
  if (!item) return null;
  return getRegularItem(item);
}
