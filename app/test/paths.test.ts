import { describe, expect, it } from "vitest";
import { capturePlanPath, gamePaths, keyframesFile, legacyExportFile, legacyScanFiles, sharedFile } from "../src/lib/platform/paths";

describe("game paths", () => {
  const p = gamePaths("C:/UD", "C:/UD/staging_area/hqminimap");
  const norm = (s: string) => s.replace(/\\/g, "/");

  it("shares every mod file through towns_industries/hqminimap_* (game build 40423)", () => {
    expect(norm(sharedFile(p, "live_request"))).toBe("C:/UD/towns_industries/hqminimap_live_request.lua");
  });

  it("writes the scan for the game's Camera Tool and reads its recordings (HQ-053)", () => {
    expect(norm(keyframesFile(p, "hqminimap_scan"))).toBe("C:/UD/keyframes/hqminimap_scan.lua");
    expect(norm(p.recordingsDir)).toBe("C:/UD/recordings");
    expect(norm(capturePlanPath(p))).toBe("C:/UD/hqminimap/capture_plan.lua");
    expect(legacyScanFiles(p).map(norm)).toContain("C:/UD/staging_area/hqminimap/content/hqminimap/cutscenes/mosaic_run_p01.lua");
  });

  it("keeps the app's own files and the pre-1.0.1 exports in <UD>/hqminimap", () => {
    expect(norm(p.runsDir)).toBe("C:/UD/hqminimap/runs");
    expect(norm(legacyExportFile(p, "map"))).toBe("C:/UD/hqminimap/map.lua");
  });
});
