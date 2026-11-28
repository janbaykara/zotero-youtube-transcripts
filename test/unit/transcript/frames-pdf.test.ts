import { expect } from "chai";
import { PDFDocument } from "pdf-lib";

import {
  buildFramesPdfFromDataUrls,
  dataUrlDimensions,
  decodeFrameDataUrl,
} from "../../../src/transcript/frames-pdf";

/** 1×1 JPEG */
const tinyJpeg =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGfAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Bf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Bf//Z";

/** 1×1 PNG */
const tinyPng =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("frames-pdf", function () {
  it("decodes jpeg and png data URLs", function () {
    const jpeg = decodeFrameDataUrl(tinyJpeg);
    expect(jpeg?.mime).to.equal("image/jpeg");
    expect(jpeg?.bytes.length).to.be.greaterThan(10);
    const png = decodeFrameDataUrl(tinyPng);
    expect(png?.mime).to.equal("image/png");
    expect(png?.bytes.length).to.be.greaterThan(10);
    expect(decodeFrameDataUrl("not-a-data-url")).to.equal(null);
  });

  it("reads pixel dimensions from data URLs", function () {
    expect(dataUrlDimensions(tinyPng)).to.deep.equal({ width: 1, height: 1 });
    expect(dataUrlDimensions(tinyJpeg)).to.deep.equal({ width: 1, height: 1 });
  });

  it("returns null when given no images", async function () {
    expect(await buildFramesPdfFromDataUrls([])).to.equal(null);
  });

  it("builds one page per image", async function () {
    const bytes = await buildFramesPdfFromDataUrls([
      tinyJpeg,
      tinyPng,
      tinyJpeg,
    ]);
    expect(bytes).to.not.equal(null);
    expect(bytes!.byteLength).to.be.greaterThan(100);
    const doc = await PDFDocument.load(bytes!);
    expect(doc.getPageCount()).to.equal(3);
  });

  it("skips invalid data URLs", async function () {
    const bytes = await buildFramesPdfFromDataUrls([
      "data:image/gif;base64,AAAA",
      tinyJpeg,
    ]);
    expect(bytes).to.not.equal(null);
    const doc = await PDFDocument.load(bytes!);
    expect(doc.getPageCount()).to.equal(1);
  });
});
