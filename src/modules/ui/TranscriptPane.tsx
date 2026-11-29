import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";

import { findActiveBlockIndex } from "../../transcript/active-line";
import { formatAnnotationCommentHtml } from "../../transcript/comment-html";
import type { TranscriptFrameView } from "../../transcript/embedded-data";
import { transcriptLineAnchorId } from "../../transcript/line-anchor";
import { computeParagraphStarts } from "../../transcript/paragraph-breaks";
import { formatTimestamp } from "../../transcript/timestamp";
import type { TranscriptBlock } from "../../transcript/types";
import {
  catalogTranscriptLines,
  lineCaretAtPoint,
  rangesBetweenCarets,
  selectionAnchorInTranscript,
  selectionRangesInTranscript,
  type SelectionAnchor,
  type TranscriptHighlight,
  type TranscriptSelectionRange,
} from "../transcript-annotations";
import type { TranscriptFindMatch } from "../transcript-find";
import { getString } from "../../utils/locale";

export type SelectionPublish = {
  anchor: SelectionAnchor | null;
  /**
   * When set, replace the pending multi-line snapshot (pointerup).
   * Omit on selectionchange/scroll so a collapsed/shrunk live selection
   * cannot wipe a longer snapshot before the colour popover is used.
   */
  ranges?: TranscriptSelectionRange[];
  /** Clear pending ranges (new pointerdown / start of a fresh gesture). */
  resetPending?: boolean;
};

interface TranscriptPaneProps {
  blocks: TranscriptBlock[];
  currentTimeMs: number;
  autoscroll: boolean;
  jumpToken: number;
  highlights: TranscriptHighlight[];
  /** Frame snapshots from transcript PDF image annotations (gutter thumbnails). */
  frames?: TranscriptFrameView[];
  /** Flow captions as continuous prose with paragraph breaks. */
  paragraphMode?: boolean;
  /** Frozen create-session ranges — painted after native selection is cleared. */
  pendingRanges?: TranscriptSelectionRange[];
  findMatches?: TranscriptFindMatch[];
  activeMatchIndex?: number;
  /** When true, skip player-driven autoscroll so find can own the viewport. */
  findActive?: boolean;
  /** Fired on user-initiated scroll (not programmatic follow/find/jump). */
  onUserScroll?: () => void;
  onSeek: (offsetMs: number) => void;
  onSelectionAnchor: (publish: SelectionPublish) => void;
  onMarkClick: (
    highlight: TranscriptHighlight,
    anchor: SelectionAnchor,
  ) => void;
  onFrameClick?: (frame: TranscriptFrameView, anchor: SelectionAnchor) => void;
}

type LineFindHit = {
  start: number;
  end: number;
  matchIndex: number;
};

type LinePendingHit = {
  start: number;
  end: number;
};

function highlightsForLine(
  highlights: TranscriptHighlight[],
  lineOffsetMs: number,
): TranscriptHighlight[] {
  return highlights.filter((h) => h.lineOffsetMs === lineOffsetMs);
}

function marksWithComments(
  marks: TranscriptHighlight[],
): TranscriptHighlight[] {
  return marks.filter((m) => !!m.comment?.trim());
}

function framesForLine(
  frames: TranscriptFrameView[],
  lineOffsetMs: number,
): TranscriptFrameView[] {
  return frames.filter((f) => f.offsetMs === lineOffsetMs);
}

/** Nested decorative marks (find + pending selection) around a text slice. */
function wrapDecorativeMarks(
  slice: string,
  findHit: LineFindHit | undefined,
  pending: boolean,
  activeMatchIndex: number,
  keyBase: string,
): ComponentChildren {
  if (!findHit && !pending) return slice;

  let content: ComponentChildren = slice;
  if (findHit) {
    content = (
      <mark
        className={`yt-watch-find-match${
          findHit.matchIndex === activeMatchIndex ? " current" : ""
        }`}
        data-find-match={String(findHit.matchIndex)}
      >
        {content}
      </mark>
    );
  }
  if (pending) {
    content = <mark className="yt-watch-pending-selection">{content}</mark>;
  }
  // Stable key for top-level segment lists.
  return <span key={keyBase}>{content}</span>;
}

