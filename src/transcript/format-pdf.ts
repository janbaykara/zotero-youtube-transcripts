import {
  PDFDocument,
  PDFString,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";

import {
  decodeFrameDataUrl,
  type FramesPdfImage,
} from "./frames-pdf";
import { formatTimestamp } from "./timestamp";
import {
  renderTimestampGlyphPng,
  timestampGlyphDrawSize,
} from "./timestamp-glyph";
import type { TranscriptLine, TranscriptResponse } from "./types";

/** Embedded file name + Subject magic for plugin-readable transcript JSON. */
export const TRANSCRIPT_PDF_EMBED_NAME = "yt-transcript-data.json";
export const TRANSCRIPT_PDF_SUBJECT_PREFIX = "yt-transcript-data:";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
/** Frame pages match letter caption page width (images scale to fit). */
export const MAX_FRAME_PAGE_WIDTH = PAGE_WIDTH;
const MARGIN = 48;
const TITLE_SIZE = 16;
const BODY_SIZE = 11;
const TS_SIZE = 10;
const LINE_GAP = 4;
const TS_COLUMN = 52;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

export type PdfRect = [number, number, number, number];

/** One visual wrap of a caption cue — used for sub-line highlight rects. */
export type TranscriptPdfLayoutRun = {
  /** Inclusive start index into the cue's trimmed text. */
  start: number;
  /** Exclusive end index into the cue's trimmed text. */
  end: number;
  rect: PdfRect;
};

export type TranscriptPdfLayoutLine = {
  offsetMs: number;
  pageIndex: number;
  /** PDF user-space rect covering the full caption block (all wraps). */
  textRect: PdfRect;
  /** Trimmed caption text (geometry only — not annotation state). */
  text: string;
  /** Per-wrap runs for partial-line highlight mapping. */
  runs: TranscriptPdfLayoutRun[];
};

export type TranscriptPdfLayoutFrame = {
  id: string;
  offsetMs: number;
  pageIndex: number;
  imageRect: PdfRect;
};

export type TranscriptPdfLayout = {
  lines: TranscriptPdfLayoutLine[];
  frames: TranscriptPdfLayoutFrame[];
};

/** Machine-readable payload embedded in the PDF — never annotation fields. */
export type TranscriptPdfEmbed = {
  videoId: string;
  title: string;
  url: string;
  lines: TranscriptLine[];
  layout: TranscriptPdfLayout;
};

export type TranscriptPdfFrameInput = {
  id: string;
  offsetMs: number;
  dataUrl: string;
};

export type FormatTranscriptPdfOptions = {
  videoId: string;
  url: string;
  title?: string;
  frames?: TranscriptPdfFrameInput[];
  /** Base zotero:// watch URL (no ?t=); stamps become seek links. */
  watchUrl?: string;
  watchLabel?: string;
};

export type FormatTranscriptPdfResult = {
  bytes: Uint8Array;
  layout: TranscriptPdfLayout;
  embed: TranscriptPdfEmbed;
};

type Cursor = {
  page: PDFPage;
  pageIndex: number;
  y: number;
  /** After a full-bleed frame page, next caption needs a fresh letter page. */
  needLetterPage: boolean;
};

/** Helvetica (WinAnsi) can't encode many Unicode glyphs — replace unknowns. */
function winAnsiSafe(text: string): string {
  return text.replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "?");
}

