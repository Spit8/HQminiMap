/**
 * App-wide state (Svelte 5 runes): game paths, the map exported by the mod (auto-reloaded when
 * map.lua changes) and the capture config. Persisted settings live in localStorage.
 */
import { CAMTOOL_MAX_PX } from "$lib/core/png";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { parseGameBuild } from "$lib/core/gamebuild";
import { DEFAULT_CONFIG, type MosaicConfig } from "$lib/core/geometry";
import { LEGACY_MODES } from "$lib/core/modes";
import {
  luaNum, luaNumList, luaStr, parseBounds, parseHeightmap, parseMapCells, parsePlan, parseWaterGrid, type Bounds, type Heightmap,
} from "$lib/core/lua";
import { fileStat, joinPath, readText } from "$lib/platform/fsx";
import { capturePlanPath, detectUserdata, exportFile, gamePaths, type GamePaths } from "$lib/platform/paths";
import { runs } from "./runs.svelte";

const LS_SETTINGS = "hq.settings";
const LS_CONFIG = "hq.config";
const POLL_MS = 1500;

export interface MapData {
  bounds: Bounds;
  hm: Heightmap;
  exportedAt: number | null;
  /** Written by a mod before 1.0.1 (<UD>/hqminimap): before the Camera Tool scan, maybe of another game. */
  legacy: boolean;
  /** Terrain fingerprint of the export (null before the mod wrote one). */
  fingerprint: number[] | null;
  climateId: string | null;
  mapPath: string;
  mapMtimeMs: number;
}

export interface CapturePlanInfo {
  text: string;
  mtimeMs: number;
  nX: number;
  nY: number;
  stamp: number;
  /** Camera Tool output size the scan was planned for. */
  screenW: number;
  screenH: number;
}

export interface LastCapture {
  startedAt: number | null;
  planStamp: number | null;
  finished: boolean;
  shots: number;
  expected: number;
  error: string | null;
}

/**
 * A config saved before the capture modes was set by hand: it stays as it is (custom mode). Modes
 * saved before the quality levels (simple, x4, x16, x64) become the matching level (HQ-055); the
 * output-size detection of 1.0.0 is dropped.
 */
function withMode(cfg: MosaicConfig, saved: boolean): MosaicConfig {
  const { SCREEN_AUTO: _a, SCREEN_DETECTED: _d, ...rest } = cfg as MosaicConfig & Record<string, unknown>;
  const c = rest as MosaicConfig;
  const legacy = LEGACY_MODES[c.MODE as string];
  if (legacy) return { ...c, MODE: legacy };
  return c.MODE || !saved ? c : { ...c, MODE: "custom" };
}

