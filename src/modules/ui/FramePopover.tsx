import { useEffect, useRef, useState } from "preact/hooks";

import type { TranscriptFrameView } from "../../transcript/embedded-data";
import { getString } from "../../utils/locale";
import {
  getHighlightColorChoices,
  type HighlightColorChoice,
} from "../transcript-annotations";

interface CreateProps {
  mode: "create";
  left: number;
  top: number;
  busy?: boolean;
  previewUrl: string;
  onCreate: (color: string, comment: string) => void;
  onCancel: () => void;
}

interface EditProps {
  mode: "edit";
  left: number;
  top: number;
  busy?: boolean;
  frame: TranscriptFrameView;
  onColor: (color: string) => void;
  onComment: (comment: string) => void;
  onRemove: () => void;
  onClose: () => void;
}

type FramePopoverProps = CreateProps | EditProps;

function colorLabel(choice: HighlightColorChoice): string {
  if (choice.label) return choice.label;
  return choice.id.replace(/^general-/, "");
}

function ColorPicker({
  colors,
  listed,
  busy,
  selected,
  onPick,
}: {
  colors: HighlightColorChoice[];
  listed: boolean;
  busy?: boolean;
  selected: string | null;
  onPick: (color: string) => void;
}) {
  if (listed) {
    return (
      <div className="yt-watch-color-list" role="listbox">
        {colors.map((choice) => {
          const label = colorLabel(choice);
          const isSelected =
            !!selected && selected.toLowerCase() === choice.color.toLowerCase();
          return (
            <button
              key={choice.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`yt-watch-color-row-btn${
                isSelected ? " selected" : ""
              }`}
              disabled={busy}
              onMouseDown={(event) => {
                event.preventDefault();
                if (!busy) onPick(choice.color);
              }}
            >
              <span
                className="yt-watch-color-swatch"
                style={{ backgroundColor: choice.color }}
                aria-hidden="true"
              />
              <span className="yt-watch-color-label">{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="yt-watch-color-row">
      {colors.map((choice) => {
        const label = colorLabel(choice);
        return (
          <button
            key={choice.id}
            type="button"
            className={`yt-watch-color-swatch${
              selected && selected.toLowerCase() === choice.color.toLowerCase()
                ? " selected"
                : ""
            }`}
            style={{ backgroundColor: choice.color }}
            title={label}
            aria-label={`${getString("watch-frame")} ${label}`}
            disabled={busy}
            onMouseDown={(event) => {
              event.preventDefault();
              if (!busy) onPick(choice.color);
            }}
          />
        );
      })}
    </div>
  );
}

export function FramePopover(props: FramePopoverProps) {
  const { listed, colors } = getHighlightColorChoices();

  if (props.mode === "create") {
    return (
      <CreateFramePopover
        left={props.left}
        top={props.top}
        busy={props.busy}
        previewUrl={props.previewUrl}
        colors={colors}
        listed={listed}
        onCreate={props.onCreate}
        onCancel={props.onCancel}
      />
    );
  }

  return (
    <EditFramePopover
      left={props.left}
      top={props.top}
      busy={props.busy}
      frame={props.frame}
      colors={colors}
      listed={listed}
      onColor={props.onColor}
      onComment={props.onComment}
      onRemove={props.onRemove}
      onClose={props.onClose}
    />
  );
}

function CreateFramePopover({
  left,
  top,
  busy,
  previewUrl,
  colors,
  listed,
  onCreate,
  onCancel,
}: {
  left: number;
  top: number;
  busy?: boolean;
  previewUrl: string;
  colors: HighlightColorChoice[];
  listed: boolean;
  onCreate: (color: string, comment: string) => void;
  onCancel: () => void;
}) {
  const [comment, setComment] = useState("");
  const commentRef = useRef(comment);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    const doc = rootRef.current?.ownerDocument ?? document;
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div
      ref={rootRef}
      className={`yt-watch-highlight-popover yt-watch-highlight-popover-edit yt-watch-frame-popover${
        listed ? " yt-watch-highlight-popover-listed" : ""
      }`}
      style={{ left: `${left}px`, top: `${top}px` }}
      role="dialog"
      aria-label={getString("watch-frame")}
    >
      <img
        className="yt-watch-frame-popover-preview"
        src={previewUrl}
        alt=""
      />
      <ColorPicker
        colors={colors}
        listed={listed}
        busy={busy}
        selected={null}
        onPick={(color) => onCreate(color, commentRef.current)}
      />
      <div className="yt-watch-highlight-meta">
        <textarea
          className="yt-watch-highlight-comment"
          value={comment}
          placeholder={getString("watch-highlight-comment-placeholder")}
          rows={3}
          disabled={busy}
          onMouseDown={(event) => event.stopPropagation()}
          onInput={(event) => {
            const next = (event.currentTarget as HTMLTextAreaElement).value;
            commentRef.current = next;
            setComment(next);
          }}
        />
      </div>
    </div>
  );
}

function EditFramePopover({
  left,
  top,
  busy,
  frame,
  colors,
  listed,
  onColor,
  onComment,
  onRemove,
  onClose,
}: {
  left: number;
  top: number;
  busy?: boolean;
  frame: TranscriptFrameView;
  colors: HighlightColorChoice[];
  listed: boolean;
  onColor: (color: string) => void;
  onComment: (comment: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [comment, setComment] = useState(frame.comment || "");
  const commentRef = useRef(comment);
  const savedCommentRef = useRef(frame.comment || "");
  const onCommentRef = useRef(onComment);
  onCommentRef.current = onComment;
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setComment(frame.comment || "");
    commentRef.current = frame.comment || "";
    savedCommentRef.current = frame.comment || "";
  }, [frame.id, frame.comment]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (!root) return;
      const target = event.target as Node | null;
      if (target && root.contains(target)) return;
      const next = commentRef.current;
      if (next !== savedCommentRef.current) {
        savedCommentRef.current = next;
        onCommentRef.current(next);
      }
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const doc = rootRef.current?.ownerDocument ?? document;
    doc.addEventListener("mousedown", onPointerDown, true);
    doc.addEventListener("keydown", onKey, true);
    return () => {
      doc.removeEventListener("mousedown", onPointerDown, true);
      doc.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return (
    <div
      ref={rootRef}
      className={`yt-watch-highlight-popover yt-watch-highlight-popover-edit yt-watch-frame-popover${
        listed ? " yt-watch-highlight-popover-listed" : ""
      }`}
      style={{ left: `${left}px`, top: `${top}px` }}
      role="dialog"
      aria-label={getString("watch-frame")}
    >
      <img
        className="yt-watch-frame-popover-preview"
        src={frame.dataUrl}
        alt=""
      />
      <ColorPicker
        colors={colors}
        listed={listed}
        busy={busy}
        selected={frame.color || null}
        onPick={onColor}
      />
      <div className="yt-watch-highlight-meta">
        <textarea
          className="yt-watch-highlight-comment"
          value={comment}
          placeholder={getString("watch-highlight-comment-placeholder")}
          rows={3}
          disabled={busy}
          onMouseDown={(event) => event.stopPropagation()}
          onInput={(event) => {
            const next = (event.currentTarget as HTMLTextAreaElement).value;
            commentRef.current = next;
            setComment(next);
          }}
          onBlur={() => {
            const next = commentRef.current;
            if (next === savedCommentRef.current) return;
            savedCommentRef.current = next;
            onComment(next);
          }}
        />
        <button
          type="button"
          className="yt-watch-highlight-remove"
          disabled={busy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onRemove()}
        >
          {getString("watch-highlight-remove")}
        </button>
      </div>
    </div>
  );
}
