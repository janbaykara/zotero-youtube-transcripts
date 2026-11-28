import { expect } from "chai";

import { findLetterboxCropBounds } from "../../../src/transcript/frame-crop";

function makeRgba(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return data;
}

describe("findLetterboxCropBounds", function () {
  it("crops black pillarbox gutters around centered content", function () {
    const width = 200;
    const height = 100;
    const contentLeft = 60;
    const contentRight = 140;
    const data = makeRgba(width, height, (x, _y) => {
      if (x >= contentLeft && x < contentRight) return [180, 90, 40, 255];
      return [0, 0, 0, 255];
    });
    const crop = findLetterboxCropBounds(data, width, height);
    expect(crop.x).to.be.closeTo(contentLeft, 2);
    expect(crop.x + crop.width).to.be.closeTo(contentRight, 2);
    expect(crop.y).to.equal(0);
    expect(crop.height).to.equal(height);
  });

  it("crops black letterbox bars above and below content", function () {
    const width = 100;
    const height = 200;
    const contentTop = 50;
    const contentBottom = 150;
    const data = makeRgba(width, height, (_x, y) => {
      if (y >= contentTop && y < contentBottom) return [40, 160, 200, 255];
      return [0, 0, 0, 255];
    });
    const crop = findLetterboxCropBounds(data, width, height);
    expect(crop.y).to.be.closeTo(contentTop, 2);
    expect(crop.y + crop.height).to.be.closeTo(contentBottom, 2);
    expect(crop.x).to.equal(0);
    expect(crop.width).to.equal(width);
  });

  it("ignores sparse bright chrome in otherwise dark gutters", function () {
    const width = 240;
    const height = 90;
    const contentLeft = 70;
    const contentRight = 170;
    const data = makeRgba(width, height, (x, y) => {
      if (x >= contentLeft && x < contentRight) return [120, 140, 80, 255];
      // Occasional bright UI pixels in the gutter (title / icons).
      if (y === 5 && x % 17 === 0) return [255, 255, 255, 255];
      return [0, 0, 0, 255];
    });
    const crop = findLetterboxCropBounds(data, width, height);
    expect(crop.x).to.be.closeTo(contentLeft, 3);
    expect(crop.x + crop.width).to.be.closeTo(contentRight, 3);
  });

  it("returns the full frame when there are no gutters", function () {
    const width = 80;
    const height = 60;
    const data = makeRgba(width, height, (x, y) => [
      (x * 3) % 255,
      (y * 5) % 255,
      90,
      255,
    ]);
    const crop = findLetterboxCropBounds(data, width, height);
    expect(crop).to.deep.equal({ x: 0, y: 0, width, height });
  });
});
