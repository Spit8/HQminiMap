/**
 * Map image adjustments (Visualiser): brightness, contrast, saturation and gamma, applied by the
 * WebGL tile layer to the whole displayed ortho (never tile by tile). "Auto" derives them once from
 * the global overview (ortho.png): a levels stretch on the luminance percentiles, a gamma bringing
 * the median towards mid-grey, and a saturation boost for dull images, with headroom at both ends
 * of the whole chain (nothing burnt to white or crushed to black).
 *
 * OpenLayers' shader order and formulas (ol/layer/WebGLTile): contrast  y = (c + 1)·x − c/2,
 * saturation (luminance mix), gamma  y = x^(1/g), brightness  y = x + b — each clamped to [0, 1].
 */

export interface ImageAdjust {
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
}

export const NEUTRAL: ImageAdjust = { brightness: 0, contrast: 0, saturation: 0, gamma: 1 };

/** Slider ranges (UI) — auto values stay inside them. */
export const RANGES: Record<keyof ImageAdjust, { min: number; max: number; step: number }> = {
  brightness: { min: -0.5, max: 0.5, step: 0.01 },
  // −1: uniform grey … 9: slope ×10, nearly pure black and white (slider on a square scale above 0).
  contrast: { min: -1, max: 9, step: 0.01 },
  saturation: { min: -1, max: 1, step: 0.01 },
  gamma: { min: 0.5, max: 2, step: 0.01 },
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Where auto puts the darkest / brightest 0.5 % of the map: headroom, nothing burnt or crushed. */
const SHADOW = 0.05, HIGHLIGHT = 0.93;
/** Share of the gamma that would bring the median to mid-grey. */
const GAMMA_SHARE = 0.6;

/**
 * Contrast slider: position p in [−1, 1] ↔ value. Linear below 0 (down to uniform grey), square
 * above (fine steps near neutral, up to RANGES.contrast.max at the end).
 */
export const contrastFromSlider = (p: number) => (p >= 0 ? RANGES.contrast.max * p * p : Math.max(RANGES.contrast.min, p));
export const sliderFromContrast = (c: number) => (c >= 0 ? Math.sqrt(c / RANGES.contrast.max) : Math.max(-1, c));
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Value of the sorted array at quantile q (0..1). */
function quantile(sorted: Float32Array, q: number): number {
  if (!sorted.length) return 0.5;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]!;
}

/**
 * Auto settings from RGBA pixels of the whole map (any size; pixels with alpha < 8 — holes outside
 * the map — are ignored).
 */
export function autoAdjust(rgba: ArrayLike<number>): ImageAdjust {
  const n = Math.floor(rgba.length / 4);
  const lum = new Float32Array(n);
  let count = 0, chroma = 0;
  for (let i = 0; i < n; i++) {
    if (rgba[i * 4 + 3]! < 8) continue;
    const r = rgba[i * 4]! / 255, g = rgba[i * 4 + 1]! / 255, b = rgba[i * 4 + 2]! / 255;
    lum[count++] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    chroma += Math.max(r, g, b) - Math.min(r, g, b);
  }
  if (!count) return { ...NEUTRAL };
  const l = lum.subarray(0, count).sort();
  const lo = quantile(l, 0.005), hi = quantile(l, 0.995), med = quantile(l, 0.5);

  // Levels: stretch the 0.5–99.5 % range to SHADOW–HIGHLIGHT of the scale, leaving headroom: an
  // image pushed to the ends looks burnt. The contrast pivots on 0.5, so the slope also stops where
  // either end would pass its limit. The gamma (median part of the way towards mid-grey: all the way
  // flattens the tones) lifts the highlights too, so the stretch aims lower by as much: top^(1/γ) =
  // HIGHLIGHT. Two passes settle both.
  let gamma = 1, contrast = 0;
  const lin = (c: number, x: number) => clamp((c + 1) * x - c / 2, 0.001, 0.999);
  for (let pass = 0; pass < 2; pass++) {
    const top = HIGHLIGHT ** gamma, bottom = SHADOW ** gamma;
    const k = clamp(Math.min(
      (top - bottom) / Math.max(0.01, hi - lo),
      (0.5 - bottom) / Math.max(1e-3, 0.5 - lo),
      (top - 0.5) / Math.max(1e-3, hi - 0.5),
    ), 0.8, 4);
    contrast = clamp(k - 1, RANGES.contrast.min, RANGES.contrast.max);
    const full = Math.log(lin(contrast, med)) / Math.log(0.5);
    gamma = clamp(1 + GAMMA_SHARE * (full - 1), 0.75, 1.35);
  }
  // The last gamma may lift the top a little past HIGHLIGHT: then it gives way.
  const top = lin(contrast, hi);
  if (gamma > 1 && top ** (1 / gamma) > HIGHLIGHT) gamma = Math.max(1, Math.log(top) / Math.log(HIGHLIGHT));
  const tone = (x: number) => lin(contrast, x) ** (1 / gamma);
  // Brightness: half of what is left to centre the mean, within what keeps both ends off the limits.
  let mean = 0;
  const stride = Math.max(1, Math.floor(count / 4096));
  for (let i = 0; i < count; i += stride) mean += tone(l[i]!);
  mean /= Math.ceil(count / stride);
  const bMax = Math.max(0, HIGHLIGHT - tone(hi)), bMin = Math.min(0, SHADOW - tone(lo));
  const brightness = clamp((0.5 - mean) * 0.5, Math.max(-0.2, bMin), Math.min(0.2, bMax));
  // Saturation: lift dull images (mean chroma < 0.18), never more than +0.25 (more clips the colours).
  const meanChroma = chroma / count;
  const saturation = clamp(((0.18 - meanChroma) / 0.18) * 0.25, 0, 0.25);

  return { brightness: round2(brightness), contrast: round2(contrast), saturation: round2(saturation), gamma: round2(gamma) };
}

/** Same values (two decimals)? */
export const sameAdjust = (a: ImageAdjust, b: ImageAdjust) =>
  (Object.keys(NEUTRAL) as (keyof ImageAdjust)[]).every((k) => round2(a[k]) === round2(b[k]));
