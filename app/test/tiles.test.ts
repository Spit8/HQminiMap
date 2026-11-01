import { describe, expect, it } from "vitest";
import { parseFrameName, parseRecordingDir, parseTileName, tileNameFor } from "../src/lib/core/tiles";

/** Reference naming (miniMapper watch-screenshots.ps1): display order, row-major in Tile Lab. */
function psName(n: number, nX: number, nY: number): string {
  const per = nX * nY;
  const pitch = Math.floor((n - 1) / per) + 1;
  const local = ((n - 1) % per) + 1;
  const i = local - 1;
  const ix = i % nX;
  const iy = Math.floor(i / nX);
  const seq = (nX - 1 - ix) * nY + (nY - 1 - iy) + 1;
  return `tile_p${String(pitch).padStart(2, "0")}_${String(seq).padStart(3, "0")}.png`;
}

describe("tile naming", () => {
  it("matches the reference watcher on 12x5 and 8x4", () => {
    for (const [nX, nY] of [[12, 5], [8, 4], [1, 1], [3, 7]]) {
      const names = new Set<string>();
      for (let n = 1; n <= nX * nY; n++) {
        const t = tileNameFor(n, nX, nY);
        expect(t.name).toBe(psName(n, nX, nY));
        names.add(t.name);
      }
      expect(names.size).toBe(nX * nY);
    }
  });
  it("first shot (ix=0, iy=0 = largest X and Y) is the last display seq", () => {
    expect(tileNameFor(1, 12, 5).seq).toBe(60);
    expect(tileNameFor(60, 12, 5).seq).toBe(1);
    expect(parseTileName("tile_p01_042.png")).toEqual({ pitchIdx: 1, seq: 42 });
    expect(tileNameFor(1, 2, 2, ".TGA").name).toBe("tile_p01_004.tga");
  });
});

describe("Camera Tool recordings", () => {
  const names = ["hqminimap_scan", "hqminimap_scan_1", "hqminimap_scan_2"];

  it("recognises this scan's recording folders and their start time", () => {
    const r = parseRecordingDir("hqminimap_scan_20261101_160634", names)!;
    expect(r.name).toBe("hqminimap_scan");
    expect(r.atMs).toBe(new Date(2026, 10, 1, 16, 6, 34).getTime());
    expect(parseRecordingDir("hqminimap_scan_2_20261101_160634", names)!.name).toBe("hqminimap_scan_2");
    // The player's own recordings and other folders are not ours.
    expect(parseRecordingDir("mytest_20261101_160123", names)).toBeNull();
    expect(parseRecordingDir("hqminimap_scan", names)).toBeNull();
  });

  it("reads the frame number of a recording's files (TGA or PNG)", () => {
    expect(parseFrameName("hqminimap_scan_img-0.tga", "hqminimap_scan")).toEqual({ n: 0, ext: ".tga" });
    expect(parseFrameName("hqminimap_scan_img-17.PNG", "hqminimap_scan")).toEqual({ n: 17, ext: ".png" });
    // hqminimap_scan_1 frames are not hqminimap_scan frames.
    expect(parseFrameName("hqminimap_scan_1_img-3.tga", "hqminimap_scan")).toBeNull();
    expect(parseFrameName("hqminimap_scan_1_img-3.tga", "hqminimap_scan_1")).toEqual({ n: 3, ext: ".tga" });
    expect(parseFrameName("hqminimap_scan_img-3.jpg", "hqminimap_scan")).toBeNull();
  });
});
