// Writes a capture plan (userdata format) and its Camera Tool paths from the synthetic fixture:
//   npx tsx test/tools/write_capture_plan.mts <plan.lua> [<keyframes dir>]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { computeMosaic, DEFAULT_CONFIG } from "../../src/lib/core/geometry";
import { parseHeightmap } from "../../src/lib/core/lua";
import { modFiles } from "../../src/lib/core/modwriter";
const hm = parseHeightmap(readFileSync("test/fixtures/synthetic/heightmap.lua", "utf8"))!;
const mo = computeMosaic({ ...DEFAULT_CONFIG, Z_EYE: 3000, FOV_V_DEG: 10, GRID_NX: 3, GRID_NY: 2 }, hm);
const files = modFiles(mo, hm, 1_800_000_000);
writeFileSync(process.argv[2], files.plan);
if (process.argv[3]) for (const k of files.keyframes) writeFileSync(join(process.argv[3], `${k.name}.lua`), k.text);
console.log("OK", process.argv[2], `${mo.config.GRID_NX}x${mo.config.GRID_NY}`, files.keyframes.map((k) => k.name).join(", "));