function hasSaved(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/** Screenshot timings saved by versions before the Camera Tool scan (HQ-053): dropped. */
/** A saved output bigger than the largest offered (7680×4320 before HQ-059) falls back to 3840×2160. */
function withinCamToolOutputs(cfg: MosaicConfig): MosaicConfig {
  return cfg.screenW * cfg.screenH > CAMTOOL_MAX_PX ? { ...cfg, screenW: 3840, screenH: 2160 } : cfg;
}

function withoutTimingOverrides(cfg: MosaicConfig): MosaicConfig {
  const { SEG_DUR: _s, SHOT_OFFSET: _o, ENV_SETTLE_SEC: _e, SPEED_PRESET: _p, ...rest } = cfg as MosaicConfig & Record<string, unknown>;
  return rest as MosaicConfig;
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out = { ...(fallback as object) } as Record<string, unknown>;
    for (const [k, v] of Object.entries(parsed)) {
      if (v === null || v === undefined) continue;
      if (typeof v === "number" && !Number.isFinite(v)) continue;
      out[k] = v;
    }
    return out as T;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

class AppState {
  settings = $state(loadJson(LS_SETTINGS, { userdata: "", modDir: "" }));
  candidates = $state<string[]>([]);
  /** Game build read from <UD>/crash_dump/stdout.txt (null: unknown). */
  gameBuild = $state<number | null>(null);
  config = $state<MosaicConfig>(withMode(withinCamToolOutputs(withoutTimingOverrides(loadJson(LS_CONFIG, DEFAULT_CONFIG))), hasSaved(LS_CONFIG)));
  map = $state<MapData | null>(null);
  /** Translation key of the map loading problem, if any. */
  mapError = $state<"map.unreadable" | "map.noRelief" | null>(null);
  /** Viewer fullscreen (hides the app chrome). */
  fullscreen = $state(false);
  paths = $derived<GamePaths | null>(
    this.settings.userdata ? gamePaths(this.settings.userdata, this.settings.modDir || undefined) : null,
  );
  /** Plan of the last scan GridLab wrote (null: none written yet). */
  capturePlan = $state<CapturePlanInfo | null | undefined>(undefined);
  /** Run of the last scan (Camera Tool frames collected so far). */
  lastCapture = $derived<LastCapture | null>(
    runs.live
      ? {
          startedAt: runs.live.startedAt, planStamp: runs.live.startedAt, finished: runs.live.finished,
          shots: runs.live.collected, expected: runs.live.expected, error: runs.live.error,
        }
      : null,
  );
  private timer: ReturnType<typeof setInterval> | null = null;
  private loading = false;

  /** Viewer fullscreen: the OS window goes fullscreen and the app chrome is hidden. */
  async setFullscreen(on: boolean): Promise<void> {
    this.fullscreen = on;
    try {
      await getCurrentWindow().setFullscreen(on);
    } catch (err) {
      // Outside Tauri or window API refused: fall back to the web fullscreen API.
      console.warn("setFullscreen", err);
      try {
        if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
        else if (!on && document.fullscreenElement) await document.exitFullscreen();
      } catch {
        /* chrome is hidden anyway */
      }
    }
  }

  /** Re-read the plan of the last scan (on change): drives the workflow steps. */
  async refreshCapture(): Promise<void> {
    const p = this.paths;
    if (!p) return;
    const path = capturePlanPath(p);
    const st = await fileStat(path);
    if (!st) {
      this.capturePlan = null;
      return;
    }
    if (this.capturePlan && this.capturePlan.mtimeMs === st.mtimeMs) return;
    const text = (await readText(path)) ?? "";
    const pl = parsePlan(text);
    const stamp = luaNum(text, "M\\.planStamp");
    this.capturePlan = {
      text, mtimeMs: st.mtimeMs, nX: pl?.nX ?? 0, nY: pl?.nY ?? 0, stamp: Number.isFinite(stamp) ? stamp : 0,
      screenW: pl?.screenW ?? 0, screenH: pl?.screenH ?? 0,
    };
  }

  async init(): Promise<void> {
    if (!this.settings.userdata) {
      const d = await detectUserdata();
      this.candidates = d.candidates;
      if (d.userdata) this.setUserdata(d.userdata, d.modDir ?? "");
    }
    this.startPolling();
    void this.allowSavedDirs();
    void this.readGameBuild();
  }

  /** The build of the game that last ran in this userdata folder (its log is rewritten at each launch). */
  async readGameBuild(): Promise<void> {
    const ud = this.settings.userdata;
    this.gameBuild = ud ? parseGameBuild(await readText(joinPath(ud, "crash_dump", "stdout.txt"))) : null;
  }

  /** Re-grant the saved folders: the dialog scope is not kept across launches (no persisted-scope plugin). */
  private async allowSavedDirs(): Promise<void> {
    const dirs = [this.settings.userdata, this.settings.modDir, ...this.candidates].filter((d): d is string => !!d);
    if (!dirs.length) return;
    try {
      await invoke("allow_dirs", { dirs });
    } catch {
      /* browser preview, or the command is unavailable */
    }
  }

  setUserdata(path: string, modDir = this.settings.modDir): void {
    this.settings = { userdata: path, modDir };
    saveJson(LS_SETTINGS, this.settings);
    this.map = null;
    void this.allowSavedDirs();
    void this.reloadMap();
    void this.readGameBuild();
  }

  setConfig(patch: Partial<MosaicConfig>): void {
    const next: MosaicConfig = { ...this.config };
    const limits: Partial<Record<keyof MosaicConfig, [number, number]>> = {
      Z_EYE: [50, 200_000], FOV_V_DEG: [1, 120], FOV_SCALE: [0.2, 5], PIXEL_ASPECT: [0.5, 3],
      GRID_NX: [1, 64], GRID_NY: [1, 64], STEP_SCALE_X: [0.25, 4], STEP_SCALE_Y: [0.25, 4],
      COVER_MARGIN_M: [0, 1000], CAPTURE_TIME_SEC: [0, 86_400], CAPTURE_DAY_OF_YEAR: [1, 366],
      CAPTURE_LATITUDE: [-90, 90], screenW: [320, 16_384], screenH: [240, 16_384],
    };
    const bag = next as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch) as [keyof MosaicConfig, MosaicConfig[keyof MosaicConfig]][]) {
      if (v === null || v === undefined) continue;
      if (typeof v === "number") {
        if (!Number.isFinite(v)) continue;
        const lim = limits[k];
        bag[k] = lim ? Math.min(lim[1], Math.max(lim[0], v)) : v;
      } else bag[k] = v;
    }
    this.config = next;
    saveJson(LS_CONFIG, this.config);
  }

  startPolling(): void {
    if (this.timer) return;
    void this.reloadMap();
    void this.refreshCapture();
    this.timer = setInterval(() => {
      void this.reloadMap();
      void this.refreshCapture();
    }, POLL_MS);
  }

  /** Reload map.lua + heightmap.lua when map.lua changed (the mod writes it last). */
  async reloadMap(force = false): Promise<void> {
    const p = this.paths;
    if (!p || this.loading) return;
    this.loading = true;
    try {
      const mapPath = await exportFile(p, "map");
      const st = await fileStat(mapPath);
      if (!st) {
        this.map = null;
        this.mapError = null;
        return;
      }
      if (!force && this.map && this.map.mapPath === mapPath && this.map.mapMtimeMs === st.mtimeMs) return;
      const mapText = await readText(mapPath);
      const bounds = mapText ? parseBounds(mapText) : null;
      if (!mapText || !bounds) {
        this.mapError = "map.unreadable";
        return;
      }
      const hmText = await readText(await exportFile(p, "heightmap"));
      const hm = (hmText && parseHeightmap(hmText)) || parseMapCells(mapText);
      if (hm) hm.waterGrid = parseWaterGrid(mapText);
      if (!hm) {
        this.mapError = "map.noRelief";
        return;
      }
      // Maps exported before 1.0.2 carry their date; since then the file's date (the mod has no clock, HQ-063).
      const exported = luaNum(mapText, "exportedAt");
      this.map = {
        bounds, hm, mapPath, mapMtimeMs: st.mtimeMs,
        exportedAt: Number.isFinite(exported) ? exported : Math.floor(st.mtimeMs / 1000),
        legacy: !mapPath.replace(/\\/g, "/").includes("/towns_industries/"),
        fingerprint: luaNumList(mapText, "fingerprint").length ? luaNumList(mapText, "fingerprint") : null,
        climateId: luaStr(mapText, "climateId"),
      };
      this.mapError = null;
    } finally {
      this.loading = false;
    }
  }
}

export const app = new AppState();
