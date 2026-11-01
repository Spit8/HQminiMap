import { describe, expect, it } from "vitest";
import { capturePlanPath, gamePaths, legacyExportFile, sharedFile } from "../src/lib/platform/paths";

describe("game paths", () => {
  const p = gamePaths("C:/UD");
  const norm = (s: string) => s.replace(/\\/g, "/");

  it("shares every mod file through towns_industries/hqminimap_* (game build 40423)", () => {
    expect(norm(sharedFile(p, "live_request"))).toBe("C:/UD/towns_industries/hqminimap_live_request.lua");
    expect(norm(capturePlanPath(p))).toBe("C:/UD/towns_industries/hqminimap_capture_plan.lua");
  });

  it("keeps the app's own files and the pre-1.0.1 exports in <UD>/hqminimap", () => {
    expect(norm(p.runsDir)).toBe("C:/UD/hqminimap/runs");
    expect(norm(legacyExportFile(p, "map"))).toBe("C:/UD/hqminimap/map.lua");
  });
});
