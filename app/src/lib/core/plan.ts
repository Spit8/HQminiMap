import type { PlanInfo } from "./lua";
/**
 * Writers for the scan (HQ-053):
 *   <UD>/keyframes/hqminimap_scan[_i].lua — Camera Tool paths (the game's cutscene keyframe format):
 *       the player loads each one in the Camera Tool and records it; frame k of the recording is
 *       tile k of the sequence;
 *   capture plan (userdata, towns_industries) — lattice read by the ortho (TileLab).
 * The plan geometry is byte-identical to the miniMapper reference generator (test/plan.test.ts).
 */
import type { Mosaic } from "./geometry";
import { fmtF, fmtG } from "./pyfmt";

/** CameraFrame nadir pitch (−4.5π − 3.3e-5 ≡ −π/2; probe-locked, see docs/agent-memory). */
export const NADIR_PITCH = -14.1372;
const ANGLE = 0;
const PAD = 0;

/** Camera Tool recording frame rate of the smaller outputs (its default, 30 FPS). */
export const CAMTOOL_FPS = 30;

/**
 * Frames each tile is held still for, by output size. The Camera Tool records at the FPS set in it
 * (30 by default, and a path timed for another rate is recorded at 30 anyway, OBSERVED HQ-058), and
 * it skipped a frame at 3840×2160, never at 1920×1080: bigger outputs hold each tile over more
 * frames, so a skipped frame leaves another one of the same tile. The path is always timed for 30 FPS.
 */
export function holdFrames(w: number, h: number): number {
  const px = w * h;
  return px <= 1920 * 1080 ? 1 : px <= 3840 * 2160 ? 2 : 3;
}

/** Tiles one scan path can hold at this output (the Camera Tool records MAX_SCAN_IMAGES frames). */
export const maxScanTiles = (w: number, h: number) => Math.floor(MAX_SCAN_IMAGES / holdFrames(w, h));
/** Camera Tool paths a scan may be split into (recorded one after the other, HQ-060). */
export const MAX_SCAN_PATHS = 3;
/** Tiles of a whole scan at this output: MAX_SCAN_PATHS paths. */
export const maxTotalTiles = (w: number, h: number) => MAX_SCAN_PATHS * maxScanTiles(w, h);
/** Each tile is held still ± this many seconds around its frame time. */
export const KEY_HOLD_SEC = 0.002;
/**
 * Frames per path at most: the Camera Tool records 300 frames at most (frame 0, t = 0, is never
 * written). A bigger scan is split into up to MAX_SCAN_PATHS paths.
 */
export const MAX_SCAN_IMAGES = 299;
/** Base name of the paths written into <UD>/keyframes (and of their recording folders). */
export const SCAN_NAME = "hqminimap_scan";
/** Measured Camera Tool export time per frame at 1920×1080 (build 40423, 2026-11-01), s. */
export const SEC_PER_FRAME_1080P = 0.22;

export interface ScanSequence {
  /** Path / recording name: hqminimap_scan (catch-up: hqminimap_scan_fix). */
  name: string;
  /** Index of its first tile in capture order (0-based). */
  first: number;
  count: number;
  /** Frame rate the path is timed for (CAMTOOL_FPS; absent on older runs). */
  fps?: number;
  /** Frames each tile is held for (holdFrames; absent on older runs: 1): frame N is tile N / hold. */
  hold?: number;
  /** Catch-up path: frame N is tile tiles[N] (capture order, 0-based) instead of first + N. */
  tiles?: number[];
}

/** Name of the catch-up path (only the tiles a recording missed). */
export const FIX_NAME = "hqminimap_scan_fix";

/** Tile (capture order, 0-based) of the n-th tile slot of a sequence (slot = frame / hold). */
export const seqTile = (q: ScanSequence, n: number) => (q.tiles ? q.tiles[n]! : q.first + n);

/** Tile slot shown by recording frame `frame` of a sequence, null past its end. */
export const frameSlot = (q: ScanSequence, frame: number): number | null => {
  const slot = Math.floor(frame / (q.hold ?? 1));
  return slot < q.count ? slot : null;
};

/**
 * The scan's paths: one (hqminimap_scan) while it fits, else equal slices hqminimap_scan_1, _2, _3
 * in capture order (at most maxTotalTiles in all, see writeIssue).
 */
export function scanSequences(tiles: number, w = 1920, h = 1080): ScanSequence[] {
  const hold = holdFrames(w, h), per = maxScanTiles(w, h);
  if (tiles <= per) return [{ name: SCAN_NAME, first: 0, count: tiles, fps: CAMTOOL_FPS, hold }];
  const paths = Math.ceil(tiles / per), size = Math.ceil(tiles / paths);
  return Array.from({ length: paths }, (_, i) => ({
    name: `${SCAN_NAME}_${i + 1}`, first: i * size, count: Math.min(size, tiles - i * size), fps: CAMTOOL_FPS, hold,
  }));
}

