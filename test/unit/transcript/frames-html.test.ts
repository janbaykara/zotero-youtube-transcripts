import { expect } from "chai";

import {
  parseEmbeddedTranscriptData,
} from "../../../src/transcript/embedded-data";
import { formatTranscriptHtml } from "../../../src/transcript/format-html";
import {
  extractFramesFromHtml,
  insertTranscriptFrameInHtml,
  removeTranscriptFrameFromHtml,
  snapOffsetToCaptionLine,
  stripAllTranscriptFramesFromHtml,
  stripTranscriptFrameAnnotationChrome,
} from "../../../src/transcript/frames-html";
import {
  buildSnapshotHighlightPosition,
  flattenHtmlTextNodes,
} from "../../../src/transcript/snapshot-position";
import type { TranscriptResponse } from "../../../src/transcript/types";

const transcript: TranscriptResponse = {
  title: "Test",
  lines: [
    { text: "Hello world", offset: 0, duration: 2000 },
    { text: "Second line", offset: 2000, duration: 2000 },
    { text: "Third line", offset: 4000, duration: 2000 },
  ],
};

const url = "https://youtu.be/dQw4w9WgXcQ";
const tinyDataUrl =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGfAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Bf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Bf//Z";

function baseHtml(): string {
  return formatTranscriptHtml(transcript, url, { timestampMod: 1 });
}

describe("transcript frame HTML helpers", function () {
  it("inserts a legacy frame row after the matching caption anchor without JSON frames", function () {
    const html = insertTranscriptFrameInHtml(baseHtml(), {
      id: "ABCD1234",
      offsetMs: 2000,
      dataUrl: tinyDataUrl,
    });
    expect(html).to.include('data-frame-id="ABCD1234"');
    expect(html).to.include('data-offset-ms="2000"');
    expect(html).to.include('id="yt-l-2000"');
    const afterAnchor = html.indexOf('id="yt-l-2000"');
    const frameAt = html.indexOf('data-frame-id="ABCD1234"');
    expect(frameAt).to.be.greaterThan(afterAnchor);
    expect(html).to.not.include("<figcaption>");
    expect(html).to.not.include("data-color=");
    expect(html).to.not.match(/"frames"\s*:/);
    expect(parseEmbeddedTranscriptData(html)?.frames).to.equal(undefined);
  });

  it("removes frames from HTML", function () {
    let html = insertTranscriptFrameInHtml(baseHtml(), {
      id: "FRAME001",
      offsetMs: 0,
      dataUrl: tinyDataUrl,
    });
    html = removeTranscriptFrameFromHtml(html, "FRAME001");
    expect(html).to.not.include('data-frame-id="FRAME001"');
    expect(html).to.not.include('class="yt-transcript-frame"');
    expect(parseEmbeddedTranscriptData(html)?.frames).to.equal(undefined);
  });

  it("removes frames case-insensitively from HTML", function () {
    let html = insertTranscriptFrameInHtml(baseHtml(), {
      id: "AbCd1234",
      offsetMs: 0,
      dataUrl: tinyDataUrl,
    });
    html = removeTranscriptFrameFromHtml(html, "abcd1234");
    expect(html).to.not.match(/data-frame-id=/i);
    expect(parseEmbeddedTranscriptData(html)?.frames).to.equal(undefined);
  });

  it("stripTranscriptFrameAnnotationChrome drops figcaptions and color attrs", function () {
    const dirty = `    <tr class="yt-transcript-frame" data-frame-id="X" data-offset-ms="0" data-color="#ffd400" style="--yt-frame-accent:#ffd400">
      <td class="ts"></td>
      <td class="frame"><figure><img src="${tinyDataUrl}" alt="" /><figcaption>Note</figcaption></figure></td>
    </tr>`;
    const cleaned = stripTranscriptFrameAnnotationChrome(dirty);
    expect(cleaned).to.not.include("<figcaption>");
    expect(cleaned).to.not.include("data-color=");
    expect(cleaned).to.not.include("--yt-frame-accent:");
    expect(cleaned).to.include(tinyDataUrl);
  });

  it("extractFramesFromHtml reads legacy HTML rows", function () {
    const html = insertTranscriptFrameInHtml(baseHtml(), {
      id: "X1",
      offsetMs: 4000,
      dataUrl: tinyDataUrl,
    });
    const frames = extractFramesFromHtml(html);
    expect(frames).to.have.length(1);
    expect(frames[0].offsetMs).to.equal(4000);
  });

  it("stripAllTranscriptFramesFromHtml clears rows and JSON frames", function () {
    let html = insertTranscriptFrameInHtml(baseHtml(), {
      id: "F1",
      offsetMs: 0,
      dataUrl: tinyDataUrl,
    });
    html = stripAllTranscriptFramesFromHtml(html);
    expect(html).to.not.include("yt-transcript-frame");
    expect(html).to.not.match(/"frames"\s*:/);
  });

  it("formatTranscriptHtml is captions-only (no frame rows)", function () {
    const html = formatTranscriptHtml(transcript, url, {
      timestampMod: 1,
    });
    expect(html).to.not.include("yt-transcript-frame");
    expect(html).to.not.match(/"frames"\s*:/);
    expect(parseEmbeddedTranscriptData(html)?.frames).to.equal(undefined);
  });

  it("snapOffsetToCaptionLine picks the last line at or before time", function () {
    const lines = [{ offset: 0 }, { offset: 2000 }, { offset: 4000 }];
    expect(snapOffsetToCaptionLine(lines, 0)).to.equal(0);
    expect(snapOffsetToCaptionLine(lines, 1500)).to.equal(0);
    expect(snapOffsetToCaptionLine(lines, 2000)).to.equal(2000);
    expect(snapOffsetToCaptionLine(lines, 99999)).to.equal(4000);
  });

  it("flattenHtmlTextNodes ignores frame rows for multi-line positions", function () {
    const plain = baseHtml();
    const withFrame = insertTranscriptFrameInHtml(plain, {
      id: "F2",
      offsetMs: 0,
      dataUrl: tinyDataUrl,
    });
    const tbodyPlain = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(plain)![1];
    const tbodyFrame = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i.exec(withFrame)![1];
    expect(flattenHtmlTextNodes(tbodyFrame)).to.equal(
      flattenHtmlTextNodes(tbodyPlain),
    );

    const built = buildSnapshotHighlightPosition(withFrame, [
      { lineOffsetMs: 0, start: 0, end: 11, text: "Hello world" },
      { lineOffsetMs: 2000, start: 0, end: 11, text: "Second line" },
    ]);
    expect(built).to.not.equal(null);
    expect(built!.position.value).to.equal("tbody");
  });
});
