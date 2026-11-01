/**
 * TF3 folders used by the app, derived from the userdata root (Steam: `<Steam>/userdata/<SteamID>/3493540/local`).
 * The root and the mod folder (staging_area, mods or Mod Hub download) are auto-detected by the Rust
 * `detect_paths` command; the user can override both.
 *
 * Since game build 40420/40423 a mod may only read and write the `towns_industries`, `heightmaps` and
 * `mod_presets` userdata folders: every file shared with the mod is
 * `<UD>/towns_industries/hqminimap_<name>.lua` (`sharedFile`). `<UD>/hqminimap` keeps the app's own files.
 *
 * The scan goes through the game's Camera Tool (HQ-053): GridLab writes its paths into `<UD>/keyframes`
 * and the tool records the frames into `<UD>/recordings`.
 */
import { invoke } from "@tauri-apps/api/core";
import { fileExists, joinPath } from "./fsx";

export const MOD_ID = "hqminimap";

export interface GamePaths {
  userdata: string;
  /** The app's own files (runs, runs_done.json, capture plan); exports of mod versions before 1.0.1. */
  exportDir: string;
  /** Files shared with the mod: hqminimap_<name>.lua (map, heightmap, live data). */
  sharedDir: string;
  /** Installed mod root (contains content/gui/hqminimap_gui.script.lua). */
  modDir: string;
  /** Camera Tool paths (keyframes/<name>.lua), loaded by the player in game. */
  keyframesDir: string;
  /** Camera Tool recordings: <name>_<YYYYMMDD_HHMMSS>/<name>_img-N.<tga|png>. */
  recordingsDir: string;
  /** Collected capture runs (tiles + plan + heightmap + ortho). */
  runsDir: string;
}

export function gamePaths(userdata: string, modDir?: string): GamePaths {
  return {
    userdata,
    exportDir: joinPath(userdata, MOD_ID),
    sharedDir: joinPath(userdata, "towns_industries"),
    modDir: modDir || joinPath(userdata, "mods", MOD_ID),
    keyframesDir: joinPath(userdata, "keyframes"),
    recordingsDir: joinPath(userdata, "recordings"),
    runsDir: joinPath(userdata, MOD_ID, "runs"),
  };
}

/** A file shared with the mod: `<UD>/towns_industries/hqminimap_<name>.lua`. */
export function sharedFile(p: GamePaths, name: string): string {
  return joinPath(p.sharedDir, `${MOD_ID}_${name}.lua`);
}

/** Where mod versions before 1.0.1 wrote `<name>` (`<UD>/hqminimap/<name>.lua`). */
export function legacyExportFile(p: GamePaths, name: string): string {
  return joinPath(p.exportDir, `${name}.lua`);
}

/** Export file written by the mod (`map`, `heightmap`, `capture_index`): the shared file, or the
 *  pre-1.0.1 one when only that exists (a map exported before the game update). */
export async function exportFile(p: GamePaths, name: string): Promise<string> {
  const shared = sharedFile(p, name);
  if (await fileExists(shared)) return shared;
  const legacy = legacyExportFile(p, name);
  return (await fileExists(legacy)) ? legacy : shared;
}

/** Plan of the last scan GridLab wrote (the app's own file; copied into its run). */
export function capturePlanPath(p: GamePaths): string {
  return joinPath(p.exportDir, "capture_plan.lua");
}

/** Files of the cutscene scan (before HQ-053), removed when a scan is written. */
export function legacyScanFiles(p: GamePaths): string[] {
  return [
    sharedFile(p, "capture_plan"), sharedFile(p, "capture_index"),
    joinPath(p.modDir, "content", MOD_ID, "mosaic_plan.lua"),
    joinPath(p.modDir, "content", MOD_ID, "cutscenes", "mosaic_run_p01.lua"),
  ];
}

/** Camera Tool path of a scan sequence: `<UD>/keyframes/<name>.lua`. */
export function keyframesFile(p: GamePaths, name: string): string {
  return joinPath(p.keyframesDir, `${name}.lua`);
}

export interface DetectedPaths {
  userdata: string | null;
  /** Installed mod root: staging_area, manual install in mods, or a Mod Hub (mod.io) download. */
  modDir: string | null;
  candidates: string[];
}

export async function detectUserdata(): Promise<DetectedPaths> {
  try {
    return await invoke("detect_paths");
  } catch {
    return { userdata: null, modDir: null, candidates: [] };
  }
}