/** Same annotation covers the end of this cue and the start of the next. */
function continuingMark(
  marks: TranscriptHighlight[],
  textLen: number,
  nextMarks: TranscriptHighlight[],
): TranscriptHighlight | null {
  for (const mark of marks) {
    if (mark.end < textLen) continue;
    if (nextMarks.some((next) => next.id === mark.id && next.start === 0)) {
      return mark;
    }
  }
  return null;
}

function pendingContinues(
  pending: LinePendingHit[],
  textLen: number,
  nextPending: LinePendingHit[],
): boolean {
  return (
    pending.some((hit) => hit.end >= textLen) &&
    nextPending.some((hit) => hit.start === 0 && hit.end > 0)
  );
}

/** Render caption text with annotation, find, and pending-selection marks. */
function renderHighlightedText(
  text: string,
  marks: TranscriptHighlight[],
  findHits: LineFindHit[],
  pendingHits: LinePendingHit[],
  activeMatchIndex: number,
  onMarkClick: (
    highlight: TranscriptHighlight,
    anchor: SelectionAnchor,
  ) => void,
  /** Fold the paragraph-mode inter-cue space into a continuing mark. */
  bridge?: {
    mark: TranscriptHighlight | null;
    pending: boolean;
  },
): ComponentChildren {
  if (marks.length === 0 && findHits.length === 0 && pendingHits.length === 0) {
    return text;
  }

  const points = new Set<number>([0, text.length]);
  for (const mark of marks) {
    points.add(Math.max(0, Math.min(text.length, mark.start)));
    points.add(Math.max(0, Math.min(text.length, mark.end)));
  }
  for (const hit of findHits) {
    points.add(Math.max(0, Math.min(text.length, hit.start)));
    points.add(Math.max(0, Math.min(text.length, hit.end)));
  }
  for (const hit of pendingHits) {
    points.add(Math.max(0, Math.min(text.length, hit.start)));
    points.add(Math.max(0, Math.min(text.length, hit.end)));
  }
  const edges = [...points].sort((a, b) => a - b);
  const nodes: ComponentChildren[] = [];
  const bridgeMark = bridge?.mark ?? null;
  const bridgePending = !!bridge?.pending;

  for (let i = 0; i < edges.length - 1; i++) {
    const start = edges[i];
    const end = edges[i + 1];
    if (end <= start) continue;
    const atCueEnd = end >= text.length;
    const trailingSpace =
      atCueEnd &&
      ((bridgeMark && bridgeMark.start <= start && bridgeMark.end >= end) ||
        (bridgePending &&
          pendingHits.some((h) => h.start <= start && h.end >= end)));
    const slice = `${text.slice(start, end)}${trailingSpace ? " " : ""}`;
    const covering = marks.filter((m) => m.start <= start && m.end >= end);
    const findHit = findHits.find((h) => h.start <= start && h.end >= end);
    const pending = pendingHits.some((h) => h.start <= start && h.end >= end);
    const keyBase = `seg-${start}-${end}`;

    if (covering.length === 0) {
      nodes.push(
        wrapDecorativeMarks(slice, findHit, pending, activeMatchIndex, keyBase),
      );
      continue;
    }
    const top = covering[covering.length - 1];
    const tip = top.comment?.trim()
      ? `${top.text}\n\n${top.comment.replace(/<[^>]+>/g, "")}`
      : top.text;
    nodes.push(
      <mark
        key={`${top.key}-${start}-${end}`}
        className="yt-watch-mark"
        data-annotation-id={String(top.id)}
        style={{ backgroundColor: markBackground(top.color) }}
        title={tip}
        onMouseDown={(event) => {
          // Keep click from collapsing into a text-selection create flow.
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const el = event.currentTarget as HTMLElement;
          const rect = el.getBoundingClientRect();
          onMarkClick(top, {
            clientX: rect.right + 8,
            clientY: rect.top + rect.height / 2,
          });
        }}
      >
        {wrapDecorativeMarks(
          slice,
          findHit,
          pending,
          activeMatchIndex,
          keyBase,
        )}
      </mark>,
    );
  }
  return nodes;
}