/** Catch-up path for the tiles a recording missed (capture order, 0-based). */
export function fixSequence(missing: number[], w: number, h: number): ScanSequence {
  return { name: FIX_NAME, first: 0, count: missing.length, fps: CAMTOOL_FPS, hold: holdFrames(w, h), tiles: [...missing] };
}

/** Estimated Camera Tool export time of a scan (s): frames (tiles × hold) × time per frame (by its pixels). */
export function captureDurationSec(tiles: number, w: number, h: number): number {
  return tiles * holdFrames(w, h) * SEC_PER_FRAME_1080P * ((w * h) / (1920 * 1080));
}

export interface PlanMeta {
  terrainSource: string;
  zRefSource?: string;
  fovScaleSource?: string;
  generator?: string;
}

function keyframe(t: number, x: number, y: number, z: number, pitch: number, key: number): string {
  return (
    `\t\t\t{ angle = ${fmtF(ANGLE, 4)}, fovY = ${fmtG(key, 10)}, pitch = ${fmtF(pitch, 8)}, ` +
    `position = { ${fmtF(x, 4)}, ${fmtF(y, 4)}, ${fmtF(z, 4)}, }, roll = 0, speed = 1, time = ${fmtF(t, 4)}, },`
  );
}

/**
 * Camera Tool path of one sequence, in the format the tool saves (keyframes/<name>.lua). The tool
 * never writes the frame at t = 0 (frame N shows t = (N+1)/fps): tile k is held still around
 * t = (k+1)/CAMTOOL_FPS, with a key at t = 0 on tile 0, so that frame k of the recording is tile k.
 */
export function renderKeyframes(mo: Mosaic, seq: ScanSequence, pitch = NADIR_PITCH,
  generator = "HQminiMap GridLab"): string {
  const cfg = mo.config, g = mo.geo;
  const fps = seq.fps ?? CAMTOOL_FPS, hold = seq.hold ?? 1;
  const centers = Array.from({ length: seq.count }, (_, n) => mo.centers[seqTile(seq, n)]!);
  const keys: string[] = [];
  centers.forEach((c, k) => {
    // Tile k fills frames k·hold … k·hold + hold − 1 (frame N shows t = (N+1)/fps).
    const t0 = (k * hold + 1) / fps, t1 = (k * hold + hold) / fps;
    if (k === 0) keys.push(keyframe(0, c.x, c.y, cfg.Z_EYE, pitch, mo.key));
    for (const tt of [t0 - KEY_HOLD_SEC, t1 + KEY_HOLD_SEC]) keys.push(keyframe(tt, c.x, c.y, cfg.Z_EYE, pitch, mo.key));
  });
  return [
    `-- Auto-generated by ${generator}: Camera Tool path ${seq.name}, ` +
      (seq.tiles ? `missing tiles ${seq.tiles.map((t) => t + 1).join(",")} ` : `tiles ${seq.first + 1}-${seq.first + seq.count} `) +
      `of ${mo.centers.length} (grid ${cfg.GRID_NX}x${cfg.GRID_NY}, Z_eye=${fmtF(cfg.Z_EYE, 0)}, ` +
      `fovV=${fmtF(g.fovV, 4)}).`,
    `-- In game: Camera Tool > Load "${seq.name}", ${fps} FPS, output ${cfg.screenW}x${cfg.screenH}, Start Recording ` +
      `(${hold} frame(s) per tile).`,
    "-- Do not hand-edit: HQminiMap (GridLab) rewrites it at each scan.",
    "function data()",
    "return {",
    "\t\tcamera = {",
    ...keys,
    "\t\t},",
    "\t\tenvironmentParams = { },",
    "\t\tfades = { },",
    '\t\tmusic = "",',
    "\t\tportraits = { },",
    "\t\tsubtitles = { },",
    "\t\tvoiceOvers = { },",
    "\t}",
    "end",
    "",
  ].join("\n");
}

/**
 * Catch-up path of a run, from its own plan (the settings may have changed since): the tiles the
 * recording missed, same camera, output and frame rate rules.
 */
export function renderFixKeyframes(plan: PlanInfo, seq: ScanSequence): string | null {
  if (plan.fovY === undefined) return null;
  const mo = {
    config: { GRID_NX: plan.nX, GRID_NY: plan.nY, Z_EYE: plan.zEye, screenW: plan.screenW, screenH: plan.screenH },
    geo: { fovV: plan.fovV }, centers: plan.centers, key: plan.fovY,
  } as unknown as Mosaic;
  return renderKeyframes(mo, seq);
}

