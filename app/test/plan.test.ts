import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeMosaic, DEFAULT_CONFIG, type MosaicConfig } from "../src/lib/core/geometry";
import { parseHeightmap, parsePlan, terrainSourceLabel } from "../src/lib/core/lua";
import { modFiles, planSignature, writeIssue } from "../src/lib/core/modwriter";
import {
  CAMTOOL_FPS, captureDurationSec, fixSequence, KEY_HOLD_SEC, MAX_SCAN_IMAGES, renderFixKeyframes, renderKeyframes, renderPlan,
  frameSlot, holdFrames, MAX_SCAN_PATHS, maxScanTiles, maxTotalTiles, scanSequences, seqTile,
} from "../src/lib/core/plan";
import { fmtF, fmtG } from "../src/lib/core/pyfmt";

const FIX = join(__dirname, "fixtures");

interface Golden {
  name: string;
  config: Record<string, number | string | boolean>;
  zRef: number;
  terrainSource: string;
  seamZX: number[];
  seamZY: number[];
  cx: number[];
  cy: number[];
  deficitX: number;
  deficitY: number;
  minGrid: [number, number] | null;
  plan: string;
  cutscene?: string;
}

/**
 * Comment lines carry the generator name: compare everything else. The reference plan's screenshot
 * timings and cutscene path are gone since the Camera Tool scan (HQ-053), and the sequences are
 * new, as is the band past the map edges (HQ-061): the geometry lines are compared.
 */
const DROPPED = /^M\.(segDur|shotOffset|holdEps|transit|envSettleSec|speedPreset|cutscenePathPrefix|orthoPad) = /;
const code = (s: string) => {
  const out: string[] = [];
  let inSeq = false;
  for (const l of s.split("\n")) {
    if (l === "M.sequences = {") inSeq = true;
    else if (inSeq) inSeq = l !== "}";
    else if (!l.startsWith("--") && !DROPPED.test(l)) out.push(l);
  }
  return out.join("\n");
};

function suite(label: string, goldenFile: string, terrainDir: string) {
  const gPath = join(FIX, goldenFile);
  const hmPath = join(FIX, terrainDir, "heightmap.lua");
  const run = existsSync(gPath) && existsSync(hmPath) ? describe : describe.skip;
  run(`reference generator concordance (${label})`, () => {
    const goldens: Golden[] = existsSync(gPath) ? JSON.parse(readFileSync(gPath, "utf8")) : [];
    const hm = existsSync(hmPath) ? parseHeightmap(readFileSync(hmPath, "utf8")) : null;
    for (const g of goldens) {
      it(g.name, () => {
        expect(hm).not.toBeNull();
        const cfg: MosaicConfig = { ...DEFAULT_CONFIG, EDGE_MARGIN: false, ...(g.config as Partial<MosaicConfig>) };
        const mo = computeMosaic(cfg, hm);
        expect(mo.zRef).toBe(g.zRef);
        expect(terrainSourceLabel(hm!)).toBe(g.terrainSource);
        const close = (a: number[], b: number[]) => {
          expect(a.length).toBe(b.length);
          a.forEach((v, k) => expect(Math.abs(v - b[k])).toBeLessThanOrEqual(1e-6));
        };
        close(mo.seamZX, g.seamZX);
        close(mo.seamZY, g.seamZY);
        close(mo.cx, g.cx);
        close(mo.cy, g.cy);
        expect(Math.abs(mo.deficitX - g.deficitX)).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(mo.deficitY - g.deficitY)).toBeLessThanOrEqual(1e-6);
        expect(mo.minGrid ? [mo.minGrid.nX, mo.minGrid.nY] : null).toEqual(g.minGrid);
        // The smallest covering grid covers; one less on either axis does not.
        const b = mo.bestGrid;
        expect(computeMosaic({ ...cfg, GRID_NX: b.nX, GRID_NY: b.nY }, hm).covered).toBe(true);
        if (b.nX > 1) expect(computeMosaic({ ...cfg, GRID_NX: b.nX - 1, GRID_NY: b.nY }, hm).deficitX).toBeGreaterThan(0);
        if (b.nY > 1) expect(computeMosaic({ ...cfg, GRID_NX: b.nX, GRID_NY: b.nY - 1 }, hm).deficitY).toBeGreaterThan(0);
        if (mo.minGrid) expect(b).toEqual(mo.minGrid);
        const meta = { terrainSource: terrainSourceLabel(hm!) };
        expect(code(renderPlan(mo, meta))).toBe(code(g.plan));
      });
    }
  });
}