function wrapText(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string[] {
  const safe = winAnsiSafe(text);
  const words = safe.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = `${current} ${words[i]}`;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      current = next;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

function startLetterPage(doc: PDFDocument, cursor: Cursor): void {
  cursor.page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  cursor.pageIndex += 1;
  cursor.y = PAGE_HEIGHT - MARGIN;
  cursor.needLetterPage = false;
}

function ensureSpace(
  doc: PDFDocument,
  cursor: Cursor,
  needed: number,
): void {
  if (cursor.needLetterPage) {
    startLetterPage(doc, cursor);
  }
  if (cursor.y - needed >= MARGIN) return;
  startLetterPage(doc, cursor);
}

/**
 * Scale image to fit within max frame-page width (contain — never crop).
 * Page size matches the drawn image so the Area ann is still full-bleed.
 */
export function fitFramePageSize(
  imageWidth: number,
  imageHeight: number,
  maxWidth = MAX_FRAME_PAGE_WIDTH,
): { width: number; height: number } {
  const w = Math.max(1, imageWidth);
  const h = Math.max(1, imageHeight);
  const scale = Math.min(1, maxWidth / w);
  return {
    width: w * scale,
    height: h * scale,
  };
}

/**
 * Dedicated full-bleed page for one frame. Page width ≤ letter; image is
 * scaled to fit (contain). Area annotations cover the whole page.
 */
async function addFramePage(
  doc: PDFDocument,
  cursor: Cursor,
  frame: TranscriptPdfFrameInput,
  layout: TranscriptPdfLayout,
): Promise<void> {
  const decoded = decodeFrameDataUrl(frame.dataUrl);
  const offsetMs = Math.max(0, Math.floor(frame.offsetMs));
  if (!decoded) {
    // Still reserve a tiny page so pageIndex stays stable in layout.
    cursor.page = doc.addPage([64, 36]);
    cursor.pageIndex += 1;
    cursor.needLetterPage = true;
    layout.frames.push({
      id: frame.id,
      offsetMs,
      pageIndex: cursor.pageIndex,
      imageRect: [0, 0, 64, 36],
    });
    return;
  }
  const embedded = await embedImage(doc, decoded);
  const { width: drawW, height: drawH } = fitFramePageSize(
    embedded.width,
    embedded.height,
  );
  cursor.page = doc.addPage([drawW, drawH]);
  cursor.pageIndex += 1;
  cursor.page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: drawW,
    height: drawH,
  });
  cursor.needLetterPage = true;
  layout.frames.push({
    id: frame.id,
    offsetMs,
    pageIndex: cursor.pageIndex,
    imageRect: [0, 0, drawW, drawH],
  });
}

function assignFramesToLines(
  lines: TranscriptLine[],
  frames: TranscriptPdfFrameInput[],
): Map<number, TranscriptPdfFrameInput[]> {
  const byLine = new Map<number, TranscriptPdfFrameInput[]>();
  if (lines.length === 0 || frames.length === 0) return byLine;

  const ordered = frames
    .slice()
    .sort((a, b) => a.offsetMs - b.offsetMs || a.id.localeCompare(b.id));

  for (const frame of ordered) {
    let best = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].offset <= frame.offsetMs) best = i;
      else break;
    }
    const list = byLine.get(best) ?? [];
    list.push(frame);
    byLine.set(best, list);
  }
  return byLine;
}

async function embedImage(doc: PDFDocument, image: FramesPdfImage) {
  return image.mime === "image/png"
    ? doc.embedPng(image.bytes)
    : doc.embedJpg(image.bytes);
}

