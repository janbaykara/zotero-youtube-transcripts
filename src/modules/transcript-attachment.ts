import { getCachedItem } from "@janbaykara/zotero-cache";

import {
  type EmbeddedTranscriptData,
  extractLegacyFrameAnnotationFields,
  parseEmbeddedTranscriptData,
} from "../transcript/embedded-data";
import { formatTranscriptHtml } from "../transcript/format-html";
import {
  extractFramesFromHtml,
  stripAllTranscriptFramesFromHtml,
} from "../transcript/frames-html";
import { getString } from "../utils/locale";
import { getPref } from "../utils/prefs";
import { fetchAndAttachTranscript } from "./fetch-and-attach";
import { formatTimestamp } from "../transcript/timestamp";
import { parseTranscriptLineAnchorId } from "../transcript/line-anchor";
import {
  ensureHighlightAnnotationPageLabels,
  isTimestampPageLabel,
} from "./transcript-annotations";
import {
  ensureFrameImageAnnotations,
  migrateLegacyFrameFieldsToAnnotations,
} from "./transcript-frame-annotations";
import { findFramesPdfAttachment } from "./transcript-frames-pdf";
import { buildWatchProtocolUrl } from "./watch-protocol-url";
import {
  findTranscriptAttachment,
  getRegularItem,
  getYouTubeUrlFromItem,
} from "./youtube-item";

export async function readTranscriptAttachmentHtml(
  attachment: Zotero.Item,
): Promise<{ path: string; html: string } | null> {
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
  const file = await readTranscriptAttachmentHtml(attachment);
  if (!file) return null;
  const data = parseEmbeddedTranscriptData(file.html);
  if (!data) return null;
  // Captions-only view — ignore legacy frames[] if still present on disk.
  if (data.frames) {
    const { frames: _drop, ...rest } = data;
    return rest;
  }
  return data;
}

/**
 * Rewrite older HTML attachments so each line has a stable #yt-l-* anchor
 * and the meta block links to the watch tab. Strips legacy frame rows.
 */
export async function ensureTranscriptLineAnchors(
  attachment: Zotero.Item,
  data: EmbeddedTranscriptData,
  parent?: Zotero.Item | null,
): Promise<void> {
  const file = await readTranscriptAttachmentHtml(attachment);
  if (!file) return;
  const hasAnchors = /id="yt-l-\d+"/.test(file.html);
  const hasWatchLink = file.html.includes(
    `zotero://${addon.data.config.addonRef}/watch/`,
  );
  // Older HTML linked timestamps to YouTube; rewrite to watch-tab seeks.
  const hasWatchTimestamps = /class="ts"><a href="zotero:\/\//.test(file.html);
  // Prefer CSS attr() timestamps so reader selections skip stamp text.
  const hasCssTimestamps = /data-time="/.test(file.html);
  const hasLegacyFrames =
    /yt-transcript-frame/.test(file.html) ||
    /"frames"\s*:/.test(file.html) ||
    !!data.frames?.length;

  if (
    hasAnchors &&
    hasWatchLink &&
    hasWatchTimestamps &&
    hasCssTimestamps &&
    !hasLegacyFrames
  ) {
    return;
  }

  // Fast path: only need to drop legacy frames (CSS/anchors already good).
  if (
    hasAnchors &&
    hasWatchLink &&
    hasWatchTimestamps &&
    hasCssTimestamps &&
    hasLegacyFrames
  ) {
    try {
      const next = stripAllTranscriptFramesFromHtml(file.html);
      if (next !== file.html) {
        await Zotero.File.putContentsAsync(file.path, next);
        ztoolkit.log(
          "ensureTranscriptLineAnchors: stripped legacy HTML frames",
        );
      }
    } catch (err) {
      ztoolkit.log(
        "ensureTranscriptLineAnchors: legacy frame strip failed",
        err,
      );
    }
    return;
  }

  try {
    // Captions-only regen — do not preserve frames in HTML.
    const html = formatTranscriptHtml(
      { title: data.title, lines: data.lines },
      data.url,
      {
        timestampMod: getPref("timestampMod"),
        watchUrl: parent ? buildWatchProtocolUrl(parent) : undefined,
        watchLabel: getString("transcript-html-open-watch"),
      },
    );
    if (!html) return;
    await Zotero.File.putContentsAsync(file.path, html);
    ztoolkit.log("ensureTranscriptLineAnchors: upgraded HTML transcript");
  } catch (err) {
    ztoolkit.log("ensureTranscriptLineAnchors failed", err);
  }
}

/**
 * CssSelector annotation positions only work in the snapshot reader, which
 * requires LINK_MODE_IMPORTED_URL (importFromFile creates IMPORTED_FILE).
 *
 * Only upgrade stored IMPORTED_FILE → IMPORTED_URL. Never touch LINKED_FILE
 * (e.g. after Zotmoov) — changing linkMode breaks sync with
 * "Cannot change attachment linkMode" (#4).
 */
export async function ensureTranscriptSnapshotAttachment(
  attachment: Zotero.Item,
  sourceUrl?: string,
): Promise<void> {
  try {
    if (attachment.isSnapshotAttachment?.()) return;
    if (attachment.attachmentContentType !== "text/html") return;
    if (
      attachment.attachmentLinkMode !==
      Zotero.Attachments.LINK_MODE_IMPORTED_FILE
    ) {
      return;
    }

    attachment.attachmentLinkMode = Zotero.Attachments.LINK_MODE_IMPORTED_URL;
    const url = sourceUrl || attachment.getField("url") || "";
    if (url) {
      attachment.setField("url", url);
    }
    await attachment.saveTx();
    ztoolkit.log("ensureTranscriptSnapshotAttachment: converted to snapshot");
  } catch (err) {
    ztoolkit.log("ensureTranscriptSnapshotAttachment failed", err);
  }
}

