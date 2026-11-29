import { expect } from "chai";

import {
  renderTimestampGlyphPng,
  timestampGlyphDrawSize,
} from "../../../src/transcript/timestamp-glyph";

describe("timestamp-glyph", function () {
  it("renders a valid PNG for MM:SS and HH:MM:SS", function () {
    for (const stamp of ["00:00", "01:01", "1:02:03", "12:34:56"]) {
      const glyph = renderTimestampGlyphPng(stamp);
      expect(glyph.width).to.be.greaterThan(10);
      expect(glyph.height).to.be.greaterThan(10);
      expect(glyph.bytes[0]).to.equal(0x89);
      expect(glyph.bytes[1]).to.equal(0x50); // P
      expect(glyph.bytes[2]).to.equal(0x4e); // N
      expect(glyph.bytes[3]).to.equal(0x47); // G
    }
  });

  it("scales draw size to a target height", function () {
    const glyph = renderTimestampGlyphPng("00:42");
    const size = timestampGlyphDrawSize(glyph, 9);
    expect(size.height).to.equal(9);
    expect(size.width).to.be.closeTo(
      (glyph.width / glyph.height) * 9,
      0.01,
    );
  });
});
