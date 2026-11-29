# Agent / contributor notes

## Uninstall-durability

Anything persisted for the user should remain useful in Zotero **without this plugin installed**:

- **PDF transcript** (`YouTube Transcript`, tag `youtube-transcript`): raw caption text on letter pages; each frame on its **own full-bleed page** sized to the image. Embedded lines/layout JSON for the plugin. Self-contained — opens in Zotero’s PDF reader after uninstall.
- **Zotero annotation items** on that PDF hold **all** user markup: highlight/underline colors, comments, tags, positions; image (Area) annotations cover the whole frame page (`[0,0,w,h]`) with cache PNGs. Never encode colors/comments/tags into the PDF content stream or embedded JSON. Deleting a frame rebuilds the PDF without that page. When rewriting frames, briefly close any open PDF readers for that attachment so the reader cannot page-crop caption text into Area thumbnails.
- Prefer this durable Zotero attachment over plugin-only stores or `chrome://` assets.
- Watch-tab UI may add convenience (gutter thumbnails, scrubbing) by reading annotation caches and the embedded layout, but the durable sources of truth are the PDF file (raw transcript/imagery) and its Zotero annotation children.
- Replacing a transcript (`replaceExisting`) regenerates captions on the PDF; frame image annotations are preserved when the attachment id is kept (in-place byte replace).

## Local development

See the root README. Prefer the Zotero Dev MCP for live verification when available (reload, prefs, DOM, screenshots, logs).
