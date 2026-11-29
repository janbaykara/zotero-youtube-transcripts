import type { TranscriptLine, TranscriptResponse } from "./types";

export const TRANSCRIPT_DATA_SCRIPT_ID = "yt-transcript-data";

/**
 * Frame snapshot identity. Durable storage is the unified transcript PDF
 * (page imagery) + image annotation cache — not embedded annotation fields.
 */
export interface TranscriptFrame {
  id: string;
  offsetMs: number;
  dataUrl: string;
}

/** Watch-UI overlay: color/comment come from the Zotero image annotation. */
export type TranscriptFrameView = TranscriptFrame & {
  comment?: string;
  color?: string;
};

export interface EmbeddedTranscriptData {
  videoId: string;
  title: string;
  url: string;
  lines: TranscriptLine[];
  /** @deprecated Legacy only — stripped on serialize/ensure; frames live on PDF. */
  frames?: TranscriptFrame[];
}

export type LegacyFrameAnnotationFields = {
  comment?: string;
  color?: string;
};

export function buildEmbeddedTranscriptData(
  transcript: TranscriptResponse,
  url: string,
  videoId: string,
  _frames?: TranscriptFrame[],
): EmbeddedTranscriptData {
  return {
    videoId,
    title: transcript.title?.trim() || "YouTube Transcript",
    url,
    lines: transcript.lines,
  };
}

/** Keep only image placement fields in embedded JSON. */
export function normalizeFrameForEmbed(
  frame: TranscriptFrame | TranscriptFrameView,
): TranscriptFrame {
  return {
    id: frame.id,
    offsetMs: Math.max(0, Math.floor(frame.offsetMs)),
    dataUrl: frame.dataUrl,
  };
}

/** Serialize for a non-executing <script type="application/json"> tag. */
export function serializeEmbeddedTranscriptData(
  data: EmbeddedTranscriptData,
): string {
  // Captions-only — frame pixels live as PDF page content + image annotations.
  const payload: EmbeddedTranscriptData = {
    videoId: data.videoId,
    title: data.title,
    url: data.url,
    lines: data.lines,
  };
  // Prevent early </script> termination if a caption ever contains that sequence.
  return JSON.stringify(payload).replace(/</g, "\\u003c");
}

/**
 * Read legacy annotation fields from embedded JSON before they are dropped.
 * Used once to migrate onto Zotero image annotations.
 */
export function extractLegacyFrameAnnotationFields(
  html: string,
): Map<string, LegacyFrameAnnotationFields> {
  const out = new Map<string, LegacyFrameAnnotationFields>();
  if (!html) return out;
  const pattern = new RegExp(
    `<script\\s+type=["']application/json["']\\s+id=["']${TRANSCRIPT_DATA_SCRIPT_ID}["']\\s*>\\s*([\\s\\S]*?)\\s*</script>`,
    "i",
  );
  const match = html.match(pattern);
  if (!match?.[1]) return out;
  try {
    const parsed = JSON.parse(match[1]) as {
      frames?: Array<{
        id?: unknown;
        comment?: unknown;
        color?: unknown;
      }>;
    };
    if (!Array.isArray(parsed.frames)) return out;
    for (const raw of parsed.frames) {
      if (!raw || typeof raw.id !== "string" || !raw.id) continue;
      const fields: LegacyFrameAnnotationFields = {};
      if (typeof raw.comment === "string" && raw.comment.trim()) {
        fields.comment = raw.comment.trim();
      }
      if (typeof raw.color === "string" && raw.color.trim()) {
        fields.color = raw.color.trim();
      }
      if (fields.comment || fields.color) out.set(raw.id, fields);
    }
  } catch {
    // ignore
  }
  return out;
}

/** @deprecated Use extractLegacyFrameAnnotationFields. */
export function extractLegacyFrameComments(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, fields] of extractLegacyFrameAnnotationFields(html)) {
    if (fields.comment) out.set(id, fields.comment);
  }
  return out;
}

function parseFrame(raw: unknown): TranscriptFrame | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Partial<TranscriptFrame>;
  if (
    typeof entry.id !== "string" ||
    !entry.id ||
    typeof entry.offsetMs !== "number" ||
    !Number.isFinite(entry.offsetMs) ||
    typeof entry.dataUrl !== "string" ||
    !entry.dataUrl.startsWith("data:image/")
  ) {
    return null;
  }
  // Ignore comment/color/tags — those belong on Zotero annotations.
  return {
    id: entry.id,
    offsetMs: Math.max(0, Math.floor(entry.offsetMs)),
    dataUrl: entry.dataUrl,
  };
}

export function parseEmbeddedTranscriptData(
  html: string,
): EmbeddedTranscriptData | null {
  if (!html) return null;

  const pattern = new RegExp(
    `<script\\s+type=["']application/json["']\\s+id=["']${TRANSCRIPT_DATA_SCRIPT_ID}["']\\s*>\\s*([\\s\\S]*?)\\s*</script>`,
    "i",
  );
  const match = html.match(pattern);
  if (!match?.[1]) return null;

  try {
    const parsed = JSON.parse(match[1]) as Partial<EmbeddedTranscriptData>;
    if (
      typeof parsed.videoId !== "string" ||
      !parsed.videoId ||
      typeof parsed.title !== "string" ||
      typeof parsed.url !== "string" ||
      !Array.isArray(parsed.lines)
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
    const frames: TranscriptFrame[] = [];
    if (Array.isArray(parsed.frames)) {
      for (const raw of parsed.frames) {
        const frame = parseFrame(raw);
        if (frame) frames.push(frame);
      }
    }
    const data: EmbeddedTranscriptData = {
      videoId: parsed.videoId,
      title: parsed.title,
      url: parsed.url,
      lines,
    };
    if (frames.length > 0) data.frames = frames;
    return data;
  } catch {
    return null;
  }
}

/** Replace the embedded JSON script body; returns null if the script is missing. */
export function replaceEmbeddedTranscriptData(
  html: string,
  data: EmbeddedTranscriptData,
): string | null {
  const pattern = new RegExp(
    `(<script\\s+type=["']application/json["']\\s+id=["']${TRANSCRIPT_DATA_SCRIPT_ID}["']\\s*>)([\\s\\S]*?)(</script>)`,
    "i",
  );
  if (!pattern.test(html)) return null;
  return html.replace(
    pattern,
    `$1\n${serializeEmbeddedTranscriptData(data)}\n$3`,
  );
}
