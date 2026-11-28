# Agent / contributor notes

## Uninstall-durability

Anything persisted for the user should remain useful in Zotero **without this plugin installed**, with different stores for captions vs frames:

- **HTML transcript** (`YouTube Transcript`): captions, timestamps, watch links, and highlight CssSelectors. Self-contained — opens correctly in Zotero’s snapshot reader after uninstall. Do **not** embed frame images or `frames[]` in the HTML/`yt-transcript-data` JSON.
- **Companion PDF** (`YouTube Frames` / tag `youtube-transcript-frames`): one page per snapshot. Standard Zotero `type: image` annotations (with cache PNGs, comments, colors) live on this PDF so the reader sidebar shows Area annotations. After uninstall, the PDF + its annotations remain in the library.
- Prefer these durable Zotero attachments over plugin-only stores or `chrome://` assets.
- Watch-tab UI may add convenience (gutter thumbnails, scrubbing) by reading PDF annotation caches, but the durable sources of truth are the HTML file (captions) and the frames PDF (snapshots).
- Replacing a transcript (`replaceExisting`) regenerates captions-only HTML and does not wipe the frames PDF.

## Local development

See the root README. Prefer the Zotero Dev MCP for live verification when available (reload, prefs, DOM, screenshots, logs).
