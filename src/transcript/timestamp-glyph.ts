/**
 * Render timestamp labels as PNG bitmaps (not PDF text operators).
 *
 * Mirrors the HTML transcript approach: stamps are visual-only
 * (`::before { content: attr(data-time) }` + user-select:none), so reader
 * selections never ingest "00:42" into highlight quotes.
 */

/** 5×7 bitmap glyphs for tabular timestamp characters. */
const GLYPHS: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["01110", "10001", "00001", "00110", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
};

const GLYPH_W = 5;
const GLYPH_H = 7;
const GAP = 1;
const PAD_X = 1;
const PAD_Y = 1;
/** Scale up so stamps stay crisp when drawn ~10pt tall. */
const SCALE = 2;

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const len = data.length;
  const out = new Uint8Array(4 + 4 + len + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, len);
  out.set(typeBytes, 4);
  out.set(data, 8);
  const crcBuf = new Uint8Array(4 + len);
  crcBuf.set(typeBytes, 0);
  crcBuf.set(data, 4);
  view.setUint32(8 + len, crc32(crcBuf));
  return out;
}

/** Minimal uncompressed (filter-None) grayscale PNG. */
function encodeGrayPng(
  width: number,
  height: number,
  pixels: Uint8Array,
): Uint8Array {
  // Each row: filter byte 0 + width samples
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }

  // zlib store block (no compression) — fine for tiny glyphs
  const maxBlock = 65535;
  const zblocks: Uint8Array[] = [];
  // zlib header
  zblocks.push(new Uint8Array([0x78, 0x01]));
  let adler = 1;
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < raw.length; i++) {
    s1 = (s1 + raw[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  adler = ((s2 << 16) | s1) >>> 0;

  for (let offset = 0; offset < raw.length; offset += maxBlock) {
    const slice = raw.subarray(offset, offset + maxBlock);
    const last = offset + maxBlock >= raw.length;
    const block = new Uint8Array(5 + slice.length);
    block[0] = last ? 0x01 : 0x00;
    block[1] = slice.length & 0xff;
    block[2] = (slice.length >> 8) & 0xff;
    block[3] = ~slice.length & 0xff;
    block[4] = (~slice.length >> 8) & 0xff;
    block.set(slice, 5);
    zblocks.push(block);
  }
  const adlerBytes = new Uint8Array(4);
  new DataView(adlerBytes.buffer).setUint32(0, adler);
  zblocks.push(adlerBytes);

  let zlen = 0;
  for (const b of zblocks) zlen += b.length;
  const idat = new Uint8Array(zlen);
  let zoff = 0;
  for (const b of zblocks) {
    idat.set(b, zoff);
    zoff += b.length;
  }

  const signature = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const parts = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export type TimestampGlyphPng = {
  bytes: Uint8Array;
  width: number;
  height: number;
};

/**
 * Build a dark-gray-on-transparent-ish (white) PNG of a timestamp like "00:42".
 * Unknown characters are skipped.
 */
export function renderTimestampGlyphPng(stamp: string): TimestampGlyphPng {
  const chars = [...stamp].filter((ch) => GLYPHS[ch]);
  if (chars.length === 0) {
    const blank = encodeGrayPng(1, 1, new Uint8Array([255]));
    return { bytes: blank, width: 1, height: 1 };
  }

  const logicalW =
    PAD_X * 2 + chars.length * GLYPH_W + (chars.length - 1) * GAP;
  const logicalH = PAD_Y * 2 + GLYPH_H;
  const width = logicalW * SCALE;
  const height = logicalH * SCALE;
  const pixels = new Uint8Array(width * height);
  pixels.fill(255); // white background (drawn small; blends on page)

  const ink = 70; // dark gray ~rgb(0.27)

  let cx = PAD_X;
  for (const ch of chars) {
    const rows = GLYPHS[ch];
    for (let gy = 0; gy < GLYPH_H; gy++) {
      const row = rows[gy];
      for (let gx = 0; gx < GLYPH_W; gx++) {
        if (row[gx] !== "1") continue;
        const lx = cx + gx;
        const ly = PAD_Y + gy;
        for (let sy = 0; sy < SCALE; sy++) {
          for (let sx = 0; sx < SCALE; sx++) {
            const px = lx * SCALE + sx;
            const py = ly * SCALE + sy;
            pixels[py * width + px] = ink;
          }
        }
      }
    }
    cx += GLYPH_W + GAP;
  }

  return {
    bytes: encodeGrayPng(width, height, pixels),
    width,
    height,
  };
}

/** PDF point size to draw the glyph so it matches ~TS_SIZE body text. */
export function timestampGlyphDrawSize(
  glyph: TimestampGlyphPng,
  targetHeightPts = 9,
): { width: number; height: number } {
  const height = targetHeightPts;
  const width = (glyph.width / glyph.height) * height;
  return { width, height };
}
