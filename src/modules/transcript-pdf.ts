/**
 * Unified YouTube Transcript PDF attachment — raw captions + frame imagery.
 * Annotation state lives only on Zotero annotation items.
 */

import {
  formatTranscriptPdf,
  parseTranscriptPdfEmbed,
  type TranscriptPdfEmbed,
  type TranscriptPdfFrameInput,
  type TranscriptPdfLayout,
} from "../transcript/format-pdf";
import type { TranscriptLine, TranscriptResponse } from "../transcript/types";
import { getString } from "../utils/locale";
import {
  FRAMES_PDF_TAG,
  isFramesPdfAttachment,
} from "./transcript-frames-pdf";
import { buildWatchProtocolUrl } from "./watch-protocol-url";
import {
  getRegularItem,
  TRANSCRIPT_ATTACHMENT_TITLE,
  TRANSCRIPT_TAG,
} from "./youtube-item";

export function isTranscriptPdfAttachment(
  item: Zotero.Item | null | undefined,
): boolean {
  if (!item?.isAttachment?.()) return false;
  if (item.attachmentContentType !== "application/pdf") return false;
  // Prefer the unified title/tag; never treat the legacy frames-only PDF as the transcript.
  if (isFramesPdfAttachment(item)) return false;
  const title = item.getField("title");
  if (title === TRANSCRIPT_ATTACHMENT_TITLE) return true;
  return item.getTags().some((t) => t.tag === TRANSCRIPT_TAG);
}

export function isLegacyHtmlTranscriptAttachment(
  item: Zotero.Item | null | undefined,
): boolean {
  if (!item?.isAttachment?.()) return false;
  if (item.attachmentContentType !== "text/html") return false;
  const title = item.getField("title");
  if (title === TRANSCRIPT_ATTACHMENT_TITLE) return true;
  return item.getTags().some((t) => t.tag === TRANSCRIPT_TAG);
}

/** Blob path Zotero.File.putContentsAsync accepts. */
function pdfBytesAsBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: "application/pdf" });
}

async function writePdfBinary(
  pathOrFile: string | nsIFile,
  bytes: Uint8Array,
): Promise<void> {
  await Zotero.File.putContentsAsync(
    pathOrFile as never,
    pdfBytesAsBlob(bytes) as never,
  );
}

async function writePdfBytesToTemp(bytes: Uint8Array): Promise<nsIFile> {
  const tmpFile = Zotero.getTempDirectory().clone();
  tmpFile.append("YouTube Transcript.pdf");
  if (tmpFile.exists()) {
    try {
      tmpFile.remove(false);
    } catch {
      // ignore
    }
  }
  await writePdfBinary(tmpFile, bytes);
  return tmpFile;
}

export async function readTranscriptPdfBytes(
  attachment: Zotero.Item,
): Promise<Uint8Array | null> {
  try {
    const path = (await attachment.getFilePathAsync()) as string | false;
    if (!path) return null;
    const binary = await Zotero.File.getBinaryContentsAsync(path);
    if (typeof binary !== "string" || !binary) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i) & 0xff;
    }
    return bytes;
  } catch (err) {
    ztoolkit.log("readTranscriptPdfBytes failed", err);
    return null;
  }
}

export async function readTranscriptPdfEmbed(
  attachment: Zotero.Item,
): Promise<TranscriptPdfEmbed | null> {
  const bytes = await readTranscriptPdfBytes(attachment);
  if (!bytes) return null;
  return parseTranscriptPdfEmbed(bytes);
}

