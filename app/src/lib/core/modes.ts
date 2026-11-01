/**
 * Quality levels (GridLab, HQ-055): Low / Medium / High / Very high / Ultra = ground detail aimed at (m per
 * pixel). With the Camera Tool, detail comes as much from the output size as from the number of
 * images, so a level picks both: among the tool's outputs (16:9 only) and grids, the one reaching
 * the detail at the lowest cost: pixels captured (export time, disk, empty ground) plus a fixed cost
 * per image (captureCost).
 * The camera is fitted tight: narrowest FOV covering the map from the highest altitude (lower when
 * even the narrowest FOV covers too much), so images hug the map on its limiting axis. Then the sun.
 * Pure: computeMosaic does the geometry.
 */
import { computeMosaic, FOV_V_DEG_MAX, FOV_V_DEG_MIN, sunZenithDeg, type MosaicConfig } from "./geometry";
import type { Heightmap } from "./lua";
import { CAMTOOL_RESOLUTIONS } from "./png";
import { maxTotalTiles } from "./plan";

export type QualityLevel = "low" | "medium" | "high" | "veryhigh" | "ultra";
export type ModeChoice = QualityLevel | "custom";

/** Ground detail aimed at by each level (m per pixel). */
export const QUALITY_LEVELS: Record<QualityLevel, number> = { low: 4, medium: 2, high: 1, veryhigh: 0.7, ultra: 0.5 };
export const MODE_LIST = Object.keys(QUALITY_LEVELS) as QualityLevel[];
export const DEFAULT_MODE: QualityLevel = "medium";

/** Modes saved by versions before HQ-055 (about 1, 4, 16, 64 images) → the level closest in spirit. */
export const LEGACY_MODES: Record<string, QualityLevel> = { simple: "low", x4: "medium", x16: "high", x64: "ultra" };

/** Above this the game veils the view with a blur (seen in game, ≈ 12 000 m). */
export const Z_MAX_MODE = 12000;
const Z_MIN_MODE = 500;
/** Capture day of the levels (summer: high sun) and the hour window searched for it. */
const MODE_DAY = 171;
const HOUR_MIN = 7, HOUR_MAX = 17;
/** Same rule as GridLab: water glint when the sun is within the view cone + 10°. */
const GLINT_MARGIN_DEG = 10;
/** Extra rows / columns tried while a grid does not cover or misses the detail. */
const MAX_GROW = 40;
/** Only outputs whose first estimate stays within this factor of the cheapest one are solved. */
const ESTIMATE_SLACK = 1.6;
/**
 * Cost of one more image, in captured pixels: the Camera Tool's fixed time per frame, one more seam
 * in the ortho, one more file. Slightly more pixels in far fewer images wins.
 */
export const IMAGE_COST_PX = 1e6;
/** What a capture costs: its pixels, plus IMAGE_COST_PX per image. */
export const captureCost = (s: { pixels: number; images: number }) => s.pixels + s.images * IMAGE_COST_PX;

/**
 * Grid shape (nX rows along world X, nY columns along world Y) for about n images. One image covers
 * W/H as much along Y (screen width) as along X: nY / nX ≈ (map Y / map X) / (W / H).
 */
export function modeGrid(n: number, mapX: number, mapY: number, screenW: number, screenH: number): { nX: number; nY: number } {
  const a = screenW / screenH, m = mapY / mapX;
  const nX = Math.min(n, Math.max(1, Math.round(Math.sqrt((n * a) / m))));
  return { nX, nY: Math.max(1, Math.round(n / nX)) };
}

/** Smallest value in [lo, hi] (rounded up to `step`) for which ok() holds; null if hi fails. */
function smallest(lo: number, hi: number, step: number, ok: (v: number) => boolean): number | null {
  if (!ok(hi)) return null;
  if (ok(lo)) return lo;
  let a = lo, b = hi;
  while (b - a > step / 2) {
    const mid = (a + b) / 2;
    if (ok(mid)) b = mid;
    else a = mid;
  }
  const v = Math.min(hi, Math.ceil(b / step) * step);
  return ok(v) ? v : hi;
}

/** Hour closest to noon without water glint (15 min steps); the least bad one otherwise. */
export function glintFreeHour(maxViewDeg: number, day = MODE_DAY, latDeg = 0): number {
  let best = 12, bestZenith = -1;
  for (let d = 0; d <= (HOUR_MAX - 12) * 4; d++) {
    for (const h of d ? [12 - d / 4, 12 + d / 4] : [12]) {
      if (h < HOUR_MIN || h > HOUR_MAX) continue;
      const z = sunZenithDeg(h * 3600, day, latDeg);
      if (z >= maxViewDeg + GLINT_MARGIN_DEG) return h;
      if (z > bestZenith) [best, bestZenith] = [h, z];
    }
  }
  return best;
}

/** A solved capture: settings to apply, and what it costs. */
export interface QualitySolution {
  patch: Partial<MosaicConfig>;
  /** Ground detail reached (m/px). */
  gsd: number;
  images: number;
  /** Pixels captured: images × output size (export time, disk). */
  pixels: number;
}

/**
 * Tight camera for an output and a grid: narrowest FOV covering the map from Z_MAX_MODE, or, when
 * even the narrowest covers, the lowest altitude that still does. Rows / columns are added (on the
 * axis that lacks most) while nothing covers or the detail is coarser than `gsd`. Null if hopeless or
 * beyond maxTotalTiles (MAX_SCAN_PATHS Camera Tool paths).
 */