function watchHref(base: string, offsetMs: number): string {
  const ms = Math.max(0, Math.floor(offsetMs));
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}t=${ms}`;
}

/** URI link annotation over a PDF user-space rect. */
function addUriLink(
  doc: PDFDocument,
  page: PDFPage,
  rect: PdfRect,
  uri: string,
): void {
  const [x1, y1, x2, y2] = rect;
  const linkDict = doc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [x1, y1, x2, y2],
    Border: [0, 0, 0],
    A: {
      Type: "Action",
      S: "URI",
      URI: PDFString.of(uri),
    },
  });
  page.node.addAnnot(doc.context.register(linkDict));
}

/**
 * Cache of embedded stamp images — same stamp string reuses one PDF image XObject.
 * Stamps are bitmaps (not text operators), matching HTML's non-selectable
 * `::before { content: attr(data-time) }` column.
 */
async function embedTimestampImage(
  doc: PDFDocument,
  cache: Map<string, PDFImage>,
  stamp: string,
): Promise<{ image: PDFImage; drawW: number; drawH: number }> {
  let image = cache.get(stamp);
  if (!image) {
    const glyph = renderTimestampGlyphPng(stamp);
    image = await doc.embedPng(glyph.bytes);
    cache.set(stamp, image);
  }
  const { width: drawW, height: drawH } = timestampGlyphDrawSize(
    { bytes: new Uint8Array(), width: image.width, height: image.height },
    TS_SIZE - 1,
  );
  return { image, drawW, drawH };
}

/**
 * Build a unified transcript PDF: flowing caption text on letter pages, each
 * frame on its own full-bleed page sized to the image. Embeds layout+lines
 * JSON (no comment/color/tags).
 */
export async function formatTranscriptPdf(
  transcript: TranscriptResponse,
  options: FormatTranscriptPdfOptions,
): Promise<FormatTranscriptPdfResult | null> {
  const lines = (transcript.lines || []).filter(
    (line) => line.text.trim().length > 0,
  );
  if (lines.length === 0) return null;

  const title =
    (options.title ?? transcript.title)?.trim() || "YouTube Transcript";
  const frames = options.frames ?? [];
  const watchUrl = (options.watchUrl || "").trim();
  const watchLabel = (options.watchLabel || "Open watch tab").trim();

  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setProducer("zotero-youtube-transcripts");

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const stampImageCache = new Map<string, PDFImage>();

  const layout: TranscriptPdfLayout = { lines: [], frames: [] };
  const framesByLine = assignFramesToLines(lines, frames);

  const cursor: Cursor = {
    page: doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]),
    pageIndex: 0,
    y: PAGE_HEIGHT - MARGIN,
    needLetterPage: false,
  };

  // Title
  const titleLines = wrapText(title, fontBold, TITLE_SIZE, CONTENT_WIDTH);
  for (const tl of titleLines) {
    ensureSpace(doc, cursor, TITLE_SIZE + 6);
    cursor.page.drawText(tl, {
      x: MARGIN,
      y: cursor.y - TITLE_SIZE,
      size: TITLE_SIZE,
      font: fontBold,
      color: rgb(0.1, 0.1, 0.1),
    });
    cursor.y -= TITLE_SIZE + 6;
  }
  cursor.y -= 8;

  // Meta: source URL + watch-tab link (like the HTML header).
  if (options.url) {
    const urlLines = wrapText(options.url, font, 9, CONTENT_WIDTH);
    for (const ul of urlLines) {
      ensureSpace(doc, cursor, 12);
      const y = cursor.y - 9;
      cursor.page.drawText(ul, {
        x: MARGIN,
        y,
        size: 9,
        font,
        color: rgb(0.35, 0.35, 0.4),
      });
      cursor.y -= 12;
    }
  }
  if (watchUrl) {
    ensureSpace(doc, cursor, 14);
    const labelWidth = font.widthOfTextAtSize(watchLabel, 10);
    const y = cursor.y - 10;
    cursor.page.drawText(watchLabel, {
      x: MARGIN,
      y,
      size: 10,
      font: fontBold,
      color: rgb(0.1, 0.35, 0.7),
    });
    addUriLink(doc, cursor.page, [MARGIN, y - 2, MARGIN + labelWidth + 4, y + 12], watchUrl);
    cursor.y -= 16;
  }
  cursor.y -= 6;

  const textMaxWidth = CONTENT_WIDTH - TS_COLUMN;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text.trim();
    const wrapped = wrapText(text, font, BODY_SIZE, textMaxWidth);
    const blockHeight =
      wrapped.length * (BODY_SIZE + LINE_GAP) + LINE_GAP;

    ensureSpace(doc, cursor, blockHeight);

    const stamp = formatTimestamp(line.offset);
    const { image: stampImg, drawW: stampW, drawH: stampH } =
      await embedTimestampImage(doc, stampImageCache, stamp);
    const stampY = cursor.y - BODY_SIZE;
    // Image column — never enters the PDF text layer / selection stream.
    cursor.page.drawImage(stampImg, {
      x: MARGIN,
      y: stampY,
      width: stampW,
      height: stampH,
    });

    // Clickable seek target over the timestamp column.
    if (watchUrl) {
      addUriLink(
        doc,
        cursor.page,
        [
          MARGIN,
          stampY - 2,
          MARGIN + Math.max(TS_COLUMN - 4, stampW + 4),
          cursor.y + 2,
        ],
        watchHref(watchUrl, line.offset),
      );
    }

    const textX = MARGIN + TS_COLUMN;
    const textTop = cursor.y;
    const runs: TranscriptPdfLayoutRun[] = [];
    let charAt = 0;
    for (let wi = 0; wi < wrapped.length; wi++) {
      const part = wrapped[wi];
      const partWidth = font.widthOfTextAtSize(part, BODY_SIZE);
      const runTop = cursor.y;
      const runBottom = cursor.y - BODY_SIZE;
      cursor.page.drawText(part, {
        x: textX,
        y: cursor.y - BODY_SIZE,
        size: BODY_SIZE,
        font,
        color: rgb(0.05, 0.05, 0.05),
      });
      // Map this visual line back onto the unwrapped caption string.
      // wrapText joins with spaces; recover the slice length from `part`.
      const runStart = charAt;
      const runEnd = Math.min(text.length, runStart + part.length);
      runs.push({
        start: runStart,
        end: runEnd,
        rect: [textX, runBottom, textX + partWidth, runTop],
      });
      charAt = runEnd;
      // Account for the space wrapText inserted between words across wraps.
      if (wi < wrapped.length - 1 && charAt < text.length && text[charAt] === " ") {
        charAt += 1;
      }
      cursor.y -= BODY_SIZE + LINE_GAP;
    }
    const textBottom = cursor.y + LINE_GAP;
    const textWidth = Math.min(
      textMaxWidth,
      Math.max(
        font.widthOfTextAtSize(text, BODY_SIZE),
        ...wrapped.map((w) => font.widthOfTextAtSize(w, BODY_SIZE)),
      ),
    );

    layout.lines.push({
      offsetMs: Math.max(0, Math.floor(line.offset)),
      pageIndex: cursor.pageIndex,
      textRect: [textX, textBottom, textX + textWidth, textTop],
      text,
      runs,
    });

    // Frames owned by this caption: each gets its own full-bleed page.
    const owned = framesByLine.get(i) ?? [];
    for (const frame of owned) {
      await addFramePage(doc, cursor, frame, layout);
    }
  }

  const embed: TranscriptPdfEmbed = {
    videoId: options.videoId,
    title,
    url: options.url,
    lines,
    layout,
  };

  const json = serializeTranscriptPdfEmbed(embed);
  const jsonBytes = new TextEncoder().encode(json);

  doc.setSubject(`${TRANSCRIPT_PDF_SUBJECT_PREFIX}${json}`);
  await doc.attach(jsonBytes, TRANSCRIPT_PDF_EMBED_NAME, {
    mimeType: "application/json",
    description: "YouTube transcript lines and layout (plugin data)",
  });

  const bytes = await doc.save();
  return { bytes, layout, embed };
}

/** Serialize embed payload — captions + layout only. */
export function serializeTranscriptPdfEmbed(embed: TranscriptPdfEmbed): string {
  const payload: TranscriptPdfEmbed = {
    videoId: embed.videoId,
    title: embed.title,
    url: embed.url,
    lines: embed.lines,
    layout: {
      lines: embed.layout.lines.map((l) => ({
        offsetMs: l.offsetMs,
        pageIndex: l.pageIndex,
        textRect: l.textRect,
        text: l.text,
        runs: l.runs.map((r) => ({
          start: r.start,
          end: r.end,
          rect: r.rect,
        })),
      })),
      frames: embed.layout.frames.map((f) => ({
        id: f.id,
        offsetMs: f.offsetMs,
        pageIndex: f.pageIndex,
        imageRect: f.imageRect,
      })),
    },
  };
  return JSON.stringify(payload);
}

function parseEmbedPayload(raw: unknown): TranscriptPdfEmbed | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = raw as Partial<TranscriptPdfEmbed>;
  if (
    typeof parsed.videoId !== "string" ||
    !parsed.videoId ||
    typeof parsed.title !== "string" ||
    typeof parsed.url !== "string" ||
    !Array.isArray(parsed.lines) ||
    !parsed.layout ||
    typeof parsed.layout !== "object"
  ) {
    return null;
  }

  const lines: TranscriptLine[] = [];
  for (const line of parsed.lines) {
    if (
      !line ||
      typeof line.text !== "string" ||
      typeof line.offset !== "number" ||
      typeof line.duration !== "number"
    ) {
      return null;
    }
    lines.push({
      text: line.text,
      offset: line.offset,
      duration: line.duration,
    });
  }

  const layoutLines: TranscriptPdfLayoutLine[] = [];
  if (!Array.isArray(parsed.layout.lines)) return null;
  for (const entry of parsed.layout.lines) {
    if (
      !entry ||
      typeof entry.offsetMs !== "number" ||
      typeof entry.pageIndex !== "number" ||
      !Array.isArray(entry.textRect) ||
      entry.textRect.length < 4
    ) {
      return null;
    }
    const text =
      typeof (entry as { text?: unknown }).text === "string"
        ? (entry as { text: string }).text
        : "";
    const runs: TranscriptPdfLayoutRun[] = [];
    const rawRuns = (entry as { runs?: unknown }).runs;
    if (Array.isArray(rawRuns)) {
      for (const run of rawRuns) {
        if (
          !run ||
          typeof run.start !== "number" ||
          typeof run.end !== "number" ||
          !Array.isArray(run.rect) ||
          run.rect.length < 4
        ) {
          continue;
        }
        runs.push({
          start: run.start,
          end: run.end,
          rect: [
            Number(run.rect[0]),
            Number(run.rect[1]),
            Number(run.rect[2]),
            Number(run.rect[3]),
          ],
        });
      }
    }
    // Legacy embeds without runs: one full-block run.
    if (runs.length === 0 && text) {
      runs.push({
        start: 0,
        end: text.length,
        rect: [
          Number(entry.textRect[0]),
          Number(entry.textRect[1]),
          Number(entry.textRect[2]),
          Number(entry.textRect[3]),
        ],
      });
    }
    layoutLines.push({
      offsetMs: entry.offsetMs,
      pageIndex: entry.pageIndex,
      textRect: [
        Number(entry.textRect[0]),
        Number(entry.textRect[1]),
        Number(entry.textRect[2]),
        Number(entry.textRect[3]),
      ],
      text,
      runs,
    });
  }

  const layoutFrames: TranscriptPdfLayoutFrame[] = [];
  if (Array.isArray(parsed.layout.frames)) {
    for (const entry of parsed.layout.frames) {
      if (
        !entry ||
        typeof entry.id !== "string" ||
        !entry.id ||
        typeof entry.offsetMs !== "number" ||
        typeof entry.pageIndex !== "number" ||
        !Array.isArray(entry.imageRect) ||
        entry.imageRect.length < 4
      ) {
        continue;
      }
      layoutFrames.push({
        id: entry.id,
        offsetMs: entry.offsetMs,
        pageIndex: entry.pageIndex,
        imageRect: [
          Number(entry.imageRect[0]),
          Number(entry.imageRect[1]),
          Number(entry.imageRect[2]),
          Number(entry.imageRect[3]),
        ],
      });
    }
  }

  return {
    videoId: parsed.videoId,
    title: parsed.title,
    url: parsed.url,
    lines,
    layout: { lines: layoutLines, frames: layoutFrames },
  };
}

/** Read plugin embed from PDF Subject (primary) after load. */
export async function parseTranscriptPdfEmbed(
  pdfBytes: Uint8Array,
): Promise<TranscriptPdfEmbed | null> {
  try {
    const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    const subject = doc.getSubject() || "";
    if (subject.startsWith(TRANSCRIPT_PDF_SUBJECT_PREFIX)) {
      const json = subject.slice(TRANSCRIPT_PDF_SUBJECT_PREFIX.length);
      try {
        return parseEmbedPayload(JSON.parse(json));
      } catch {
        // fall through
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/** Convenience: captions-only PDF (no frames). */
export async function formatTranscriptPdfFromResponse(
  transcript: TranscriptResponse,
  url: string,
  videoId: string,
): Promise<FormatTranscriptPdfResult | null> {
  return formatTranscriptPdf(transcript, { url, videoId });
}
