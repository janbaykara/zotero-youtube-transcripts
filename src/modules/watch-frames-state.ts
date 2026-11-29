/**
 * Watch-tab frame thumbnails + annotation meta, mirrored into Jotai.
 * Source of truth: image annotations on the unified transcript PDF (cache PNGs).
 */

import { atom, useAtomValue, type PrimitiveAtom } from "jotai";
import type { AtomFamily } from "jotai-family";
import {
  atomFamilyFromExternal,
  subscribeNotifier,
} from "@janbaykara/zotero-jotai-state";

import type { TranscriptFrameView } from "../transcript/embedded-data";
import {
  findFrameHostPdf,
  isFrameAnnotation,
  isFrameHostPdfAttachment,
  isPdfFrameImageAnnotation,
  listPdfFrameAnnotations,
} from "./transcript-frame-annotations";
import { isTranscriptPdfAttachment } from "./transcript-pdf";

type FrameCache = {
  frames: TranscriptFrameView[];
  generation: number;
  loadToken: number;
  pdfAttachmentID: number | null;
};

const cacheByAttachment = new Map<number, FrameCache>();
const knownAnnIdsByAttachment = new Map<number, Set<number>>();
const listenersByAttachment = new Map<number, Set<() => void>>();

const emptyFramesAtom = atom<number>(0);

function ensureCache(attachmentID: number): FrameCache {
  let cache = cacheByAttachment.get(attachmentID);
  if (!cache) {
    cache = {
      frames: [],
      generation: 0,
      loadToken: 0,
      pdfAttachmentID: null,
    };
    cacheByAttachment.set(attachmentID, cache);
  }
  return cache;
}

function notifyAttachment(attachmentID: number): void {
  for (const cb of listenersByAttachment.get(attachmentID) ?? []) {
    cb();
  }
}

function bump(attachmentID: number): void {
  const cache = ensureCache(attachmentID);
  cache.generation += 1;
  notifyAttachment(attachmentID);
}

async function loadFrames(
  transcriptAttachmentID: number,
): Promise<TranscriptFrameView[]> {
  const attachment = Zotero.Items.get(transcriptAttachmentID);
  if (!attachment) {
    knownAnnIdsByAttachment.set(transcriptAttachmentID, new Set());
    ensureCache(transcriptAttachmentID).pdfAttachmentID = null;
    return [];
  }

  const pdf = isTranscriptPdfAttachment(attachment)
    ? attachment
    : findFrameHostPdf(attachment);
  ensureCache(transcriptAttachmentID).pdfAttachmentID = pdf?.id ?? null;

  if (!pdf) {
    knownAnnIdsByAttachment.set(transcriptAttachmentID, new Set());
    return [];
  }

  try {
    await pdf.loadDataType?.("childItems");
  } catch {
    // ignore
  }

  const records = await listPdfFrameAnnotations(pdf);
  knownAnnIdsByAttachment.set(
    transcriptAttachmentID,
    new Set(
      (
        await (async () => {
          try {
            return (pdf.getAnnotations?.(false) || []).filter((a) => {
              try {
                return !a.deleted && isPdfFrameImageAnnotation(a);
              } catch {
                return false;
              }
            });
          } catch {
            return [];
          }
        })()
      ).map((a) => a.id),
    ),
  );

  return records.map((frame) => ({
    id: frame.id,
    offsetMs: frame.offsetMs,
    dataUrl: frame.dataUrl,
    ...(frame.comment ? { comment: frame.comment } : {}),
    ...(frame.color ? { color: frame.color } : {}),
  }));
}

async function reload(attachmentID: number): Promise<void> {
  const cache = ensureCache(attachmentID);
  const token = ++cache.loadToken;
  try {
    const frames = await loadFrames(attachmentID);
    if (token !== cache.loadToken) return;
    cache.frames = frames;
    bump(attachmentID);
  } catch (err) {
    ztoolkit.log("watch-frames-state: reload failed", attachmentID, err);
  }
}

/** Force a re-read after local PDF/annotation writes. */
export function invalidateAttachmentFrames(attachmentID: number): void {
  void reload(attachmentID);
}

function isRelevantAttachmentEvent(
  attachmentID: number,
  event: string,
  ids: Array<number | string>,
  extraData: { [key: string]: unknown },
): boolean {
  if (
    event !== "add" &&
    event !== "modify" &&
    event !== "delete" &&
    event !== "trash" &&
    event !== "refresh"
  ) {
    return false;
  }

  const numericIds = ids
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id));

  if (numericIds.includes(attachmentID)) return true;

  const pdfID = ensureCache(attachmentID).pdfAttachmentID;
  if (pdfID != null && numericIds.includes(pdfID)) return true;

  const known = knownAnnIdsByAttachment.get(attachmentID);
  if (known) {
    for (const id of numericIds) {
      if (known.has(id)) return true;
    }
  }

  for (const id of numericIds) {
    const extra = extraData?.[id] as
      | { parentID?: number; parentItemID?: number }
      | undefined;
    if (
      extra?.parentID === attachmentID ||
      extra?.parentItemID === attachmentID ||
      (pdfID != null &&
        (extra?.parentID === pdfID || extra?.parentItemID === pdfID))
    ) {
      return true;
    }

    const item = Zotero.Items.get(id);
    if (!item) continue;
    try {
      if (
        isFrameHostPdfAttachment(item) &&
        (pdfID == null || item.id === pdfID || item.id === attachmentID)
      ) {
        return true;
      }
      if (
        (isPdfFrameImageAnnotation(item) || isFrameAnnotation(item)) &&
        (item.parentID === pdfID ||
          (item as { parentItemID?: number }).parentItemID === pdfID ||
          item.parentID === attachmentID ||
          (item as { parentItemID?: number }).parentItemID === attachmentID)
      ) {
        return true;
      }
    } catch {
      // ignore
    }
  }

  return false;
}

/**
 * Generation atom — subscribe to bump on DB changes; read frames from cache
 * via useAttachmentFrames (syllabus stream pattern).
 */
export const attachmentFramesGenerationAtomFamily: AtomFamily<
  number,
  PrimitiveAtom<number>
> = atomFamilyFromExternal((attachmentID: number) => ({
  getSnapshot: () => ensureCache(attachmentID).generation,
  initial: 0,
  subscribe: (onStoreChange) => {
    let set = listenersByAttachment.get(attachmentID);
    if (!set) {
      set = new Set();
      listenersByAttachment.set(attachmentID, set);
    }
    set.add(onStoreChange);

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      // Let frame-annotation-sync finish PDF rebuild on the same trash event.
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void reload(attachmentID);
      }, 50);
    };

    void reload(attachmentID);

    const unsubNotifier = subscribeNotifier(
      ["item"],
      (event, type, ids, extraData) => {
        if (type !== "item") return;
        if (isRelevantAttachmentEvent(attachmentID, event, ids, extraData)) {
          scheduleReload();
        }
      },
    );

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      set!.delete(onStoreChange);
      if (set!.size === 0) {
        listenersByAttachment.delete(attachmentID);
      }
      unsubNotifier();
      ensureCache(attachmentID).loadToken += 1;
    };
  },
}));

export function useAttachmentFrames(
  attachmentID: number | null,
): TranscriptFrameView[] {
  useAtomValue(
    attachmentID != null
      ? attachmentFramesGenerationAtomFamily(attachmentID)
      : emptyFramesAtom,
  );
  if (attachmentID == null) return [];
  return ensureCache(attachmentID).frames;
}
