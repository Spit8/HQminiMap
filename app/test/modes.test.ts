import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computeMosaic, DEFAULT_CONFIG, FOV_V_DEG_MAX, FOV_V_DEG_MIN, orthoPad, sunZenithDeg } from "../src/lib/core/geometry";
import { parseHeightmap } from "../src/lib/core/lua";
import {
  captureCost, glintFreeHour, LEGACY_MODES, MODE_LIST, modeConfig, modeConfigs, modeGrid, modeKey, qualityCandidates,
  qualitySolutions, QUALITY_LEVELS, Z_MAX_MODE,
} from "../src/lib/core/modes";
import { CAMTOOL_RESOLUTIONS } from "../src/lib/core/png";
import { MAX_SCAN_IMAGES, maxTotalTiles, scanSequences } from "../src/lib/core/plan";
import type { Heightmap } from "../src/lib/core/lua";

const hm = parseHeightmap(readFileSync("test/fixtures/synthetic/heightmap.lua", "utf8"))!;

/** Synthetic hilly map (X × Y m), relief rising along X. */
function terrain(wx: number, wy: number, relief: number, n = 96): Heightmap {
  const data = new Float64Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) data[j * n + i] = 5 + relief * (0.5 + 0.5 * Math.sin(i / 9) * Math.cos(j / 13)) * (i / n);
  return { n, minX: -wx / 2, minY: -wy / 2, width: wx, height: wy, cellX: wx / n, cellY: wy / n, data, source: "heightmap", waterLevel: 2 };
}

const isCamToolOutput = (w?: number, h?: number) => CAMTOOL_RESOLUTIONS.some(([a, b]) => a === w && b === h);