/** Capture plan (mosaic_plan.lua in a run). */
export function renderPlan(mo: Mosaic, meta: PlanMeta, pitches: number[] = [NADIR_PITCH]): string {
  const cfg = mo.config, g = mo.geo;
  const Z = cfg.Z_EYE;
  const seqLines = scanSequences(mo.centers.length, cfg.screenW, cfg.screenH)
    .map((q, i) => `\t[${i + 1}] = { name = "${q.name}", first = ${q.first}, count = ${q.count}, fps = ${q.fps}, hold = ${q.hold} },`).join("\n");
  const pitchLines = pitches.map((p, i) => `\t[${i + 1}] = ${fmtG(p, 10)},`).join("\n");
  const centerLines = mo.centers
    .map((c, i) => `\t[${i + 1}] = { x = ${fmtF(c.x, 4)}, y = ${fmtF(c.y, 4)}, z = ${fmtF(Z, 4)} },`)
    .join("\n");
  const list = (vals: number[], f: (v: number) => string) => vals.map(f).join(", ");
  return (
    `-- Auto-generated by ${meta.generator ?? "HQminiMap GridLab"} — do not hand-edit.\n` +
    "-- Read by TileLab (pinhole_v3; cols=nY, rows=nX); tiles come from the Camera Tool recordings.\n" +
    "local M = {}\n" +
    `M.nX = ${cfg.GRID_NX}\n` +
    `M.nY = ${cfg.GRID_NY}\n` +
    `M.dist = ${fmtG(Z, 6)}\n` +
    `M.zEye = ${fmtG(Z, 6)}\n` +
    `M.zRef = ${fmtG(mo.zRef, 8)}\n` +
    `M.zRefSource = "${meta.zRefSource ?? "map_median"}"\n` +
    `M.h = ${fmtG(g.h, 8)}\n` +
    `M.fovY = ${fmtG(mo.key, 10)}\n` +
    `M.fovVDeg = ${fmtG(cfg.FOV_V_DEG, 10)}\n` +
    `M.fovScale = ${fmtG(cfg.FOV_SCALE, 10)}\n` +
    `M.fovScaleSource = "${meta.fovScaleSource ?? "constant"}"\n` +
    `M.pixelAspect = ${fmtG(cfg.PIXEL_ASPECT, 8)}\n` +
    `M.fovV = ${fmtG(g.fovV, 8)}\n` +
    `M.fovYEff = ${fmtG(g.fovV, 8)}\n` +
    `M.fovH = ${fmtG(g.fovH, 8)}\n` +
    `M.pitchCount = ${pitches.length}\n` +
    "M.pitches = {\n" +
    `${pitchLines}\n` +
    "}\n" +
    `M.screenW = ${fmtG(cfg.screenW, 6)}\n` +
    `M.screenH = ${fmtG(cfg.screenH, 6)}\n` +
    `M.viewW = ${fmtG(g.viewY, 8)}\n` +
    `M.viewH = ${fmtG(g.viewX, 8)}\n` +
    `M.gsdX = ${fmtG(g.gsdX, 8)}\n` +
    `M.gsdY = ${fmtG(g.gsdY, 8)}\n` +
    `M.orthoPad = ${fmtG(mo.orthoPad, 8)}\n` +
    `M.stepScaleX = ${fmtG(cfg.STEP_SCALE_X, 8)}\n` +
    `M.stepScaleY = ${fmtG(cfg.STEP_SCALE_Y, 8)}\n` +
    `M.stepX = ${fmtG(mo.stepX, 8)}\n` +
    `M.stepY = ${fmtG(mo.stepY, 8)}\n` +
    `M.tileW = ${fmtG(mo.stepX, 8)}\n` +
    `M.tileH = ${fmtG(mo.stepY, 8)}\n` +
    `M.pad = ${fmtG(PAD, 6)}\n` +
    `M.mapCx = ${fmtG(mo.mapCx, 6)}\n` +
    `M.mapCy = ${fmtG(mo.mapCy, 6)}\n` +
    `M.terrainSource = "${meta.terrainSource}"\n` +
    `M.captureTimeSec = ${fmtG(cfg.CAPTURE_TIME_SEC, 6)}\n` +
    `M.captureDayOfYear = ${fmtG(cfg.CAPTURE_DAY_OF_YEAR, 6)}\n` +
    `M.captureLatitude = ${fmtG(cfg.CAPTURE_LATITUDE, 6)}\n` +
    `M.sunZenithDeg = ${fmtG(mo.sunZenith, 6)}\n` +
    `M.maxViewAngleDeg = ${fmtG(mo.maxView, 6)}\n` +
    `M.overlapPctX = { ${list(mo.overlapX, (v) => fmtF(v, 3))} }\n` +
    `M.overlapPctY = { ${list(mo.overlapY, (v) => fmtF(v, 3))} }\n` +
    `M.seamMode = "${mo.seamMode}"\n` +
    "-- Ground z per seam (X: between rows ix/ix+1, Y: between cols iy/iy+1).\n" +
    `M.seamZX = { ${list(mo.seamZX, (z) => fmtF(z, 6))} }\n` +
    `M.seamZY = { ${list(mo.seamZY, (z) => fmtF(z, 6))} }\n` +
    "-- Exact keyframe XY per segment (seg = iy*nX + ix + 1).\n" +
    "M.centers = {\n" +
    `${centerLines}\n` +
    "}\n" +
    "-- Camera Tool sequences: frame k of the recording <name>_<date> is tile first + k + 1.\n" +
    "M.sequences = {\n" +
    `${seqLines}\n` +
    "}\n" +
    'M.viewSource = "pinhole_v3"\n' +
    "return M\n"
  );
}

