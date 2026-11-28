import { expect } from "chai";

import {
  offsetMsFromSortIndex,
  sortIndexForOffset,
} from "../../../src/modules/transcript-frame-annotations";

describe("PDF frame annotation sortIndex", function () {
  it("uses Zotero PDF PPPPP|OOOOOO|TTTTT form", function () {
    const index = sortIndexForOffset(61_500, 2);
    expect(index).to.match(/^\d{5}\|\d{6}\|\d{5}$/);
    expect(index).to.equal("00002|000061|00500");
  });

  it("round-trips offsetMs through sortIndex", function () {
    const samples = [0, 1, 999, 1000, 61_500, 3_600_000, 12_345_678];
    for (const ms of samples) {
      const encoded = sortIndexForOffset(ms, 0);
      expect(offsetMsFromSortIndex(encoded)).to.equal(ms);
    }
  });

  it("still reads legacy HTML numeric sortIndex", function () {
    expect(offsetMsFromSortIndex("00061500")).to.equal(61500);
  });
});
