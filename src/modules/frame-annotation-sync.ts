import {
  isPdfFrameImageAnnotation,
} from "./transcript-frame-annotations";
import { rebuildFramesPdfFromAnnotations } from "./transcript-frames";
import {
  isFramesPdfAttachment,
  parentItemForFrames,
} from "./transcript-frames-pdf";
import { isTranscriptPdfAttachment } from "./transcript-pdf";
import { findTranscriptAttachment } from "./youtube-item";
import { invalidateAttachmentFrames } from "./watch-frames-state";

/**
 * When a frame image annotation is trashed/deleted (reader sidebar, etc.),
 * rebuild the PDF page content from remaining cache images.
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
  if (!isTranscriptPdfAttachment(pdf) && !isFramesPdfAttachment(pdf)) return;

  try {
    await rebuildFramesPdfFromAnnotations(pdf);
    const parent = parentItemForFrames(pdf);
    const transcript = parent ? findTranscriptAttachment(parent) : null;
    const watchId =
      transcript?.id ??
      (isTranscriptPdfAttachment(pdf) ? pdf.id : null);
    if (watchId != null) invalidateAttachmentFrames(watchId);
    ztoolkit.log(
      "frame-annotation-sync: rebuilt PDF after annotation trash",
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

/** Resolve frame-host PDF for a transcript attachment (watch helpers). */
export function framesPdfForTranscript(
  transcriptAttachment: Zotero.Item,
): Zotero.Item | null {
  if (isTranscriptPdfAttachment(transcriptAttachment)) {
    return transcriptAttachment;
  }
  const parent = parentItemForFrames(transcriptAttachment);
  if (!parent) return null;
  const unified = findTranscriptAttachment(parent);
  if (unified && isTranscriptPdfAttachment(unified)) return unified;
  return null;
}