/** Convert TextQuoteSelector refinements that crash the snapshot reader. */
export async function repairTranscriptAnnotationPositions(
  attachment: Zotero.Item,
): Promise<void> {
  try {
    await attachment.loadDataType("childItems");
  } catch {
    return;
  }

  let annotations: Zotero.Item[];
  try {
    annotations = attachment.getAnnotations?.(false) || [];
  } catch {
    return;
  }

  const file = await readTranscriptAttachmentHtml(attachment);
  if (!file) return;

  for (const ann of annotations) {
    let pos: {
      type?: string;
      value?: string;
      refinedBy?: {
        type?: string;
        exact?: string;
        start?: number;
        end?: number;
      };
    };
    try {
      pos = JSON.parse(ann.annotationPosition || "");
    } catch {
      continue;
    }
    if (
      pos?.type !== "CssSelector" ||
      pos.refinedBy?.type !== "TextQuoteSelector"
    ) {
      continue;
    }

    const exact = (pos.refinedBy.exact || ann.annotationText || "").trim();
    const id = String(pos.value || "").replace(/^#/, "");
    const match = id
      ? file.html.match(
          new RegExp(
            `id="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">([^<]*)`,
          ),
        )
      : null;
    const cell = match?.[1] ?? "";
    const start = exact && cell ? cell.indexOf(exact) : -1;
    const end = start >= 0 ? start + exact.length : Math.max(1, exact.length);

    pos.refinedBy = {
      type: "TextPositionSelector",
      start: start >= 0 ? start : 0,
      end,
    };
    try {
      ann.annotationPosition = JSON.stringify(pos);
      const offsetMs = parseTranscriptLineAnchorId(id);
      if (offsetMs != null && !isTimestampPageLabel(ann.annotationPageLabel)) {
        ann.annotationPageLabel = formatTimestamp(offsetMs);
      }
      await ann.saveTx();
    } catch (err) {
      ztoolkit.log("repairTranscriptAnnotationPositions failed", err);
    }
  }
}

export async function ensureTranscriptAttachment(item: Zotero.Item): Promise<{
  parent: Zotero.Item;
  attachment: Zotero.Item;
  data: EmbeddedTranscriptData;
} | null> {
  const parent = getRegularItem(item);
  if (!parent || !getYouTubeUrlFromItem(parent)) {
    return null;
  }

  let attachment = findTranscriptAttachment(parent);
  if (!attachment) {
    const result = await fetchAndAttachTranscript(parent, {
      replaceExisting: false,
      showProgress: true,
    });
    if (result !== "attached" && result !== "skipped") {
      return null;
    }
    attachment = findTranscriptAttachment(parent);
  }

  if (!attachment) return null;

  let data = await readTranscriptAttachmentData(attachment);
  if (!data) {
    // Older attachments without embedded JSON — re-fetch once.
    const result = await fetchAndAttachTranscript(parent, {
      replaceExisting: true,
      showProgress: true,
    });
    if (result !== "attached") return null;
    attachment = findTranscriptAttachment(parent);
    if (!attachment) return null;
    data = await readTranscriptAttachmentData(attachment);
  }

  if (!data) return null;

  // Capture legacy frames (+ annotation fields) before stripping HTML.
  const fileBefore = await readTranscriptAttachmentHtml(attachment);
  const legacyFrames = fileBefore ? extractFramesFromHtml(fileBefore.html) : [];
  const legacyFields = fileBefore
    ? extractLegacyFrameAnnotationFields(fileBefore.html)
    : new Map();

  await ensureTranscriptLineAnchors(attachment, data, parent);
  data = (await readTranscriptAttachmentData(attachment)) || data;
  await ensureTranscriptSnapshotAttachment(attachment, data.url);
  await repairTranscriptAnnotationPositions(attachment);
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

  // Migrate legacy HTML frames onto the companion PDF, then strip HTML frames.
  try {
    await ensureFrameImageAnnotations(
      attachment,
      legacyFrames.length ? legacyFrames : undefined,
    );
  } catch (err) {
    ztoolkit.log("ensureFrameImageAnnotations failed", err);
  }

  try {
    const pdf = findFramesPdfAttachment(parent);
    if (pdf && legacyFields.size > 0) {
      await migrateLegacyFrameFieldsToAnnotations(pdf, legacyFields);
    }
  } catch (err) {
    ztoolkit.log(
      "ensureTranscriptAttachment: legacy frame field migrate failed",
      err,
    );
  }

  try {
    const file = await readTranscriptAttachmentHtml(attachment);
    if (file) {
      const next = stripAllTranscriptFramesFromHtml(file.html);
      if (next !== file.html) {
        await Zotero.File.putContentsAsync(file.path, next);
        data = parseEmbeddedTranscriptData(next) || data;
        if (data.frames) {
          const { frames: _drop, ...rest } = data;
          data = rest;
        }
        ztoolkit.log("ensureTranscriptAttachment: stripped legacy HTML frames");
      }
    }
  } catch (err) {
    ztoolkit.log("ensureTranscriptAttachment: HTML frame strip failed", err);
  }

  return { parent, attachment, data };
}

export function getCachedRegularItem(itemID: number): Zotero.Item | null {
  const item = getCachedItem(itemID) ?? Zotero.Items.get(itemID);
  if (!item) return null;
  return getRegularItem(item);
}