describe("quality levels", () => {
  it("shapes a grid after the map and the image proportions", () => {
    expect([1, 4, 16, 64].map((n) => modeGrid(n, 14336, 14336, 2560, 1080))).toEqual([
      { nX: 1, nY: 1 }, { nX: 3, nY: 1 }, { nX: 6, nY: 3 }, { nX: 12, nY: 5 },
    ]);
  });

  const maps: [string, Heightmap][] = [
    ["synthetic", hm], ["4 km", terrain(4096, 4096, 300)], ["14 km", terrain(14336, 14336, 800)],
    ["32 km", terrain(32768, 32768, 1500)], ["16 × 8 km", terrain(16384, 8192, 600)], ["1 km", terrain(1024, 1024, 50)],
  ];

  // The game's biggest maps: 16 × 16 km, and 9 × 27 km in the 1:3 shape. Ultra with the band past
  // the edges: 170 / 160 tiles of 3840×2160, two paths (one only without the band: 144 / 135).
  it.each([["16 × 16 km", terrain(16384, 16384, 800)], ["9 × 27 km", terrain(9216, 27648, 800)]] as [string, Heightmap][])(
    "%s: Ultra in two Camera Tool paths at most", (_name, map) => {
      const s = qualitySolutions({ ...DEFAULT_CONFIG }, map).ultra;
      expect(s.gsd).toBeLessThanOrEqual(QUALITY_LEVELS.ultra * (1 + 1e-6));
      expect(scanSequences(s.images, s.patch.screenW!, s.patch.screenH!).length).toBeLessThanOrEqual(2);
    }, 30_000);
  it.each(maps)("%s map: each level covers, reaches its detail, captures more than the one before", (_name, map) => {
    const cfg = { ...DEFAULT_CONFIG };
    const all = qualitySolutions(cfg, map);
    let last: { pixels: number; gsd: number } | null = null;
    for (const m of MODE_LIST) {
      const s = all[m];
      const mo = computeMosaic({ ...cfg, ...s.patch }, map);
      expect(mo.covered, m).toBe(true);
      // The aimed detail or finer (finer only when a smaller level already took that capture), except
      // when no capture within 3 paths reaches it (32 km map in Ultra: 447 tiles of 3840×2160 at most,
      // 0.6 m/px): then the finest one possible.
      const reachable = !(_name === "32 km" && m === "ultra");
      if (reachable) expect(mo.geo.gsdX, m).toBeLessThanOrEqual(QUALITY_LEVELS[m] * (1 + 1e-6));
      expect(mo.geo.gsdX).toBeCloseTo(s.gsd, 9);
      expect(isCamToolOutput(s.patch.screenW, s.patch.screenH), m).toBe(true);
      expect(s.patch.Z_EYE!).toBeLessThanOrEqual(Z_MAX_MODE);
      expect(s.patch.FOV_V_DEG!).toBeGreaterThanOrEqual(FOV_V_DEG_MIN);
      expect(s.patch.FOV_V_DEG!).toBeLessThanOrEqual(FOV_V_DEG_MAX);
      expect(s.images).toBe(s.patch.GRID_NX! * s.patch.GRID_NY!);
      expect(s.images).toBeLessThanOrEqual(maxTotalTiles(s.patch.screenW!, s.patch.screenH!));
      // Out of reach in one path: the level keeps the finest capture of the level below.
      if (last && reachable) {
        expect(s.pixels, m).toBeGreaterThan(last.pixels);
        expect(s.gsd, m).toBeLessThan(last.gsd);
      }
      last = s;
    }
  }, 30_000);

  it("takes the cheapest capture that reaches the detail", () => {
    const cfg = { ...DEFAULT_CONFIG };
    const map = terrain(14336, 14336, 800);
    const c = qualityCandidates(1, cfg, map);
    expect(c.length).toBeGreaterThan(1);
    for (let k = 1; k < c.length; k++) expect(captureCost(c[k]!)).toBeGreaterThanOrEqual(captureCost(c[0]!));
    // Fitted tight: one image fewer on either axis no longer reaches the detail (over the map plus
    // its band past the edges).
    const p = c[0]!.patch;
    expect((map.width + 2 * orthoPad(map.width, map.height)) / ((p.GRID_NX! - 1) * p.screenH!)).toBeGreaterThan(1);
  });

  it("solves the four levels in one pass, the same as one by one", () => {
    const all = modeConfigs(DEFAULT_CONFIG, hm);
    for (const m of MODE_LIST) expect(all[m]).toEqual(modeConfig(m, DEFAULT_CONFIG, hm));
  });

  it("is keyed by what changes the solution, not by its outputs", () => {
    const cfg = { ...DEFAULT_CONFIG };
    expect(modeKey({ ...cfg, GRID_NX: 3, FOV_V_DEG: 40, Z_EYE: 900, CAPTURE_TIME_SEC: 1, screenW: 7680, screenH: 4320 })).toBe(modeKey(cfg));
    expect(modeKey({ ...cfg, COVER_MARGIN_M: cfg.COVER_MARGIN_M + 10 })).not.toBe(modeKey(cfg));
  });

  it("turns the modes of earlier versions into levels", () => {
    expect(LEGACY_MODES).toEqual({ simple: "low", x4: "medium", x16: "high", x64: "ultra" });
  });

  it("picks the hour closest to noon without glint", () => {
    const h = glintFreeHour(20);
    expect(sunZenithDeg(h * 3600, 171, 0)).toBeGreaterThanOrEqual(30);
    expect(sunZenithDeg((h - 0.25 * Math.sign(12 - h || 1)) * 3600, 171, 0)).toBeLessThan(30 + 5);
    expect(Math.abs(h - 12)).toBeLessThan(2);
    // Impossible within 7–17 h: the least bad (lowest sun) hour.
    expect([7, 17]).toContain(glintFreeHour(89));
  });
});

describe("map edges", () => {
  it("the outer images reach beyond each map edge by the edge margin", async () => {
    const { edgeMargin, orthoPad } = await import("../src/lib/core/geometry");
    const cfg = { ...DEFAULT_CONFIG, GRID_NX: 4, GRID_NY: 3, FOV_V_DEG: 20, Z_EYE: 6000 };
    const exact = computeMosaic({ ...cfg, EDGE_MARGIN: false }, hm), withMargin = computeMosaic(cfg, hm);
    // Same lattice; only the edges are asked for more.
    // The band the ortho shows past the edges, plus the margin of the images beyond it.
    const padX = withMargin.deficitX - exact.deficitX - edgeMargin(exact.geo.viewX);
    const padY = withMargin.deficitY - exact.deficitY - edgeMargin(exact.geo.viewY);
    // About the band on each axis (the terrain sampled further out shifts the deficit a little).
    const pad = orthoPad(hm.width, hm.height);
    for (const v of [padX, padY]) expect(Math.abs(v - pad)).toBeLessThan(0.1 * pad);
    expect(orthoPad(14336, 14336)).toBeCloseTo(286.72, 2);
    expect(orthoPad(4000, 4000)).toBe(200);
    expect(edgeMargin(1000)).toBe(30);
    expect(edgeMargin(10_000)).toBe(100);
  });
});
