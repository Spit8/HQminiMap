/**
 * Capture runs (HQ-053): GridLab creates the run when it writes the Camera Tool paths
 * (<UD>/hqminimap/runs/<planStamp>/ with the plan and heightmap of the scan). The player records
 * each path in game; the collector takes the frames of <UD>/recordings/<name>_<date>/ (folders
 * started after the run was written), frame N of sequence `name` being tile first + N + 1, copies
 * them as tile_pPP_SSS.<ext> and removes the recording. The player's own recordings (other names)
 * are never touched. Unfinished runs are resumed after a restart while recent (RUN_MAX_AGE_SEC);
 * finished or deleted ones are remembered on disk (runs_done.json) and never searched again.
 * Also lists past runs (label, ortho).
 */
import { frameSlot, seqTile } from "$lib/core/plan";
import { fmtDate } from "$lib/i18n/index.svelte";
import { MIN_FILE_AGE_MS, parseFrameName, parseRecordingDir, tileNameFor } from "$lib/core/tiles";
import type { ScanSequence } from "$lib/core/plan";
import {
  baseName, copy, ensureDir, fileExists, fileStat, joinPath, listFiles, readText, removeDir, removeFile, writeText,
  type DirFile,
} from "$lib/platform/fsx";
import { exportFile, type GamePaths } from "$lib/platform/paths";
import { readDir } from "@tauri-apps/plugin-fs";

const POLL_MS = 1000;
/** An unfinished run is resumed (after a restart) only if it was written this recently, s. */
const RUN_MAX_AGE_SEC = 2 * 3600;
/** A recording folder may start a little before the run was written (clocks, rounding), ms. */
const RECORDING_MARGIN_MS = 60_000;
/** No new frame for this long while a sequence is incomplete: its recording stopped, ms. */
const STALL_MS = 10_000;
/** <UD>/hqminimap/runs_done.json: runs settled for good or deleted (survives the browser storage). */
const DONE_FILE = "runs_done.json";
/** Runs the user deleted: never resumed. */
const LS_DELETED = "hq.deletedRuns";
const TILE_FILE = /^tile_p\d+_\d+\.\w+$/;