suite("synthetic 64²", "golden_synthetic.json", "synthetic");
suite("real map, local only", "golden_real.json", "real");

describe("capture plan as userdata", () => {
  const goldens: Golden[] = JSON.parse(readFileSync(join(FIX, "golden_synthetic.json"), "utf8"));
  const hm = parseHeightmap(readFileSync(join(FIX, "synthetic", "heightmap.lua"), "utf8"))!;
  const mo = computeMosaic({ ...DEFAULT_CONFIG, EDGE_MARGIN: false, ...(goldens[0].config as Partial<MosaicConfig>) }, hm);

  it("wraps the reference plan in data() with its stamp, readable by parsePlan", () => {
    const text = modFiles(mo, hm, 1_800_000_123).plan;
    expect(text.startsWith("function data()\n")).toBe(true);
    expect(text.endsWith("\nM.planStamp = 1800000123\nreturn M\nend\n")).toBe(true);
    const plan = parsePlan(text)!;
    expect(plan.nX * plan.nY).toBe(mo.centers.length);
    expect(code(text.replace(/^function data\(\)\n|M\.planStamp = \d+\n|end\n$/g, ""))).toBe(code(goldens[0].plan));
  });

  it("signature ignores stamp and wrapper, not the grid", () => {
    const a = modFiles(mo, hm, 1).plan, b = modFiles(mo, hm, 2).plan;
    expect(planSignature(a)).toBe(planSignature(b));
    const other = computeMosaic({ ...mo.config, GRID_NX: mo.config.GRID_NX + 1 }, hm);
    expect(planSignature(modFiles(other, hm, 1).plan)).not.toBe(planSignature(a));
  });
});

