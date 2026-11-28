import {
  type EmbeddedTranscriptData,
  type TranscriptFrame,
  normalizeFrameForEmbed,
  parseEmbeddedTranscriptData,
  replaceEmbeddedTranscriptData,
} from "./embedded-data";
import { transcriptLineAnchorId } from "./line-anchor";

export type { TranscriptFrame };

/** Last caption line at or before `timeMs` (or first line if before all). */
export function snapOffsetToCaptionLine(
  lines: Array<{ offset: number }>,
  timeMs: number,
): number {
  const t = Math.max(0, Math.floor(timeMs));
  if (lines.length === 0) return t;
  let best = lines[0].offset;
  for (const line of lines) {
    if (line.offset <= t) best = line.offset;
    else break;
  }
  return best;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderTranscriptFrameRow(frame: TranscriptFrame): string {
  const embed = normalizeFrameForEmbed(frame);
  // Annotation chrome (color accent, comment) stays on the Zotero item only.
  return `    <tr class="yt-transcript-frame" data-frame-id="${escapeHtml(embed.id)}" data-offset-ms="${Math.floor(embed.offsetMs)}">
      <td class="ts"></td>
      <td class="frame">
        <figure>
          <img src="${escapeHtml(embed.dataUrl)}" alt="" decoding="async" />
        </figure>
      </td>
    </tr>`;
}

/**
 * Remove legacy annotation chrome from frame rows: figcaptions, data-color,
 * and accent style attributes. Images themselves are left intact.
 */
export function stripTranscriptFrameAnnotationChrome(html: string): string {
  return html
    .replace(/<figcaption>[\s\S]*?<\/figcaption>/gi, "")
    .replace(/\s+data-color=(["'])[\s\S]*?\1/gi, "")
    .replace(/\s+style=(["'])--yt-frame-accent:[\s\S]*?\1/gi, "");
}

/** @deprecated Use stripTranscriptFrameAnnotationChrome. */
export function stripTranscriptFrameFigcaptions(html: string): string {
  return stripTranscriptFrameAnnotationChrome(html);
}

/**
 * Insert a frame row immediately after the caption row for `#yt-l-{offsetMs}`.
 * Falls back to appending before `</tbody>` if the anchor is missing.
 */
export function insertTranscriptFrameInHtml(
  html: string,
  frame: TranscriptFrame,
): string {
  const embedFrame = normalizeFrameForEmbed(frame);
  const row = renderTranscriptFrameRow(embedFrame);
  const anchor = transcriptLineAnchorId(embedFrame.offsetMs);
  const anchorRe = new RegExp(
    `(<td\\b[^>]*\\bid\\s*=\\s*["']${anchor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>[\\s\\S]*?<\\/td>\\s*<\\/tr>)`,
    "i",
  );
  let next = html;
  if (anchorRe.test(html)) {
    next = html.replace(anchorRe, `$1\n${row}`);
  } else if (/<\/tbody>/i.test(html)) {
    next = html.replace(/<\/tbody>/i, `${row}\n    </tbody>`);
  } else {
    return html;
  }

  // Frames are no longer stored in embedded JSON — clear any legacy frames[].
  const data = parseEmbeddedTranscriptData(next);
  if (!data) return next;
  const { frames: _drop, ...rest } = data;
  const replaced = replaceEmbeddedTranscriptData(next, rest);
  return replaced ?? next;
}

export function removeTranscriptFrameFromHtml(
  html: string,
  frameId: string,
): string {
  const escaped = frameId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match the whole frame row even when other attrs precede data-frame-id.
  const rowRe = new RegExp(
    `\\s*<tr\\b[^>]*\\bdata-frame-id\\s*=\\s*["']${escaped}["'][^>]*>[\\s\\S]*?<\\/tr>`,
    "i",
  );
  let next = html.replace(rowRe, "");
  // Belt-and-suspenders: drop any leftover img tied to this frame id.
  if (new RegExp(`data-frame-id\\s*=\\s*["']${escaped}["']`, "i").test(next)) {
    next = next.replace(rowRe, "");
  }

  const data = parseEmbeddedTranscriptData(next);
  if (!data) return next;
  const needle = frameId.toUpperCase();
  const frames = (data.frames || []).filter(
    (f) => f.id.toUpperCase() !== needle,
  );
  const nextData: EmbeddedTranscriptData = { ...data };
  if (frames.length > 0) nextData.frames = frames;
  else delete nextData.frames;
  const replaced = replaceEmbeddedTranscriptData(next, nextData);
  return replaced ?? next;
}

/** True when the HTML row or embedded JSON still references this frame id. */
export function htmlHasTranscriptFrame(
  html: string,
  frameId: string,
): boolean {
  const escaped = frameId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (
    new RegExp(`data-frame-id\\s*=\\s*["']${escaped}["']`, "i").test(html)
  ) {
    return true;
  }
  const needle = frameId.toUpperCase();
  return (parseEmbeddedTranscriptData(html)?.frames || []).some(
    (f) => f.id.toUpperCase() === needle,
  );
}

/** Extract frame rows already present in HTML (legacy migration only). */
export function extractFramesFromHtml(html: string): TranscriptFrame[] {
  const fromJson = parseEmbeddedTranscriptData(html)?.frames;
  if (fromJson?.length) return fromJson.slice();

  const frames: TranscriptFrame[] = [];
  const rowRe =
    /<tr\b[^>]*\bclass\s*=\s*["'][^"']*\byt-transcript-frame\b[^"']*["'][^>]*>[\s\S]*?<\/tr>/gi;
  let match: RegExpExecArray | null;
  while ((match = rowRe.exec(html))) {
    const row = match[0];
    const id = /\bdata-frame-id\s*=\s*["']([^"']+)["']/i.exec(row)?.[1];
    const offsetRaw = /\bdata-offset-ms\s*=\s*["'](\d+)["']/i.exec(row)?.[1];
    const dataUrl = /\bsrc\s*=\s*["'](data:image\/[^"']+)["']/i.exec(row)?.[1];
    if (!id || !offsetRaw || !dataUrl) continue;
    frames.push({
      id,
      offsetMs: Number(offsetRaw),
      dataUrl,
    });
  }
  return frames;
}

/** Remove every frame row and clear embedded `frames[]` (captions-only HTML). */
export function stripAllTranscriptFramesFromHtml(html: string): string {
  let next = html.replace(
    /\s*<tr\b[^>]*\b(?:class\s*=\s*["'][^"']*\byt-transcript-frame\b[^"']*["']|data-frame-id\s*=\s*["'][^"']+["'])[^>]*>[\s\S]*?<\/tr>/gi,
    "",
  );
  // Second pass for rows that only match via data-frame-id after class strip quirks.
  next = next.replace(
    /\s*<tr\b[^>]*\bdata-frame-id\s*=\s*["'][^"']+["'][^>]*>[\s\S]*?<\/tr>/gi,
    "",
  );
  const data = parseEmbeddedTranscriptData(next);
  if (!data) return next;
  const { frames: _drop, ...rest } = data;
  return replaceEmbeddedTranscriptData(next, rest) ?? next;
}
