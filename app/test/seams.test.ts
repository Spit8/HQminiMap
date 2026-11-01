import { describe, expect, it } from "vitest";
import { sameTerrain } from "../src/lib/core/lua";
import { matchBlock, type Gray } from "../src/lib/core/seams";

/** Textured synthetic image, content shifted by (sx, sy) px. */
function img(w: number, h: number, sx = 0, sy = 0): Gray {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = x - sx, Y = y - sy;
    g[y * w + x] = 128 + 60 * Math.sin(X * 0.21) * Math.cos(Y * 0.17) + 40 * Math.sin((X + 2 * Y) * 0.05);
  }
  return { w, h, g };
}

describe("seam check", () => {
  it("finds the residual shift of a point between two images", () => {
    const a = img(200, 120), b = img(200, 120, 3, -2);
    // Predicted at the same place: the content of b is 3 px right, 2 px up.
    const m = matchBlock(a, 100, 60, b, 100, 60, 64, 16, 6)!;
    expect([m.du, m.dv]).toEqual([3, -2]);
    // A block half outside one image (narrow seam overlap) still matches on the shared pixels.
    const edge = matchBlock(a, 190, 60, b, 190, 60, 24, 24, 6)!;
    expect([edge.du, edge.dv]).toEqual([3, -2]);
  });

  it("skips flat blocks (sea)", () => {
    const flat: Gray = { w: 100, h: 100, g: new Float32Array(100 * 100).fill(90) };
    expect(matchBlock(flat, 50, 50, flat, 50, 50, 32, 32, 4)).toBeNull();
  });
});

describe("map export vs game terrain", () => {
  it("tells an export of another map (or terrain changed since) from the game being played", () => {
    const fp = [12.3, 40, 7.5, 0, 0, 3, 100.2, 55, 20];
    expect(sameTerrain(fp, fp.map((h) => h + 0.4))).toBe(true);
    expect(sameTerrain(fp, fp.map((h, i) => (i === 4 ? h + 30 : h)))).toBe(false);
    // Unknown (older mod, game not running): no verdict.
    expect(sameTerrain(null, fp)).toBeNull();
    expect(sameTerrain(fp, null)).toBeNull();
  });
});