describe("Camera Tool paths", () => {
  const hm = parseHeightmap(readFileSync(join(FIX, "synthetic", "heightmap.lua"), "utf8"))!;
  const base = { ...DEFAULT_CONFIG, Z_EYE: 3000, FOV_V_DEG: 10, GRID_NX: 3, GRID_NY: 2 };

  it("holds tile k still around frame k, t = (k+1)/fps (the tool never writes t = 0)", () => {
    const mo = computeMosaic(base, hm);
    const [seq] = scanSequences(mo.centers.length);
    const text = renderKeyframes(mo, seq);
    const keys = [...text.matchAll(/position = \{ ([-\d.]+), ([-\d.]+), ([-\d.]+), \}, roll = 0, speed = 1, time = ([\d.]+)/g)]
      .map((m) => ({ x: +m[1], y: +m[2], z: +m[3], t: +m[4] }));
    expect(keys.length).toBe(1 + 2 * mo.centers.length);
    expect(keys[0].t).toBe(0);
    mo.centers.forEach((c, k) => {
      for (const key of [keys[1 + 2 * k], keys[2 + 2 * k]]) {
        expect(Math.abs(key.x - c.x)).toBeLessThan(1e-3);
        expect(Math.abs(key.y - c.y)).toBeLessThan(1e-3);
        expect(key.z).toBe(3000);
        expect(Math.abs(key.t - (k + 1) / CAMTOOL_FPS)).toBeLessThanOrEqual(KEY_HOLD_SEC + 1e-4);
      }
    });
    // The Camera Tool's own save format (keyframes/<name>.lua).
    expect(text).toContain("function data()\nreturn {\n\t\tcamera = {\n");
    expect(text).toContain("\t\tenvironmentParams = { },");
    expect(text).toContain("pitch = -14.13720000");
  });

  it("records a scan in paths of up to MAX_SCAN_IMAGES frames, refused beyond 3 paths", () => {
    expect(scanSequences(18)).toEqual([{ name: "hqminimap_scan", first: 0, count: 18, fps: 30, hold: 1 }]);
    // Always 30 FPS (what the Camera Tool records); bigger outputs hold each tile over more frames.
    expect(scanSequences(18, 3840, 2160)[0]).toMatchObject({ fps: 30, hold: 2 });
    expect(scanSequences(18, 7680, 4320)[0]).toMatchObject({ fps: 30, hold: 3 }); // no longer offered (HQ-059)
    expect([maxScanTiles(1920, 1080), maxScanTiles(3840, 2160), maxScanTiles(7680, 4320)]).toEqual([299, 149, 99]);
    // Frames of a held tile: any of them gives the tile (one skipped frame leaves the other).
    const q = scanSequences(4, 3840, 2160)[0]!;
    expect([0, 1, 2, 3, 7, 8].map((f) => frameSlot(q, f))).toEqual([0, 0, 1, 1, 3, null]);
    expect(holdFrames(2560, 1440)).toBe(2);
    expect(MAX_SCAN_IMAGES).toBe(299);
    // 1920×1080: 299 tiles per path, 3 paths → refused beyond 897.
    const big = computeMosaic({ ...base, screenW: 1920, screenH: 1080, Z_EYE: 12000, FOV_V_DEG: 60, GRID_NX: 30, GRID_NY: 30 }, hm);
    expect(writeIssue(big)).toMatchObject({ kind: "images", n: 900, max: 897, paths: 3 });
    expect(writeIssue(computeMosaic({ ...base, Z_EYE: 12000, FOV_V_DEG: 60 }, hm))).toBeNull();
  });

  it("writes the sequences into the plan, the paths with it", () => {
    const mo = computeMosaic(base, hm);
    const files = modFiles(mo, hm, 1_800_000_000);
    expect(files.keyframes.map((k) => k.name)).toEqual(["hqminimap_scan"]);
    expect(files.plan).toContain(`M.sequences = {\n\t[1] = { name = "hqminimap_scan", first = 0, count = 6, fps = 30, hold = ${holdFrames(mo.config.screenW, mo.config.screenH)} },\n}\n`);
    expect(files.plan).not.toContain("M.segDur");
    expect(parsePlan(files.plan)!.nX).toBe(3);
  });

  it("records the band past the map edges the images cover, for the ortho", async () => {
    const { orthoPad } = await import("../src/lib/core/geometry");
    const mo = computeMosaic(base, hm);
    expect(mo.orthoPad).toBe(orthoPad(hm.width, hm.height));
    expect(parsePlan(modFiles(mo, hm, 1_800_000_000).plan)!.orthoPad).toBeCloseTo(mo.orthoPad, 3);
    expect(computeMosaic({ ...base, EDGE_MARGIN: false }, hm).orthoPad).toBe(0);
  });

  it("writes a catch-up path with only the missing tiles, from the run's own plan", () => {
    const mo = computeMosaic(base, hm);
    const plan = parsePlan(modFiles(mo, hm, 1_800_000_000).plan)!;
    const seq = fixSequence([1, 4], 3840, 2160);
    expect(seq).toMatchObject({ name: "hqminimap_scan_fix", count: 2, fps: 30, hold: 2, tiles: [1, 4] });
    expect([0, 1].map((n) => seqTile(seq, n))).toEqual([1, 4]);
    const text = renderFixKeyframes(plan, seq)!;
    const keys = [...text.matchAll(/position = \{ ([-\d.]+), ([-\d.]+), [-\d.]+, \}, roll = 0, speed = 1, time = ([\d.]+)/g)]
      .map((m) => ({ x: +m[1], y: +m[2], t: +m[3] }));
    expect(keys.length).toBe(1 + 2 * 2);
    expect(Math.abs(keys[1]!.x - mo.centers[1]!.x)).toBeLessThan(1e-3);
    expect(Math.abs(keys[3]!.y - mo.centers[4]!.y)).toBeLessThan(1e-3);
    // Tile slot 1 holds frames 2-3: from t = 3/30 to t = 4/30.
    expect(Math.abs(keys[3]!.t - 3 / 30)).toBeLessThanOrEqual(KEY_HOLD_SEC + 1e-4);
    expect(Math.abs(keys[4]!.t - 4 / 30)).toBeLessThanOrEqual(KEY_HOLD_SEC + 1e-4);
  });

  it("splits a big scan into up to 3 paths of equal slices, recorded one after the other", () => {
    expect(MAX_SCAN_PATHS).toBe(3);
    expect(scanSequences(149, 3840, 2160).map((q) => q.name)).toEqual(["hqminimap_scan"]);
    const two = scanSequences(150, 3840, 2160);
    expect(two.map(({ name, first, count }) => ({ name, first, count }))).toEqual([
      { name: "hqminimap_scan_1", first: 0, count: 75 }, { name: "hqminimap_scan_2", first: 75, count: 75 }]);
    expect(two.every((q) => q.hold === 2 && q.fps === 30)).toBe(true);
    const three = scanSequences(447, 3840, 2160);
    expect(three.map((q) => [q.first, q.count])).toEqual([[0, 149], [149, 149], [298, 149]]);
    expect(maxTotalTiles(3840, 2160)).toBe(447);
    expect(maxTotalTiles(1920, 1080)).toBe(897);
  });

  it("a path of a split scan starts at its own first tile", () => {
    const mo = computeMosaic({ ...base, GRID_NX: 4, GRID_NY: 2 }, hm);
    const q = { name: "hqminimap_scan_2", first: 4, count: 4, fps: 30, hold: 2 };
    const text = renderKeyframes(mo, q);
    const keys = [...text.matchAll(/position = \{ ([-\d.]+), ([-\d.]+), [-\d.]+, \}/g)].map((m) => ({ x: +m[1], y: +m[2] }));
    expect(Math.abs(keys[0]!.x - mo.centers[4]!.x)).toBeLessThan(1e-3);
    expect(Math.abs(keys[0]!.y - mo.centers[4]!.y)).toBeLessThan(1e-3);
    expect(keys.length).toBe(1 + 2 * 4);
  });

  it("estimates the export time from the frame size", () => {
    expect(captureDurationSec(100, 1920, 1080)).toBeCloseTo(22);
    expect(captureDurationSec(100, 3840, 2160)).toBeCloseTo(176); // 4× the pixels, 2 frames per tile
  });
});

