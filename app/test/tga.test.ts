import { describe, expect, it } from "vitest";
import { imageSize } from "../src/lib/core/png";
import { decodeTga, tgaSize } from "../src/lib/core/tga";

/** 2×2 TGA: type 2 (raw) or 10 (RLE), 24 bits, bottom-up unless topDown. Pixels given top row first, RGB. */
function tga(pixels: number[][], { rle = false, topDown = false } = {}): Uint8Array {
  const h = new Uint8Array(18);
  h[2] = rle ? 10 : 2;
  h[12] = 2; h[14] = 2; h[16] = 24; h[17] = topDown ? 0x20 : 0;
  const rows = topDown ? [pixels.slice(0, 2), pixels.slice(2)] : [pixels.slice(2), pixels.slice(0, 2)];
  const bgr = rows.flat().map(([r, g, b]) => [b, g, r]);
  let body: number[];
  if (!rle) body = bgr.flat();
  // RLE: first two pixels as one run of a repeated value when equal, else a raw packet.
  else body = [0x80 | 1, ...bgr[0], 0x01, ...bgr[2], ...bgr[3]];
  return new Uint8Array([...h, ...body]);
}

describe("Camera Tool TGA frames", () => {
  const px = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [9, 8, 7]];

  it("reads the size from the header, like a PNG", () => {
    expect(tgaSize(tga(px))).toEqual({ width: 2, height: 2 });
    expect(imageSize(tga(px))).toEqual({ width: 2, height: 2 });
    expect(tgaSize(new Uint8Array(10))).toBeNull();
  });

  it("decodes raw 24-bit bottom-up and top-down rows into RGBA, top row first", () => {
    for (const topDown of [false, true]) {
      const img = decodeTga(tga(px, { topDown }));
      expect([...img.data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 8, 7, 255]);
    }
  });

  it("decodes RLE packets", () => {
    const same = [[1, 2, 3], [1, 2, 3], [4, 5, 6], [7, 8, 9]];
    // Bottom-up file: first row in the file is the bottom one ([4,5,6],[7,8,9]) — use a top-down file.
    const img = decodeTga(tga(same, { rle: true, topDown: true }));
    expect([...img.data]).toEqual([1, 2, 3, 255, 1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255]);
  });
});
