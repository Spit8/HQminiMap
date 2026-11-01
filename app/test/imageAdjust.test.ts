import { describe, expect, it } from "vitest";
import { autoAdjust, contrastFromSlider, NEUTRAL, RANGES, sameAdjust, sliderFromContrast } from "../src/lib/core/imageAdjust";

/** RGBA pixels with luminance spread over [lo, hi] and a given colourfulness. */
function image(lo: number, hi: number, chroma: number, n = 10_000): Uint8ClampedArray {
  const px = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = (lo + ((hi - lo) * i) / (n - 1)) * 255;
    px[i * 4] = v + chroma * 128;
    px[i * 4 + 1] = v;
    px[i * 4 + 2] = v - chroma * 128;
    px[i * 4 + 3] = 255;
  }
  return px;
}

describe("auto image adjustments", () => {
  it("a dull, low-contrast image gets more contrast and saturation", () => {
    const a = autoAdjust(image(0.35, 0.65, 0.02));
    expect(a.contrast).toBeGreaterThan(0.4);
    expect(a.saturation).toBeGreaterThan(0.2);
  });

  it("an image already spread and colourful stays close to neutral", () => {
    const a = autoAdjust(image(0.04, 0.96, 0.4));
    expect(Math.abs(a.contrast)).toBeLessThan(0.12); // clipped extremes narrow the 1–99 % range a little
    expect(a.saturation).toBe(0);
    expect(Math.abs(a.gamma - 1)).toBeLessThan(0.15);
    expect(Math.abs(a.brightness)).toBeLessThan(0.05);
  });

  it("stretches a very dull image beyond the old 0.8 cap, with headroom at both ends", () => {
    const a = autoAdjust(image(0.4, 0.6, 0.1));
    expect(a.contrast).toBeGreaterThan(0.8);
    const after = (x: number) => (a.contrast + 1) * x - a.contrast / 2;
    expect(a.contrast).toBeCloseTo(3, 2); // slope ×4 at most: 0.4–0.6 → 0.1–0.9
    expect(after(0.401)).toBeGreaterThanOrEqual(0.05);
    expect(after(0.599)).toBeLessThanOrEqual(0.93);
  });

  it("nothing burnt: the brightest pixels stay below white through the whole chain", () => {
    for (const [lo, hi] of [[0.02, 0.4], [0.3, 0.9], [0.4, 0.6], [0.1, 0.7], [0.5, 0.98]]) {
      const a = autoAdjust(image(lo!, hi!, 0.1));
      const out = (x: number) => Math.min(1, Math.max(0, (a.contrast + 1) * x - a.contrast / 2)) ** (1 / a.gamma) + a.brightness;
      expect(out(hi! - 0.005 * (hi! - lo!))).toBeLessThan(0.95);
      expect(out(lo! + 0.005 * (hi! - lo!))).toBeGreaterThan(0.03);
    }
  });

  it("contrast slider: grey at the left end, nearly black and white at the right end", () => {
    expect(contrastFromSlider(-1)).toBe(-1);
    expect(contrastFromSlider(0)).toBe(0);
    expect(contrastFromSlider(1)).toBe(RANGES.contrast.max);
    for (const c of [-0.5, 0, 0.3, 2, 9]) expect(contrastFromSlider(sliderFromContrast(c))).toBeCloseTo(c, 6);
  });

  it("a dark image is lifted (gamma > 1); holes (transparent) are ignored", () => {
    const dark = autoAdjust(image(0.02, 0.4, 0.2));
    expect(dark.gamma).toBeGreaterThan(1.1);
    const holes = new Uint8ClampedArray(400); // all transparent
    expect(sameAdjust(autoAdjust(holes), NEUTRAL)).toBe(true);
  });
});
