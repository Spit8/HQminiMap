/**
 * Files GridLab writes for a scan (HQ-053):
 *   - the Camera Tool paths, one per sequence (<UD>/keyframes/hqminimap_scan[_i].lua), that the
 *     player loads and records in game;
 *   - the plan, as a userdata table (<UD>/towns_industries/hqminimap_capture_plan.lua), copied into
 *     the run for the ortho.
 * Plan and paths are always written together and carry the same planStamp. Pure.
 */
import { FOV_V_DEG_MAX, FOV_V_DEG_MIN, type Mosaic } from "./geometry";
import { terrainSourceLabel, type Heightmap } from "./lua";
import { MAX_SCAN_PATHS, maxTotalTiles, NADIR_PITCH, renderKeyframes, renderPlan, scanSequences, type ScanSequence } from "./plan";

/** Userdata file name of the plan (<UD>/towns_industries/hqminimap_<name>.lua). */
export const CAPTURE_PLAN_NAME = "capture_plan";

export interface ModFiles {
  /** capture_plan.lua (userdata format: function data() … return M end). */
  plan: string;
  /** Camera Tool paths: keyframes/<name>.lua, one per sequence. */
  keyframes: (ScanSequence & { text: string })[];
}

export type WriteIssue =
  | { kind: "fov"; fov: number; min: number; max: number }
  | { kind: "coverage"; dx: number; dy: number; minGrid: { nX: number; nY: number } | null }
  | { kind: "images"; n: number; max: number; paths: number };

/** Why this mosaic cannot be written (null = OK); the UI turns it into a message. */
export function writeIssue(mo: Mosaic): WriteIssue | null {
  const fov = mo.config.FOV_V_DEG;
  if (!(fov >= FOV_V_DEG_MIN && fov <= FOV_V_DEG_MAX)) {
    return { kind: "fov", fov, min: FOV_V_DEG_MIN, max: FOV_V_DEG_MAX };
  }
  if (!mo.covered) {
    return { kind: "coverage", dx: Math.max(0, mo.deficitX), dy: Math.max(0, mo.deficitY), minGrid: mo.minGrid };
  }
  const max = maxTotalTiles(mo.config.screenW, mo.config.screenH);
  if (mo.centers.length > max) return { kind: "images", n: mo.centers.length, max, paths: MAX_SCAN_PATHS };
  return null;
}

/** renderPlan() text wrapped as a userdata table, with the write stamp (unix s). */
export function userdataPlan(planText: string, stamp: number): string {
  const body = planText.replace(/\nreturn M\n$/, `\nM.planStamp = ${Math.round(stamp)}\nreturn M\n`);
  return "function data()\n" + body + "end\n";
}

/** Plan content without comments / wrapper / stamp: equal ⇔ same capture. */
export function planSignature(text: string): string {
  return text
    .split("\n")
    .filter((l) => !l.startsWith("--") && l !== "function data()" && l !== "end" && !l.startsWith("M.planStamp"))
    .join("\n")
    .trim();
}

export function modFiles(mo: Mosaic, hm: Heightmap, stamp: number, pitches: number[] = [NADIR_PITCH]): ModFiles {
  return {
    plan: userdataPlan(renderPlan(mo, { terrainSource: terrainSourceLabel(hm) }, pitches), stamp),
    keyframes: scanSequences(mo.centers.length, mo.config.screenW, mo.config.screenH).map((q) => ({ ...q, text: renderKeyframes(mo, q, pitches[0]) })),
  };
}
