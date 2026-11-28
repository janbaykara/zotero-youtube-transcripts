import { buildFramesPdfFromDataUrls } from "../transcript/frames-pdf";
import { getString } from "../utils/locale";
import { getRegularItem } from "./youtube-item";

export const FRAMES_PDF_ATTACHMENT_TITLE = "YouTube Frames";
export const FRAMES_PDF_TAG = "youtube-transcript-frames";

/** Resolve the parent regular item for a transcript HTML attachment or parent. */
export function parentItemForFrames(item: Zotero.Item): Zotero.Item | null {
  return getRegularItem(item);
}

export function isFramesPdfAttachment(item: Zotero.Item | null | undefined): boolean {
  if (!item?.isAttachment?.()) return false;
  if (item.attachmentContentType !== "application/pdf") return false;
  const title = item.getField("title");
  if (title === FRAMES_PDF_ATTACHMENT_TITLE) return true;
  return item.getTags().some((t) => t.tag === FRAMES_PDF_TAG);
}

export function findFramesPdfAttachment(
  item: Zotero.Item,
): Zotero.Item | null {
  const parent = parentItemForFrames(item);
  if (!parent) return null;

  for (const id of parent.getAttachments()) {
    const attachment = Zotero.Items.get(id);
    if (isFramesPdfAttachment(attachment)) return attachment;
  }
  return null;
}

/** Blob is the binary path Zotero.File.putContentsAsync accepts (size+slice). */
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
  tmpFile.append("YouTube Frames.pdf");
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

/**
 * Create or replace the companion frames PDF under `parent` from ordered
 * data URLs. Returns null when there are no frames (and trashes any existing PDF).
 */
export async function ensureFramesPdfAttachment(
  parent: Zotero.Item,
  dataUrls: string[],
): Promise<Zotero.Item | null> {
  const pdfBytes = await buildFramesPdfFromDataUrls(dataUrls);
  const existing = findFramesPdfAttachment(parent);

  if (!pdfBytes) {
    if (existing) {
      try {
        await Zotero.Items.trashTx(existing.id);
      } catch (err) {
        ztoolkit.log("ensureFramesPdfAttachment: trash empty pdf failed", err);
      }
    }
    return null;
  }

  const title =
    getString("frames-pdf-title") || FRAMES_PDF_ATTACHMENT_TITLE;
  const tmpFile = await writePdfBytesToTemp(pdfBytes);
  try {
    if (existing) {
      // Replace file contents in place so annotation parent id/key stay stable.
      const path = await existing.getFilePathAsync();
      if (path) {
        await writePdfBinary(path, pdfBytes);
        existing.setField("title", title);
        if (!existing.getTags().some((t) => t.tag === FRAMES_PDF_TAG)) {
          existing.addTag(FRAMES_PDF_TAG);
        }
        await existing.saveTx({ skipSelect: true } as any);
        return existing;
      }
      await Zotero.Items.trashTx(existing.id);
    }

    const attachment = await Zotero.Attachments.importFromFile({
      file: tmpFile,
      parentItemID: parent.id,
      title,
      contentType: "application/pdf",
    });
    attachment.addTag(FRAMES_PDF_TAG);
    await attachment.saveTx({ skipSelect: true } as any);
    return attachment;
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
