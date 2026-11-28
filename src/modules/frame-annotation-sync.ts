import {
  isPdfFrameImageAnnotation,
} from "./transcript-frame-annotations";
import { rebuildFramesPdfFromAnnotations } from "./transcript-frames";
import {
  findFramesPdfAttachment,
  isFramesPdfAttachment,
  parentItemForFrames,
} from "./transcript-frames-pdf";
import { findTranscriptAttachment } from "./youtube-item";
import { invalidateAttachmentFrames } from "./watch-frames-state";

/**
 * When a frames-PDF image annotation is trashed/deleted (reader sidebar, etc.),
 * rebuild the companion PDF pages from remaining cache images.
 */
let notifierID: string | null = null;

function parentAttachmentID(item: Zotero.Item): number | null {
  const parentID =
    (item as { parentItemID?: number | false }).parentItemID ||
    item.parentID ||
    null;
  return typeof parentID === "number" && parentID > 0 ? parentID : null;
}

async function rebuildAfterPdfAnnotationTrash(
  annotation: Zotero.Item,
): Promise<void> {
  if (!isPdfFrameImageAnnotation(annotation)) return;
  const pdfID = parentAttachmentID(annotation);
  if (pdfID == null) return;
  const pdf = Zotero.Items.get(pdfID);
  if (!isFramesPdfAttachment(pdf)) return;

  try {
    await rebuildFramesPdfFromAnnotations(pdf);
    const parent = parentItemForFrames(pdf);
    const html = parent ? findTranscriptAttachment(parent) : null;
    if (html) invalidateAttachmentFrames(html.id);
    ztoolkit.log(
      "frame-annotation-sync: rebuilt frames PDF after annotation trash",
      annotation.key,
      pdf.id,
    );
  } catch (err) {
    ztoolkit.log(
      "frame-annotation-sync: PDF rebuild failed",
      annotation.key,
      err,
    );
  }
}

export function registerFrameAnnotationSync(): string {
  if (notifierID) return notifierID;

  const callback = {
    notify: async (
      event: string,
      type: string,
      ids: number[] | string[],
      _extraData: { [key: string]: unknown },
    ) => {
      if (!addon?.data.alive) return;
      if (type !== "item") return;
      if (event !== "trash" && event !== "delete") return;

      for (const id of ids) {
        const item = Zotero.Items.get(id as number);
        if (!item) continue;
        await rebuildAfterPdfAnnotationTrash(item);
      }
    },
  };

  notifierID = String(Zotero.Notifier.registerObserver(callback, ["item"]));
  return notifierID;
}

export function unregisterFrameAnnotationSync(): void {
  if (!notifierID) return;
  try {
    Zotero.Notifier.unregisterObserver(notifierID);
  } catch {
    // ignore
  }
  notifierID = null;
}

/** Resolve frames PDF for a transcript HTML attachment (watch helpers). */
export function framesPdfForTranscript(
  htmlAttachment: Zotero.Item,
): Zotero.Item | null {
  const parent = parentItemForFrames(htmlAttachment);
  return parent ? findFramesPdfAttachment(parent) : null;
}
