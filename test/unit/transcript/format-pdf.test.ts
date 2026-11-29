import { expect } from "chai";
import { createRequire } from "module";
import { PDFDocument, PDFName } from "pdf-lib";

import { buildPdfHighlightPosition } from "../../../src/modules/transcript-annotations";
import {
  fitFramePageSize,
  formatTranscriptPdf,
  MAX_FRAME_PAGE_WIDTH,
  parseTranscriptPdfEmbed,
  serializeTranscriptPdfEmbed,
  TRANSCRIPT_PDF_SUBJECT_PREFIX,
} from "../../../src/transcript/format-pdf";

const require = createRequire(import.meta.url);
const decodePDFRawStream =
  require("pdf-lib/cjs/core/streams/decode.js").decodePDFRawStream;
const PDFRawStream =
  require("pdf-lib/cjs/core/objects/PDFRawStream.js").default;

const tinyJpeg =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGfAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Bf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Bf//Z";

describe("format-pdf", function () {
  it("builds a PDF with caption pages and layout embed", async function () {
    const result = await formatTranscriptPdf(
      {
        title: "Demo Video",
        lines: [
          { text: "Hello world", offset: 0, duration: 1000 },
          { text: "Second line of captions", offset: 1500, duration: 1000 },
        ],
      },
      {
        videoId: "abc123",
        url: "https://www.youtube.com/watch?v=abc123",
        watchUrl: "zotero://youtubetranscripts/watch/library/items/ABCDEFGH",
      },
    );
    expect(result).to.not.equal(null);
    expect(result!.bytes.byteLength).to.be.greaterThan(100);
    expect(result!.layout.lines).to.have.length(2);
    expect(result!.layout.frames).to.have.length(0);
    expect(result!.embed.videoId).to.equal("abc123");
    expect(result!.embed.lines).to.have.length(2);

    const doc = await PDFDocument.load(result!.bytes);
    expect(doc.getPageCount()).to.be.at.least(1);
    const subject = doc.getSubject() || "";
    expect(subject.startsWith(TRANSCRIPT_PDF_SUBJECT_PREFIX)).to.equal(true);

    expect(subject).to.include("Hello world");
    expect(subject).to.not.include('"comment"');

    // Timestamps are bitmap images (HTML-style non-text column) — content
    // streams must not contain stamp glyphs like "00:" as Tj text.
    let content = "";
    let linkCount = 0;
    for (const page of doc.getPages()) {
      const annots = page.node.lookup(PDFName.of("Annots"));
      if (annots && typeof (annots as { size?: () => number }).size === "function") {
        linkCount += (annots as { size: () => number }).size();
      }
    }
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      try {
        content += new TextDecoder().decode(decodePDFRawStream(obj).decode());
      } catch {
        // ignore non-content streams
      }
    }
    expect(content).to.include("Hello world");
    // Hex for ASCII "00:" — must not appear as show-text operators.
    expect(content).to.not.match(/<30303a[0-9a-f]*>/i);
    expect(linkCount).to.be.greaterThan(0);
  });

  it("fitFramePageSize caps width at letter and preserves aspect ratio", function () {
    // Native 1280×720 → scale to max width.
    const fitted = fitFramePageSize(1280, 720);
    expect(fitted.width).to.equal(MAX_FRAME_PAGE_WIDTH);
    expect(fitted.height).to.be.closeTo(
      720 * (MAX_FRAME_PAGE_WIDTH / 1280),
      0.01,
    );
    // Already under the cap — unchanged.
    expect(fitFramePageSize(400, 300)).to.deep.equal({
      width: 400,
      height: 300,
    });
  });

  it("puts each frame on its own full-bleed page (width ≤ letter)", async function () {
    const result = await formatTranscriptPdf(
      {
        title: "With frames",
        lines: [
          { text: "Before", offset: 0, duration: 1000 },
          { text: "At snapshot", offset: 5000, duration: 1000 },
          { text: "After", offset: 6000, duration: 1000 },
        ],
      },
      {
        videoId: "vid",
        url: "https://www.youtube.com/watch?v=vid",
        frames: [
          { id: "FRAME001", offsetMs: 5000, dataUrl: tinyJpeg },
        ],
      },
    );
    expect(result).to.not.equal(null);
    expect(result!.layout.frames).to.have.length(1);
    const frame = result!.layout.frames[0];
    expect(frame.id).to.equal("FRAME001");
    // Full-bleed: annotation covers the entire page.
    expect(frame.imageRect[0]).to.equal(0);
    expect(frame.imageRect[1]).to.equal(0);

    const doc = await PDFDocument.load(result!.bytes);
    expect(doc.getPageCount()).to.be.at.least(2);
    const framePage = doc.getPage(frame.pageIndex);
    const { width, height } = framePage.getSize();
    expect(width).to.be.at.most(MAX_FRAME_PAGE_WIDTH + 0.01);
    expect(frame.imageRect[2]).to.equal(width);
    expect(frame.imageRect[3]).to.equal(height);
    const after = result!.layout.lines.find((l) => l.offsetMs === 6000);
    expect(after).to.not.equal(undefined);
    expect(after!.pageIndex).to.not.equal(frame.pageIndex);

    const json = serializeTranscriptPdfEmbed(result!.embed);
    expect(json).to.not.include('"comment"');
    expect(json).to.not.include('"color"');
    expect(json).to.not.include('"tags"');
    expect(json).to.not.include("data:image");

    const roundTrip = await parseTranscriptPdfEmbed(result!.bytes);
    expect(roundTrip?.layout.frames[0].imageRect).to.deep.equal([
      0,
      0,
      width,
      height,
    ]);
  });

  it("returns null for empty transcripts", async function () {
    expect(
      await formatTranscriptPdf(
        { title: "Empty", lines: [] },
        { videoId: "x", url: "https://example.com" },
      ),
    ).to.equal(null);
  });

  it("buildPdfHighlightPosition maps ranges onto layout text rects", async function () {
    const result = await formatTranscriptPdf(
      {
        title: "HL",
        lines: [
          { text: "Alpha", offset: 0, duration: 500 },
          { text: "Beta", offset: 1000, duration: 500 },
        ],
      },
      { videoId: "hl", url: "https://www.youtube.com/watch?v=hl" },
    );
    expect(result).to.not.equal(null);
    const pos = buildPdfHighlightPosition(result!.layout, [
      {
        lineOffsetMs: 1000,
        start: 0,
        end: 4,
        text: "Beta",
      },
    ]);
    expect(pos).to.not.equal(null);
    expect(pos!.pageIndex).to.equal(result!.layout.lines[1].pageIndex);
    expect(pos!.rects).to.have.length(1);
    expect(pos!.rects[0]).to.deep.equal(result!.layout.lines[1].runs[0].rect);
  });

  it("buildPdfHighlightPosition clips mid-line selections", async function () {
    const result = await formatTranscriptPdf(
      {
        title: "Partial",
        lines: [
          {
            text: "in our life happen to us not because of",
            offset: 120000,
            duration: 2000,
          },
        ],
      },
      { videoId: "p", url: "https://www.youtube.com/watch?v=p" },
    );
    expect(result).to.not.equal(null);
    const line = result!.layout.lines[0];
    const full = line.text;
    const start = full.indexOf("not because of");
    expect(start).to.be.greaterThan(0);
    const end = start + "not because of".length;

    const pos = buildPdfHighlightPosition(result!.layout, [
      { lineOffsetMs: 120000, start, end, text: "not because of" },
    ]);
    expect(pos).to.not.equal(null);
    expect(pos!.rects).to.have.length(1);
    const [x1, , x2] = pos!.rects[0];
    const [fx1, , fx2] = line.runs[0].rect;
    // Partial highlight must start after the line's left edge and end at/near end.
    expect(x1).to.be.greaterThan(fx1 + 5);
    expect(x2).to.be.closeTo(fx2, 2);
  });
});
