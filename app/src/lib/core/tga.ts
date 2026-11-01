/**
 * TGA images, as the game's Camera Tool records them by default (HQ-053): uncompressed (type 2) or
 * RLE (type 10) true-colour, 24 or 32 bits, BGR(A), rows bottom-up unless the descriptor's bit 5
 * says top-down. Header: 18 bytes, then the image ID (length at byte 0), no colour map.
 */
import type { RgbaImage } from "./ortho";

interface TgaHeader {
  width: number;
  height: number;
  type: number;
  bpp: number;
  topDown: boolean;
  offset: number;
}

function header(b: ArrayLike<number>): TgaHeader | null {
  if (b.length < 18) return null;
  const type = b[2]!, bpp = b[16]!;
  // True-colour only, no colour map.
  if ((type !== 2 && type !== 10) || b[1] !== 0 || (bpp !== 24 && bpp !== 32)) return null;
  const width = b[12]! | (b[13]! << 8), height = b[14]! | (b[15]! << 8);
  if (!width || !height) return null;
  return { width, height, type, bpp, topDown: (b[17]! & 0x20) !== 0, offset: 18 + b[0]! };
}

/** Width × height of a true-colour TGA from its header, or null if it is not one. */
export function tgaSize(bytes: ArrayLike<number>): { width: number; height: number } | null {
  const h = header(bytes);
  return h ? { width: h.width, height: h.height } : null;
}

/** Decodes a true-colour TGA into RGBA rows, top row first. Throws on a truncated or other file. */
export function decodeTga(bytes: Uint8Array): RgbaImage {
  const h = header(bytes);
  if (!h) throw new Error("not a true-colour TGA");
  const { width, height, bpp, topDown } = h;
  const px = bpp / 8, n = width * height;
  // Pixels in file order (BGR(A)), then flipped/reordered into RGBA.
  let src: Uint8Array;
  if (h.type === 2) {
    src = bytes.subarray(h.offset, h.offset + n * px);
  } else {
    src = new Uint8Array(n * px);
    let i = h.offset, o = 0;
    while (o < src.length) {
      if (i >= bytes.length) throw new Error("truncated TGA");
      const c = bytes[i++]!, count = (c & 0x7f) + 1;
      if (c & 0x80) {
        const v = bytes.subarray(i, i + px);
        i += px;
        for (let k = 0; k < count && o < src.length; k++, o += px) src.set(v, o);
      } else {
        const len = Math.min(count * px, src.length - o);
        src.set(bytes.subarray(i, i + len), o);
        i += count * px;
        o += len;
      }
    }
  }
  if (src.length < n * px) throw new Error("truncated TGA");
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < height; y++) {
    const sy = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const s = (sy * width + x) * px, d = (y * width + x) * 4;
      out[d] = src[s + 2]!;
      out[d + 1] = src[s + 1]!;
      out[d + 2] = src[s]!;
      out[d + 3] = px === 4 ? src[s + 3]! : 255;
    }
  }
  return { width, height, data: out };
}