function markBackground(color: string): string {
  return `color-mix(in srgb, ${color} 55%, transparent)`;
}

function scrollPaneToElement(
  pane: HTMLElement,
  el: HTMLElement,
  behavior: ScrollBehavior = "smooth",
) {
  const paneRect = pane.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const offset =
    elRect.top - paneRect.top - paneRect.height / 2 + elRect.height / 2;
  const target = pane.scrollTop + offset;
  try {
    pane.scrollTo({ top: Math.max(0, target), behavior });
  } catch {
    pane.scrollTop = Math.max(0, target);
  }
}

export function TranscriptPane({
  blocks,
  currentTimeMs,
  autoscroll,
  jumpToken,
  highlights,
  frames = [],
  paragraphMode = true,
  pendingRanges = [],
  findMatches = [],
  activeMatchIndex = -1,
  findActive = false,
  onUserScroll,
  onSeek,
  onSelectionAnchor,
  onMarkClick,
  onFrameClick,
}: TranscriptPaneProps) {
  const activeIndex = findActiveBlockIndex(blocks, currentTimeMs);
  const paragraphStarts = paragraphMode ? computeParagraphStarts(blocks) : null;
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledIndex = useRef<number>(-1);
  const lastFindScrollIndex = useRef<number>(-1);
  const pointerDownRef = useRef(false);
  const dragStartCaretRef = useRef<{
    lineOffsetMs: number;
    offset: number;
  } | null>(null);
  const onUserScrollRef = useRef(onUserScroll);
  onUserScrollRef.current = onUserScroll;
  const autoscrollRef = useRef(autoscroll);
  autoscrollRef.current = autoscroll;

  /** Pin comment stacks into the reserved right gutter (paragraph mode). */
  useLayoutEffect(() => {
    if (!paragraphMode) return;
    const pane = listRef.current;
    if (!pane) return;
    const inner = pane.querySelector(
      ".yt-watch-transcript-inner",
    ) as HTMLElement | null;
    if (!inner) return;

    const place = () => {
      const innerTop = inner.getBoundingClientRect().top;
      const stacks = pane.querySelectorAll(".yt-watch-line-comments");
      for (let i = 0; i < stacks.length; i++) {
        const stack = stacks[i] as HTMLElement;
        const line = stack.closest(".yt-watch-line");
        const text = line?.querySelector(".yt-watch-line-text");
        if (!text) continue;
        const top = text.getBoundingClientRect().top - innerTop;
        stack.style.top = `${Math.max(0, top)}px`;
      }
    };

    place();
    const win = pane.ownerDocument.defaultView;
    const ResizeObserverCtor = win?.ResizeObserver;
    const ro = ResizeObserverCtor ? new ResizeObserverCtor(place) : null;
    ro?.observe(inner);
    ro?.observe(pane);
    win?.addEventListener("resize", place);
    return () => {
      ro?.disconnect();
      win?.removeEventListener("resize", place);
    };
  }, [paragraphMode, blocks, highlights, frames, pendingRanges, findMatches]);

  useEffect(() => {
    if (findActive) return;
    if (activeIndex < 0) return;
    if (!autoscroll && jumpToken === 0) return;
    if (
      autoscroll &&
      activeIndex === lastScrolledIndex.current &&
      jumpToken === 0
    ) {
      return;
    }

    const pane = listRef.current;
    const el = activeRef.current;
    if (!pane || !el) return;

    lastScrolledIndex.current = activeIndex;
    scrollPaneToElement(pane, el);
  }, [activeIndex, autoscroll, jumpToken, findActive]);

  useEffect(() => {
    lastFindScrollIndex.current = -1;
  }, [findMatches]);

  useEffect(() => {
    if (!findActive || activeMatchIndex < 0) return;
    if (activeMatchIndex === lastFindScrollIndex.current) return;
    const pane = listRef.current;
    if (!pane) return;
    const el = pane.querySelector(
      `[data-find-match="${activeMatchIndex}"]`,
    ) as HTMLElement | null;
    if (!el) return;
    lastFindScrollIndex.current = activeMatchIndex;
    scrollPaneToElement(pane, el);
  }, [findActive, activeMatchIndex, findMatches]);

  useEffect(() => {
    if (jumpToken > 0) {
      lastScrolledIndex.current = -1;
    }
  }, [jumpToken]);

  useEffect(() => {
    const pane = listRef.current;
    if (!pane) return;
    const doc = pane.ownerDocument;

    const closestIn = (target: EventTarget | null, sel: string): boolean =>
      !!(target as { closest?: (s: string) => unknown } | null)?.closest?.(sel);

    const clearNativeSelection = () => {
      try {
        pane.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
    };

    /**
     * Finalize a create session once on pointerup.
     * Clear the native selection *before* setState so popover mount does not
     * re-render caption nodes under an active Selection (hang risk). Pending
     * ranges are painted as `.yt-watch-pending-selection` instead.
     */
    const finalizeCreateSession = (clientX: number, clientY: number) => {
      const start = dragStartCaretRef.current;
      let ranges: ReturnType<typeof rangesBetweenCarets> = [];
      if (start) {
        const end = lineCaretAtPoint(pane, clientX, clientY);
        if (end) {
          ranges = rangesBetweenCarets(
            catalogTranscriptLines(pane),
            start,
            end,
          );
        }
      }
      if (ranges.length === 0) {
        ranges = selectionRangesInTranscript(pane);
      }
      if (ranges.length === 0) return;

      const nativeAnchor = selectionAnchorInTranscript(pane);
      const anchor = nativeAnchor ?? { clientX: clientX + 8, clientY };
      clearNativeSelection();
      onSelectionAnchor({ anchor, ranges });
    };

    const onPointerDown = (event: PointerEvent) => {
      if (
        closestIn(event.target, ".yt-watch-highlight-popover") ||
        closestIn(event.target, ".yt-watch-display-popover") ||
        closestIn(event.target, ".yt-watch-bottom-dock")
      ) {
        return;
      }
      // Timestamp seek: do not enter is-selecting — that CSS sets
      // pointer-events:none on .yt-watch-line-time and drops the click.
      if (closestIn(event.target, ".yt-watch-line-time")) {
        pointerDownRef.current = false;
        dragStartCaretRef.current = null;
        pane.classList.remove("is-selecting");
        return;
      }
      if (
        closestIn(event.target, ".yt-watch-mark") ||
        closestIn(event.target, ".yt-watch-line-comment") ||
        closestIn(event.target, ".yt-watch-line-frame")
      ) {
        // Existing highlight/comment/frame click → edit UI, not create-from-selection.
        pointerDownRef.current = false;
        dragStartCaretRef.current = null;
        pane.classList.remove("is-selecting");
        onSelectionAnchor({ anchor: null, resetPending: true });
        return;
      }
      if (!pane.contains(event.target as Node)) return;
      pointerDownRef.current = true;
      pane.classList.add("is-selecting");
      const caret = lineCaretAtPoint(pane, event.clientX, event.clientY);
      dragStartCaretRef.current = caret
        ? { lineOffsetMs: caret.lineOffsetMs, offset: caret.offset }
        : null;
      onSelectionAnchor({ anchor: null, resetPending: true });
    };
    const onPointerUp = (event: PointerEvent) => {
      if (
        pointerDownRef.current &&
        dragStartCaretRef.current &&
        !closestIn(event.target, ".yt-watch-highlight-popover") &&
        !closestIn(event.target, ".yt-watch-display-popover") &&
        !closestIn(event.target, ".yt-watch-bottom-dock") &&
        !closestIn(event.target, ".yt-watch-line-time")
      ) {
        finalizeCreateSession(event.clientX, event.clientY);
      }
      pointerDownRef.current = false;
      dragStartCaretRef.current = null;
      pane.classList.remove("is-selecting");
    };
    const syncScrolledFade = () => {
      const section = pane.closest(".yt-watch-transcript-section");
      section?.classList.toggle("is-scrolled", pane.scrollTop > 2);
    };
    syncScrolledFade();

    const onScroll = () => {
      syncScrolledFade();
    };

    // Only real mouse/trackpad wheel input pauses autoscroll — not
    // programmatic follow, find, jump, or layout-driven scroll events.
    const onWheel = (event: WheelEvent) => {
      if (!event.isTrusted) return;
      if (event.deltaY === 0 && event.deltaX === 0) return;
      if (!autoscrollRef.current) return;
      onUserScrollRef.current?.();
    };

    // No selectionchange listener — it re-enters publish after popover mount
    // re-renders caption nodes and can hang the chrome process.

    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointerup", onPointerUp, true);
    pane.addEventListener("scroll", onScroll, { passive: true });
    pane.addEventListener("wheel", onWheel, { passive: true });

    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointerup", onPointerUp, true);
      pane.removeEventListener("scroll", onScroll);
      pane.removeEventListener("wheel", onWheel);
      pane.classList.remove("is-selecting");
      pane
        .closest(".yt-watch-transcript-section")
        ?.classList.remove("is-scrolled");
    };
  }, [onSelectionAnchor]);

  return (
    <div ref={listRef} className="yt-watch-transcript-pane">
      <div className="yt-watch-transcript-inner">
        <ul className="yt-watch-transcript-list">
          {blocks.map((block, index) => {
            const active = index === activeIndex;
            const text = block.quote.trim();
            const lineMarks = highlightsForLine(
              highlights,
              block.quoteTimeOffset,
            );
            const nextBlock = blocks[index + 1];
            const nextMarks = nextBlock
              ? highlightsForLine(highlights, nextBlock.quoteTimeOffset)
              : [];
            const lineFindHits: LineFindHit[] = [];
            for (let mi = 0; mi < findMatches.length; mi++) {
              for (const seg of findMatches[mi].segments) {
                if (seg.blockIndex === index) {
                  lineFindHits.push({
                    start: seg.start,
                    end: seg.end,
                    matchIndex: mi,
                  });
                }
              }
            }
            const linePendingHits: LinePendingHit[] = pendingRanges
              .filter((r) => r.lineOffsetMs === block.quoteTimeOffset)
              .map((r) => ({ start: r.start, end: r.end }));
            const nextPendingHits: LinePendingHit[] = nextBlock
              ? pendingRanges
                  .filter((r) => r.lineOffsetMs === nextBlock.quoteTimeOffset)
                  .map((r) => ({ start: r.start, end: r.end }))
              : [];
            const bridgeMark = paragraphMode
              ? continuingMark(lineMarks, text.length, nextMarks)
              : null;
            const bridgePending =
              paragraphMode &&
              pendingContinues(linePendingHits, text.length, nextPendingHits);
            const commentedMarks = marksWithComments(lineMarks);
            const lineFrames = framesForLine(frames, block.quoteTimeOffset);
            const hasGutter =
              commentedMarks.length > 0 || lineFrames.length > 0;
            const timeLabel = formatTimestamp(block.quoteTimeOffset);
            const anchorId = transcriptLineAnchorId(block.quoteTimeOffset);
            const paragraphStart = !!paragraphStarts?.[index];
            return (
              <li
                key={`${block.quoteTimeOffset}-${index}`}
                className={paragraphStart ? "paragraph-start" : undefined}
              >
                <div
                  ref={active ? activeRef : undefined}
                  className={`yt-watch-line${active ? " active" : ""}${
                    hasGutter ? " has-comment" : ""
                  }`}
                >
                  {/*
                    Caption text is first in DOM order so multi-line selection
                    walks captions contiguously. Time/comment are placed via
                    grid columns; timestamps use attr() (no text nodes).
                  */}
                  <span
                    id={anchorId}
                    className={`yt-watch-line-text${
                      bridgeMark || bridgePending
                        ? " yt-watch-line-text-bridged"
                        : ""
                    }`}
                    data-line-offset={block.quoteTimeOffset}
                    onClick={(event) => {
                      const target = event.target as
                        | (EventTarget & {
                            closest?: (s: string) => Element | null;
                          })
                        | null;
                      // Highlights / comments own their clicks.
                      if (
                        target?.closest?.(
                          ".yt-watch-mark, .yt-watch-line-comment, .yt-watch-line-frame, a",
                        )
                      ) {
                        return;
                      }
                      const win =
                        (event.currentTarget as HTMLElement).ownerDocument
                          ?.defaultView ?? null;
                      const sel = win?.getSelection();
                      // Drag-selected text should not seek.
                      if (sel && !sel.isCollapsed) return;
                      onSeek(block.quoteTimeOffset);
                    }}
                  >
                    {renderHighlightedText(
                      text,
                      lineMarks,
                      lineFindHits,
                      linePendingHits,
                      activeMatchIndex,
                      onMarkClick,
                      paragraphMode
                        ? { mark: bridgeMark, pending: bridgePending }
                        : undefined,
                    )}
                  </span>
                  <button
                    type="button"
                    className="yt-watch-line-time"
                    data-time={timeLabel}
                    aria-label={timeLabel}
                    title={timeLabel}
                    onClick={() => onSeek(block.quoteTimeOffset)}
                  />
                  {hasGutter ? (
                    <div className="yt-watch-line-comments">
                      {lineFrames.map((frame, frameIndex) => {
                        const frameComment = frame.comment?.trim() || "";
                        return (
                          <button
                            key={`frame-${frame.id}`}
                            type="button"
                            className={`yt-watch-line-frame${
                              frameComment ? " has-caption" : ""
                            }${
                              frameIndex > 0 || commentedMarks.length > 0
                                ? " yt-watch-line-frame-follow"
                                : ""
                            }`}
                            data-frame-id={frame.id}
                            title={
                              frameComment || getString("watch-frame")
                            }
                            aria-label={
                              frameComment || getString("watch-frame")
                            }
                            onMouseDown={(event) => {
                              event.stopPropagation();
                            }}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              const el = event.currentTarget as HTMLElement;
                              const rect = el.getBoundingClientRect();
                              onFrameClick?.(frame, {
                                clientX: rect.left,
                                clientY: rect.top + rect.height / 2,
                              });
                            }}
                          >
                            <span
                              className="yt-watch-line-frame-thumb"
                              style={
                                frame.color
                                  ? {
                                      boxShadow: `inset 0 0 0 2px ${frame.color}`,
                                    }
                                  : undefined
                              }
                            >
                              <img
                                src={frame.dataUrl}
                                alt=""
                                draggable={false}
                              />
                            </span>
                            {frameComment ? (
                              <span className="yt-watch-line-frame-caption">
                                {frameComment}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                      {commentedMarks.map((mark, commentIndex) => {
                        const commentHtml = formatAnnotationCommentHtml(
                          mark.comment,
                        );
                        if (!commentHtml) return null;
                        return (
                          <div
                            key={`comment-${mark.id}`}
                            className={`yt-watch-line-comment${
                              commentIndex > 0 || lineFrames.length > 0
                                ? " yt-watch-line-comment-follow"
                                : ""
                            }`}
                            data-annotation-id={String(mark.id)}
                            role="button"
                            tabIndex={0}
                            // Sanitized in formatAnnotationCommentHtml.
                            dangerouslySetInnerHTML={{ __html: commentHtml }}
                            onMouseDown={(event) => {
                              event.stopPropagation();
                            }}
                            onClick={(event) => {
                              const target = event.target as
                                | (EventTarget & {
                                    closest?: (s: string) => Element | null;
                                  })
                                | null;
                              // Let in-comment links navigate without opening the editor.
                              if (target?.closest?.("a")) return;
                              event.preventDefault();
                              event.stopPropagation();
                              const el = event.currentTarget as HTMLElement;
                              const rect = el.getBoundingClientRect();
                              onMarkClick(mark, {
                                clientX: rect.left,
                                clientY: rect.top + rect.height / 2,
                              });
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter" && event.key !== " ") {
                                return;
                              }
                              event.preventDefault();
                              const el = event.currentTarget as HTMLElement;
                              const rect = el.getBoundingClientRect();
                              onMarkClick(mark, {
                                clientX: rect.left,
                                clientY: rect.top + rect.height / 2,
                              });
                            }}
                          />
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