describe("python number formatting", () => {
  it("g", () => {
    expect(fmtG(5000, 6)).toBe("5000");
    expect(fmtG(-0.2617993878, 10)).toBe("-0.2617993878");
    expect(fmtG(1234567, 6)).toBe("1.23457e+06");
    expect(fmtG(0.00001234, 6)).toBe("1.234e-05");
    expect(fmtG(0.0001234, 6)).toBe("0.0001234");
    expect(fmtG(-14.1372, 10)).toBe("-14.1372");
    expect(fmtG(171, 6)).toBe("171");
    expect(fmtG(0, 6)).toBe("0");
  });
  it("f", () => {
    expect(fmtF(-0, 3)).toBe("-0.000");
    expect(fmtF(2.5, 0)).toBe("2");
    expect(fmtF(-1.23456, 4)).toBe("-1.2346");
  });
});

describe("any game resolution", () => {
  const hmPath = join(FIX, "synthetic", "heightmap.lua");
  const hm = existsSync(hmPath) ? parseHeightmap(readFileSync(hmPath, "utf8")) : null;
  for (const [w, h] of [[1920, 1080], [1366, 768], [3440, 1440], [3840, 2160], [5120, 1440]] as const) {
    it(`${w} × ${h}: footprint of the screen's shape, grid and plan valid`, () => {
      expect(hm).not.toBeNull();
      const cfg: MosaicConfig = { ...DEFAULT_CONFIG, screenW: w, screenH: h };
      const mo = computeMosaic(cfg, hm!);
      // Footprint: rows ↔ screen height (X), columns ↔ screen width (Y), square ground pixels.
      expect(mo.geo.viewY / mo.geo.viewX).toBeCloseTo(w / h, 3);
      expect(mo.geo.gsdX).toBeCloseTo(mo.geo.gsdY, 6);
      expect(mo.centers.length).toBeGreaterThan(0);
      const plan = parsePlan(modFiles(mo, hm!, 0).plan)!;
      expect(plan).not.toBeNull();
      expect([plan.screenW, plan.screenH]).toEqual([w, h]);
    });
  }
});