function loadDeleted(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(LS_DELETED) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export interface RunSequence extends ScanSequence {
  /** Frames of this sequence collected as tiles. */
  got: number;
}

export interface RunMeta {
  id: string;
  /** When GridLab wrote the scan (unix s; = planStamp). */
  startedAt: number;
  /** User label (defaults to date · grid · Z). */
  label?: string;
  nX: number;
  nY: number;
  pitchCount: number;
  zEye?: number;
  expected: number;
  collected: number;
  /** Camera Tool sequences (absent on runs captured before HQ-053). */
  sequences?: RunSequence[];
  /** Frame format of the tiles (".tga" or ".png"); ".png" when absent. */
  tileExt?: string;
  /** A sequence whose recording stopped before its last frame (shown until it is recorded again). */
  incomplete?: { name: string; got: number; count: number } | null;
  finished: boolean;
  error: string | null;
  /** Pyramid present (ortho exported). */
  hasOrtho: boolean;
  /** pyramid.json version (1 = edge tiles stretched in the viewer, recompute). */
  orthoVersion?: number;
  dir: string;
}

export function runLabel(r: RunMeta): string {
  if (r.label) return r.label;
  const d = fmtDate(r.startedAt * 1000);
  return `${d} · ${r.nY}×${r.nX}${r.zEye ? ` · Z ${r.zEye} m` : ""}`;
}

export interface NewRun {
  stamp: number;
  nX: number;
  nY: number;
  zEye: number;
  sequences: ScanSequence[];
  /** Plan text (userdata format), copied as mosaic_plan.lua. */
  plan: string;
}

/** Tiles of sequence q already collected (either frame format). */
function seqGot(q: ScanSequence, nX: number, nY: number, collected: Set<string>): number {
  let got = 0;
  for (let n = 0; n < q.count; n++) {
    if ([".tga", ".png"].some((e) => collected.has(tileNameFor(seqTile(q, n) + 1, nX, nY, e).name))) got++;
  }
  return got;
}

/** Tiles of a run (capture order, 0-based) with no frame collected yet. */
export function missingTiles(run: Pick<RunMeta, "nX" | "nY" | "expected">, collected: Set<string>): number[] {
  const out: number[] = [];
  for (let k = 0; k < run.expected; k++) {
    if (![".tga", ".png"].some((e) => collected.has(tileNameFor(k + 1, run.nX, run.nY, e).name))) out.push(k);
  }
  return out;
}

/** After a run is complete, its recordings are still cleaned up this long, ms. */
const CLEANUP_MS = 5 * 60_000;
/** No new frame in a complete run's recordings for this long: the Camera Tool is done, ms. */
const RECORDING_QUIET_MS = 8000;

class RunsState {
  private cleanupUntil = 0;
  runs = $state<RunMeta[]>([]);
  /** Run waiting for / receiving its Camera Tool frames. */
  live = $state<RunMeta | null>(null);
  /** Called once when the live run has all its tiles (GridLab: restore the game lighting). */
  onFinished: ((run: RunMeta) => void) | null = null;
  /** The Camera Tool finished writing a complete run's recordings (scan lighting off). */
  onRecordingOver: (() => void) | null = null;
  private lightingPending = false;
  private paths: GamePaths | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** Tile names already in the live run folder. */
  private collected = new Set<string>();
  /** Last time a new frame showed up, per sequence name (ms). */
  private lastFrameAt = new Map<string, number>();
  private resumeChecked = false;
  /** Directory sizes already measured (key = what the folder contained), kept across tab changes. */
  readonly sizes = new Map<string, { key: string; bytes: number }>();
  private deleted = loadDeleted();
  /** Runs settled for good (finished, too old or deleted), from DONE_FILE. */
  private done = new Set<string>();
  private doneLoaded = false;

  private async loadDone(p: GamePaths): Promise<void> {
    if (this.doneLoaded) return;
    this.doneLoaded = true;
    try {
      const raw = await readText(joinPath(p.exportDir, DONE_FILE));
      for (const id of raw ? (JSON.parse(raw) as string[]) : []) this.done.add(String(id));
    } catch {
      /* missing or unreadable: rebuilt as runs settle */
    }
  }

  private async markDone(ids: string[]): Promise<void> {
    const p = this.paths;
    for (const id of ids) this.done.add(id);
    if (!p) return;
    try {
      await ensureDir(p.exportDir);
      await writeText(joinPath(p.exportDir, DONE_FILE), JSON.stringify([...this.done]));
    } catch (err) {
      console.warn(DONE_FILE, err);
    }
  }

  get runsDir(): string | null {
    return this.paths?.runsDir ?? null;
  }

  start(paths: GamePaths | null): void {
    this.paths = paths;
    this.collected.clear();
    this.lastFrameAt.clear();
    this.live = null;
    this.resumeChecked = false;
    this.doneLoaded = false;
    this.done.clear();
    if (!this.timer) this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.refreshList();
  }

  /**
   * GridLab wrote the Camera Tool paths: the run is created now, with its plan and heightmap, and
   * becomes the live run (an unfinished previous one stays as it is).
   */
  async begin(r: NewRun): Promise<void> {
    const p = this.paths;
    if (!p) return;
    while (this.busy) await new Promise((res) => setTimeout(res, 50));
    const id = String(r.stamp);
    const dir = joinPath(p.runsDir, id);
    await ensureDir(dir);
    await writeText(joinPath(dir, "mosaic_plan.lua"), r.plan);
    const hm = await exportFile(p, "heightmap");
    if (await fileExists(hm)) await copy(hm, joinPath(dir, "heightmap.lua"));
    this.collected.clear();
    this.lastFrameAt.clear();
    this.live = {
      id, startedAt: r.stamp, nX: r.nX, nY: r.nY, pitchCount: 1, zEye: r.zEye, expected: r.nX * r.nY, collected: 0,
      sequences: r.sequences.map((q) => ({ ...q, got: 0 })), incomplete: null, finished: false, error: null,
      hasOrtho: false, dir,
    };
    this.resumeChecked = true;
    await this.saveRunJson(this.live);
    await this.refreshList();
  }

  private async tick(): Promise<void> {
    if (!this.paths || this.busy) return;
    this.busy = true;
    try {
      await this.collect(this.paths);
    } catch (err) {
      console.warn("run collector", err);
    } finally {
      this.busy = false;
    }
  }

  /** After a restart: the latest unfinished, recent run (not deleted nor settled) becomes live again. */
  private async resume(p: GamePaths): Promise<void> {
    if (this.resumeChecked) return;
    this.resumeChecked = true;
    await this.loadDone(p);
    const r = this.runs.find((x) => !x.finished && x.sequences && !this.done.has(x.id) && !this.deleted.has(x.id));
    if (!r) return;
    if (Date.now() / 1000 - r.startedAt > RUN_MAX_AGE_SEC) {
      await this.markDone([r.id]);
      return;
    }
    this.collected = new Set((await listFiles(r.dir, TILE_FILE)).map((f) => f.name));
    this.live = { ...r };
  }

  private async collect(p: GamePaths): Promise<void> {
    await this.resume(p);
    const run = this.live;
    if (!run || !run.sequences) return;
    // Finished: the recordings are still cleaned up for a while (frames the game writes after the
    // last useful one, a recording made again for a missing tile).
    if (run.finished && Date.now() > this.cleanupUntil) {
      this.recordingOver();
      return;
    }
    const names = run.sequences.map((q) => q.name);
    let dirs: { name: string; isDirectory: boolean }[] = [];
    try {
      dirs = await readDir(p.recordingsDir);
    } catch {
      return; // no recording yet
    }
    // Recordings of this run's paths started after it was written, oldest first: a sequence
    // recorded again fills what the previous attempt missed.
    const recs: { dir: string; name: string; atMs: number }[] = [];
    for (const d of dirs) {
      const rec = d.isDirectory ? parseRecordingDir(d.name, names) : null;
      if (rec && rec.atMs >= run.startedAt * 1000 - RECORDING_MARGIN_MS) recs.push({ dir: d.name, ...rec });
    }
    recs.sort((a, b) => a.atMs - b.atMs);
    const now = Date.now();
    let ext = run.tileExt;
    // Is the Camera Tool still writing this run's recordings (newest frame, files in writing)?
    let anyWaiting = false, newest = 0;
    for (const rec of recs) {
      const seq = run.sequences.find((q) => q.name === rec.name)!;
      const path = joinPath(p.recordingsDir, rec.dir);
      const tileOf = (file: string) => {
        const fr = parseFrameName(file, rec.name);
        const slot = fr ? frameSlot(seq, fr.n) : null;
        return fr && slot !== null ? { ext: fr.ext, name: tileNameFor(seqTile(seq, slot) + 1, run.nX, run.nY, fr.ext).name } : null;
      };
      let waiting = false;
      for (const f of await listFiles(path)) {
        newest = Math.max(newest, f.mtimeMs);
        // Still being written (taken or not): the recording is not over, keep its folder for now.
        if (now - f.mtimeMs < MIN_FILE_AGE_MS) {
          waiting = true;
          continue;
        }
        const tile = tileOf(f.name);
        if (!tile || this.collected.has(tile.name)) continue;
        if (!(await this.take(f, joinPath(run.dir, tile.name)))) {
          waiting = true;
          continue;
        }
        ext ??= tile.ext;
        this.lastFrameAt.set(rec.name, now);
      }
      // Everything useful taken: the recording (and any frame past the sequence end) can go.
      if (!waiting) await removeDir(path);
      anyWaiting ||= waiting;
    }
    if (run.finished) {
      // Every tile taken, and the Camera Tool done writing (no frame for RECORDING_QUIET_MS): the
      // scan lighting can go (not before: the tool may still be recording the path's end).
      if (!anyWaiting && now - newest > RECORDING_QUIET_MS) this.recordingOver();
      return;
    }
    const sequences = run.sequences.map((q) => ({ ...q, got: seqGot(q, run.nX, run.nY, this.collected) }));
    const collected = sequences.reduce((s, q) => s + q.got, 0);
    const finished = collected >= run.expected;
    // A started sequence that stopped short (no new frame for STALL_MS): shown until recorded again.
    const stalled = sequences.find((q) => q.got > 0 && q.got < q.count && now - (this.lastFrameAt.get(q.name) ?? 0) > STALL_MS);
    const meta: RunMeta = {
      ...run, sequences, collected, tileExt: ext, finished,
      incomplete: !finished && stalled ? { name: stalled.name, got: stalled.got, count: stalled.count } : null,
    };
    if (JSON.stringify(meta) === JSON.stringify(run)) return;
    this.live = meta;
    await this.saveRunJson(meta);
    if (finished) {
      this.cleanupUntil = Date.now() + CLEANUP_MS;
      this.lightingPending = true;
      await this.markDone([meta.id]);
      this.onFinished?.(meta);
      await this.refreshList();
      return;
    }
    const at = this.runs.findIndex((r) => r.id === meta.id);
    if (at >= 0) this.runs = this.runs.map((r, i) => (i === at ? { ...r, ...meta, hasOrtho: r.hasOrtho, orthoVersion: r.orthoVersion } : r));
    else await this.refreshList();
  }

  /** The recording of a complete run is over: tell (once) that the scan lighting can be restored. */
  private recordingOver(): void {
    if (!this.lightingPending) return;
    this.lightingPending = false;
    this.onRecordingOver?.();
  }

  /** Tiles of the live run (capture order, 0-based) not collected yet. */
  missing(): number[] {
    return this.live ? missingTiles(this.live, this.collected) : [];
  }

  /** A catch-up path was written for the live run: its sequence joins the run (replacing an older one). */
  async addSequence(seq: ScanSequence): Promise<void> {
    const run = this.live;
    if (!run || run.finished) return;
    const sequences = [...(run.sequences ?? []).filter((q) => q.name !== seq.name), { ...seq, got: 0 }];
    this.lastFrameAt.delete(seq.name);
    this.live = { ...run, sequences, incomplete: null };
    await this.saveRunJson(this.live);
  }

  /** Copy a frame into the run, verify it, then remove the original. @return true when taken */
  private async take(f: DirFile, dest: string): Promise<boolean> {
    await copy(f.path, dest);
    const st = await fileStat(dest);
    if (!st || st.size !== f.size) return false; // retried next tick
    this.collected.add(baseName(dest));
    await removeFile(f.path);
    return true;
  }

  private async saveRunJson(meta: RunMeta): Promise<void> {
    const path = joinPath(meta.dir, "run.json");
    const old = await readText(path);
    let label: string | undefined;
    try {
      label = old ? (JSON.parse(old) as RunMeta).label : undefined;
    } catch {
      label = undefined;
    }
    const { dir: _dir, hasOrtho: _h, ...stored } = meta;
    await writeText(path, JSON.stringify({ ...stored, label }, null, 1));
  }

  async setLabel(run: RunMeta, label: string): Promise<void> {
    const path = joinPath(run.dir, "run.json");
    const raw = await readText(path);
    if (!raw) return;
    const data = JSON.parse(raw);
    data.label = label.trim() || undefined;
    await writeText(path, JSON.stringify(data, null, 1));
    await this.refreshList();
  }

  /** Total size (bytes) of a run folder, tiles + pyramid + ortho. */
  async dirSize(run: RunMeta): Promise<number> {
    const walk = async (dir: string): Promise<number> => {
      let total = 0;
      let entries: { name: string; isDirectory: boolean; isFile: boolean }[] = [];
      try {
        entries = await readDir(dir);
      } catch {
        return 0;
      }
      for (const e of entries) {
        const path = joinPath(dir, e.name);
        if (e.isDirectory) total += await walk(path);
        else if (e.isFile) total += (await fileStat(path))?.size ?? 0;
      }
      return total;
    };
    return walk(run.dir);
  }

  /**
   * Delete run folders (callers must not pass the live capture or a run being exported).
   * The ids are remembered first, so the collector never resumes them.
   * @return ids whose folder could not be fully removed (files locked by another program).
   */
  async deleteRuns(ids: string[]): Promise<string[]> {
    for (const id of ids) this.deleted.add(id);
    try {
      localStorage.setItem(LS_DELETED, JSON.stringify([...this.deleted]));
    } catch {
      /* storage unavailable: still skipped for this session (and remembered on disk below) */
    }
    await this.markDone(ids);
    // Let a collector tick in progress finish before removing what it may be writing.
    while (this.busy) await new Promise((r) => setTimeout(r, 50));
    const failed: string[] = [];
    for (const id of ids) {
      const run = this.runs.find((r) => r.id === id);
      if (run && !(await removeDir(run.dir))) failed.push(id);
      if (this.live?.id === id) {
        this.collected.clear();
        this.live = null;
      }
    }
    await this.refreshList();
    return failed;
  }

  async refreshList(): Promise<void> {
    const p = this.paths;
    if (!p) {
      this.runs = [];
      return;
    }
    let entries: { name: string; isDirectory: boolean }[] = [];
    try {
      entries = await readDir(p.runsDir);
    } catch {
      this.runs = [];
      return;
    }
    const out: RunMeta[] = [];
    for (const e of entries) {
      if (!e.isDirectory) continue;
      const dir = joinPath(p.runsDir, e.name);
      const raw = await readText(joinPath(dir, "run.json"));
      if (!raw) continue;
      try {
        const meta = JSON.parse(raw) as RunMeta;
        meta.dir = dir;
        meta.id = baseName(dir);
        const pyr = await readText(joinPath(dir, "pyramid", "pyramid.json"));
        meta.hasOrtho = !!pyr;
        meta.orthoVersion = pyr ? (JSON.parse(pyr).version as number) : undefined;
        out.push(meta);
      } catch {
        /* not a run */
      }
    }
    this.runs = out.sort((a, b) => b.startedAt - a.startedAt);
    const live = this.live;
    if (live) {
      const i = this.runs.findIndex((r) => r.id === live.id);
      if (i >= 0) {
        const disk = this.runs[i]!;
        this.runs[i] = {
          ...disk, collected: live.collected, finished: live.finished, sequences: live.sequences,
          incomplete: live.incomplete, tileExt: live.tileExt, error: live.error,
        };
      }
    }
  }
}

export const runs = new RunsState();
