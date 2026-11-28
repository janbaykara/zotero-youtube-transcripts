import { expect } from "chai";

import {
  isTimestampPageLabel,
} from "../../../src/modules/transcript-annotations";
import { formatTimestamp } from "../../../src/transcript/timestamp";

describe("highlight page labels", function () {
  it("recognizes MM:SS and HH:MM:SS timestamps", function () {
    expect(isTimestampPageLabel("03:03")).to.equal(true);
    expect(isTimestampPageLabel("1:03:03")).to.equal(true);
    expect(isTimestampPageLabel("00:00")).to.equal(true);
    expect(isTimestampPageLabel("1")).to.equal(false);
    expect(isTimestampPageLabel("Page 03:03")).to.equal(false);
    expect(isTimestampPageLabel("")).to.equal(false);
  });

  it("formatTimestamp matches sidebar pageLabel form", function () {
    expect(formatTimestamp(183_000)).to.equal("03:03");
    expect(formatTimestamp(0)).to.equal("00:00");
  });
});