export async function readTranscriptPdfLayout(
  attachment: Zotero.Item,
): Promise<TranscriptPdfLayout | null> {
  const embed = await readTranscriptPdfEmbed(attachment);
  return embed?.layout ?? null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Re-read the attachment until the on-disk embed lists every expected frame
 * (or attempts exhausted). Prevents creating Area anns against a stale PDF.
 */
export async function waitForTranscriptPdfFrames(
  attachment: Zotero.Item,
  expectedFrameIds: string[],
  attempts = 12,
  intervalMs = 40,
): Promise<TranscriptPdfEmbed | null> {
  const needed = [...new Set(expectedFrameIds.filter(Boolean))];
  let last: TranscriptPdfEmbed | null = null;
  for (let i = 0; i < attempts; i++) {
    last = await readTranscriptPdfEmbed(attachment);
    if (last) {
      if (needed.length === 0) return last;
      const have = new Set(last.layout.frames.map((f) => f.id));
      if (needed.every((id) => have.has(id))) return last;
    }
    await delay(intervalMs);
  }
  ztoolkit.log(
    "waitForTranscriptPdfFrames: timed out waiting for frames",
    needed,
    "have",
    last?.layout.frames.map((f) => f.id) ?? [],
  );
  return last;
}

/**
 * Create or replace the unified transcript PDF under `parent`.
 * Replaces bytes in place when possible so annotation parent ids stay stable.
 */
export async function ensureTranscriptPdfAttachment(
  parent: Zotero.Item,
  transcript: TranscriptResponse,
  options: {
    videoId: string;
    url: string;
    frames?: TranscriptPdfFrameInput[];
    existing?: Zotero.Item | null;
  },
): Promise<{
  attachment: Zotero.Item;
  layout: TranscriptPdfLayout;
  embed: TranscriptPdfEmbed;
} | null> {
  const built = await formatTranscriptPdf(transcript, {
    videoId: options.videoId,
    url: options.url,
    title: transcript.title,
    frames: options.frames,
    watchUrl: buildWatchProtocolUrl(parent),
    watchLabel: getString("transcript-html-open-watch"),
  });
  if (!built) return null;

  const title =
    getString("transcript-pdf-title") || TRANSCRIPT_ATTACHMENT_TITLE;
  const existing = options.existing ?? null;
  const tmpFile = await writePdfBytesToTemp(built.bytes);

  try {
    if (existing && isTranscriptPdfAttachment(existing)) {
      const path = await existing.getFilePathAsync();
      if (path) {
        await writePdfBinary(path, built.bytes);
        existing.setField("title", title);
        if (!existing.getTags().some((t) => t.tag === TRANSCRIPT_TAG)) {
          existing.addTag(TRANSCRIPT_TAG);
        }
        // Drop legacy frames-only tag if somehow present.
        try {
          if (existing.getTags().some((t) => t.tag === FRAMES_PDF_TAG)) {
            existing.removeTag(FRAMES_PDF_TAG);
          }
        } catch {
          // ignore
        }
        if (options.url) existing.setField("url", options.url);
        await existing.saveTx({ skipSelect: true } as any);
        return {
          attachment: existing,
          layout: built.layout,
          embed: built.embed,
        };
      }
      try {
        await Zotero.Items.trashTx(existing.id);
      } catch {
        // ignore
      }
    }

    const attachment = await Zotero.Attachments.importFromFile({
      file: tmpFile,
      parentItemID: parent.id,
      title,
      contentType: "application/pdf",
    });
    attachment.addTag(TRANSCRIPT_TAG);
    if (options.url) attachment.setField("url", options.url);
    await attachment.saveTx({ skipSelect: true } as any);
    return {
      attachment,
      layout: built.layout,
      embed: built.embed,
    };
  } finally {
    try {
      const f = tmpFile as {
        exists?: () => boolean;
        remove?: (b: boolean) => void;
      };
      if (f.exists?.()) f.remove?.(false);
    } catch {
      // best-effort
    }
  }
}

/** Rebuild unified PDF from embed lines + frame data URLs (preserves captions). */
export async function rebuildTranscriptPdfWithFrames(
  attachment: Zotero.Item,
  frames: TranscriptPdfFrameInput[],
): Promise<{
  attachment: Zotero.Item;
  layout: TranscriptPdfLayout;
  embed: TranscriptPdfEmbed;
} | null> {
  const parent = getRegularItem(attachment);
  if (!parent) return null;
  const embed = await readTranscriptPdfEmbed(attachment);
  if (!embed) return null;

  const transcript: TranscriptResponse = {
    title: embed.title,
    lines: embed.lines as TranscriptLine[],
  };
  return ensureTranscriptPdfAttachment(parent, transcript, {
    videoId: embed.videoId,
    url: embed.url,
    frames,
    existing: attachment,
  });
}