function fit(cfg: MosaicConfig, hm: Heightmap, w: number, h: number, nX0: number, nY0: number, gsd: number): QualitySolution | null {
  let nX = nX0, nY = nY0;
  const base = { ...cfg, screenW: w, screenH: h };
  for (let grow = 0; grow <= MAX_GROW && nX * nY <= maxTotalTiles(w, h); grow++) {
    const at = (p: Partial<MosaicConfig>) => computeMosaic({ ...base, ...p, GRID_NX: nX, GRID_NY: nY }, hm, { lite: true });
    const f = smallest(FOV_V_DEG_MIN, FOV_V_DEG_MAX, 0.05, (v) => at({ FOV_V_DEG: v, Z_EYE: Z_MAX_MODE }).covered);
    if (f === null) {
      // Widest FOV at the highest altitude still leaves a gap: grow the axis that lacks most.
      const mo = at({ FOV_V_DEG: FOV_V_DEG_MAX, Z_EYE: Z_MAX_MODE });
      if (mo.deficitX >= mo.deficitY) nX++;
      else nY++;
      continue;
    }
    const z = f === FOV_V_DEG_MIN
      ? smallest(Z_MIN_MODE, Z_MAX_MODE, 10, (v) => at({ FOV_V_DEG: f, Z_EYE: v }).covered) ?? Z_MAX_MODE
      : Z_MAX_MODE;
    const mo = at({ FOV_V_DEG: f, Z_EYE: z });
    if (mo.geo.gsdX > gsd * (1 + 1e-6)) {
      // Covered, but too coarse: one more image along the axis that limits the footprint.
      if ((hm.width / nX) / h >= (hm.height / nY) / w) nX++;
      else nY++;
      continue;
    }
    return {
      patch: {
        screenW: w, screenH: h, GRID_NX: nX, GRID_NY: nY, FOV_V_DEG: +f.toFixed(2), Z_EYE: z, CAPTURE_DAY_OF_YEAR: MODE_DAY,
        CAPTURE_TIME_SEC: Math.round(glintFreeHour(mo.maxView, MODE_DAY, cfg.CAPTURE_LATITUDE || 0) * 3600),
      },
      gsd: mo.geo.gsdX, images: nX * nY, pixels: nX * nY * w * h,
    };
  }
  return null;
}

/**
 * Candidates for a ground detail: per Camera Tool output, the smallest grid whose images are at most
 * `gsd` m/px on the map (nX·H ≥ mapX / gsd, nY·W ≥ mapY / gsd), fitted tight; the outputs far more
 * expensive than the cheapest estimate are skipped. Sorted cheapest first (captureCost, then images).
 */
export function qualityCandidates(gsd: number, cfg: MosaicConfig, hm: Heightmap): QualitySolution[] {
  const est = CAMTOOL_RESOLUTIONS.map(([w, h]) => {
    const nX = Math.max(1, Math.ceil(hm.width / (gsd * h))), nY = Math.max(1, Math.ceil(hm.height / (gsd * w)));
    return { w, h, nX, nY, cost: captureCost({ pixels: nX * nY * w * h, images: nX * nY }) };
  });
  const cheapest = Math.min(...est.map((e) => e.cost));
  return est
    .filter((e) => e.cost <= cheapest * ESTIMATE_SLACK)
    .map((e) => fit(cfg, hm, e.w, e.h, e.nX, e.nY, gsd))
    .filter((s): s is QualitySolution => !!s)
    .sort((a, b) => captureCost(a) - captureCost(b) || a.images - b.images);
}

/**
 * Settings of every level, solved in one pass. Levels stay distinct: on a small map two levels
 * may be reached by the same capture; the finer one then takes the next cheaper solution that
 * captures more (finer detail, never the same grid twice).
 */
export function qualitySolutions(cfg: MosaicConfig, hm: Heightmap): Record<QualityLevel, QualitySolution> {
  const out = {} as Record<QualityLevel, QualitySolution>;
  let prev: QualitySolution | null = null;
  for (const m of MODE_LIST) {
    let gsd = QUALITY_LEVELS[m];
    let pick: QualitySolution | undefined;
    const distinct = (s: QualitySolution) => !prev || (s.pixels > prev.pixels && s.gsd < prev.gsd);
    for (let k = 0; k < 12 && !pick; k++, gsd *= 0.8) pick = qualityCandidates(gsd, cfg, hm).find(distinct);
    // Out of reach within maxTotalTiles (huge map): the finest detail still possible.
    for (let k = 0, g = QUALITY_LEVELS[m] / 0.8; k < 12 && !pick; k++, g /= 0.8) pick = qualityCandidates(g, cfg, hm).find(distinct);
    // Hopeless (should not happen): keep the previous level's capture.
    out[m] = pick ?? prev!;
    prev = out[m];
  }
  return out;
}

/** Settings (patch) of every level. */
export function modeConfigs(cfg: MosaicConfig, hm: Heightmap): Record<QualityLevel, Partial<MosaicConfig>> {
  const s = qualitySolutions(cfg, hm);
  return Object.fromEntries(MODE_LIST.map((m) => [m, s[m].patch])) as Record<QualityLevel, Partial<MosaicConfig>>;
}

/** Settings of one level (see modeConfigs; the levels before it are solved too). */
export function modeConfig(mode: QualityLevel, cfg: MosaicConfig, hm: Heightmap): Partial<MosaicConfig> {
  return modeConfigs(cfg, hm)[mode];
}

/** What changes the levels' solution (besides the terrain): not their outputs (size, grid, FOV, altitude, hour). */
export function modeKey(cfg: MosaicConfig): string {
  return [cfg.FOV_SCALE, cfg.PIXEL_ASPECT, cfg.STEP_SCALE_X, cfg.STEP_SCALE_Y,
    cfg.SEAM_MODE, cfg.COVER_MARGIN_M, cfg.CAPTURE_LATITUDE].join("|");
}
