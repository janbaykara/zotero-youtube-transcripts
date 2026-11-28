import { expect } from "chai";
import {
  extractLegacyFrameAnnotationFields,
  parseEmbeddedTranscriptData,
  serializeEmbeddedTranscriptData,
} from "../../../src/transcript/embedded-data";

describe("embedded transcript data", function () {
  it("round-trips through serialize + parse", function () {
    const payload = {
      videoId: "dQw4w9WgXcQ",
      title: "Hello",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      lines: [{ text: "Hi", offset: 0, duration: 1000 }],
    };
    const html = `<html><body><script type="application/json" id="yt-transcript-data">
${serializeEmbeddedTranscriptData(payload)}
</script></body></html>`;
    expect(parseEmbeddedTranscriptData(html)).to.deep.equal(payload);
  });

  it("escapes script-breaking sequences in JSON", function () {
    const serialized = serializeEmbeddedTranscriptData({
      videoId: "abcdefghijk",
      title: "x",
      url: "https://youtu.be/abcdefghijk",
      lines: [{ text: "</script><b>hi</b>", offset: 0, duration: 1 }],
    });
    expect(serialized).to.include("\\u003c/script>");
    expect(serialized).to.not.include("</script>");
  });

  it("returns null for invalid payloads", function () {
    expect(parseEmbeddedTranscriptData("")).to.equal(null);
    expect(
      parseEmbeddedTranscriptData(
        `<script type="application/json" id="yt-transcript-data">{"videoId":1}</script>`,
      ),
    ).to.equal(null);
  });

  it("parses legacy frames from on-disk JSON but serialize never emits them", function () {
    const html = `<html><body><script type="application/json" id="yt-transcript-data">
{"videoId":"dQw4w9WgXcQ","title":"Hello","url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","lines":[{"text":"Hi","offset":0,"duration":1000}],"frames":[{"id":"ok1","offsetMs":0,"dataUrl":"data:image/jpeg;base64,abc"},{"id":"bad","offsetMs":1}]}
</script></body></html>`;
    const parsed = parseEmbeddedTranscriptData(html);
    expect(parsed?.frames).to.have.length(1);
    expect(parsed!.frames![0]).to.deep.equal({
      id: "ok1",
      offsetMs: 0,
      dataUrl: "data:image/jpeg;base64,abc",
    });
    const reserialized = serializeEmbeddedTranscriptData(parsed!);
    expect(reserialized).to.not.match(/"frames"\s*:/);
  });

  it("drops legacy annotation fields from parse and can extract them for migration", function () {
    const html = `<html><body><script type="application/json" id="yt-transcript-data">
{"videoId":"dQw4w9WgXcQ","title":"Hello","url":"https://youtu.be/dQw4w9WgXcQ","lines":[{"text":"Hi","offset":0,"duration":1000}],"frames":[{"id":"ok1","offsetMs":0,"dataUrl":"data:image/jpeg;base64,abc","comment":"legacy note","color":"#ffd400"}]}
</script></body></html>`;
    const parsed = parseEmbeddedTranscriptData(html);
    expect(parsed?.frames?.[0]).to.deep.equal({
      id: "ok1",
      offsetMs: 0,
      dataUrl: "data:image/jpeg;base64,abc",
    });
    expect(extractLegacyFrameAnnotationFields(html).get("ok1")).to.deep.equal({
      comment: "legacy note",
      color: "#ffd400",
    });
    const reserialized = serializeEmbeddedTranscriptData(parsed!);
    expect(reserialized).to.not.match(/"comment"\s*:/);
    expect(reserialized).to.not.match(/"color"\s*:/);
    expect(reserialized).to.not.match(/"frames"\s*:/);
  });
});
