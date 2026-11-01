/**
 * Camera Tool frame → tile naming (HQ-053). The game records each scan path into
 * <UD>/recordings/<name>_<YYYYMMDD_HHMMSS>/<name>_img-N.<tga|png>; frame N of sequence `name` is tile
 * first + N + 1 in capture order (cutscene segments: iy outer, ix inner). Tiles are named
 * tile_pPP_SSS.<ext> with SSS the display order Tile Lab lays out row-major.
 */
import { seqOf } from "./geometry";

/** A frame younger than this may still be written by the game: wait, ms. */
export const MIN_FILE_AGE_MS = 700;

export interface TileName {
  pitchIdx: number;
  seq: number;
  ix: number;
  iy: number;
  name: string;
}

/** Name of the n-th tile (1-based, capture order) of a run on an nX×nY lattice. */
export function tileNameFor(n: number, nX: number, nY: number, ext = ".png"): TileName {
  const perPitch = nX * nY;
  const pitchIdx = Math.floor((n - 1) / perPitch) + 1;
  const i = (n - 1) % perPitch;
  const ix = i % nX;
  const iy = Math.floor(i / nX);
  const seq = seqOf(nX, nY, ix, iy);
  const name = `tile_p${String(pitchIdx).padStart(2, "0")}_${String(seq).padStart(3, "0")}${ext.toLowerCase()}`;
  return { pitchIdx, seq, ix, iy, name };
}

/** Parse tile_pPP_SSS → { pitchIdx, seq } (TileLab import). */
export function parseTileName(name: string): { pitchIdx: number; seq: number } | null {
  const m = name.match(/^tile_p(\d+)_(\d+)\.\w+$/i);
  return m ? { pitchIdx: +m[1], seq: +m[2] } : null;
}

/**
 * Camera Tool recording folder `<name>_<YYYYMMDD_HHMMSS>` of one of `names` → its sequence name and
 * its start (local wall time, ms). Null for any other folder (the player's own recordings).
 */
export function parseRecordingDir(dir: string, names: string[]): { name: string; atMs: number } | null {
  const m = dir.match(/^(.+)_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/);
  if (!m || !names.includes(m[1]!)) return null;
  return { name: m[1]!, atMs: new Date(+m[2]!, +m[3]! - 1, +m[4]!, +m[5]!, +m[6]!, +m[7]!).getTime() };
}

/** Frame file `<name>_img-N.<tga|png>` of the recording `name` → N and its extension, else null. */
export function parseFrameName(file: string, name: string): { n: number; ext: string } | null {
  if (!file.startsWith(`${name}_img-`)) return null;
  const m = file.slice(name.length).match(/^_img-(\d+)(\.(?:tga|png))$/i);
  return m ? { n: +m[1]!, ext: m[2]!.toLowerCase() } : null;
}
