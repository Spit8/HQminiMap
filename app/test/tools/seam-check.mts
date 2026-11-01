// Seam check of a capture run: how far apart two neighbouring tiles put the same ground point at
// their seam, once projected like the ortho does (pinhole + heightmap, core/ortho.ts). A residual
// of r px at a seam is a break of r px in the ortho there.
//   npx tsx test/tools/seam-check.mts <run dir> [step m = 50] [long px = 96] [short px = 12] [search px = 10] [--heightmap <file>]
// For each sample on a seam: the block around the point in tile A is searched in tile B around the
// predicted position; the best match gives the residual (du = screen right ↔ world Y, dv = down ↔ X).
// Flat blocks (sea, uniform fields) are skipped.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseHeightmap, parsePlan } from "../../src/lib/core/lua";
import { checkSeams, toGray, type Gray, type Sample } from "../../src/lib/core/seams";
import { pngSize } from "../../src/lib/core/png";
import { decodeTga } from "../../src/lib/core/tga";
import { tileNameFor } from "../../src/lib/core/tiles";
import { decode } from "fast-png";

const median = (v: number[]) => (v.length ? [...v].sort((p, q) => p - q)[Math.floor(v.length / 2)]! : NaN);

if (process.argv[1]?.endsWith("seam-check.mts")) {
  // --heightmap <file>: measure with another relief than the run's (e.g. a fresh export).
  const hmAt = process.argv.indexOf("--heightmap");
  const hmFile = hmAt > 0 ? process.argv[hmAt + 1]! : null;
  const args = process.argv.slice(2).filter((_, i, a) => a[i] !== "--heightmap" && a[i - 1] !== "--heightmap");
  const dir = args[0]!;
  const step = +(args[1] ?? 50), long = +(args[2] ?? 96), short = +(args[3] ?? 12), search = +(args[4] ?? 10);
  const plan = parsePlan(readFileSync(join(dir, "mosaic_plan.lua"), "utf8"))!;
  const hm = parseHeightmap(readFileSync(hmFile ?? join(dir, "heightmap.lua"), "utf8"))!;
  const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  const ext: string = run.tileExt ?? ".png";
  const cache = new Map<string, Gray>();
  const tile = (ix: number, iy: number): Gray => {
    const key = `${ix},${iy}`;
    let g = cache.get(key);
    if (!g) {
      const bytes = new Uint8Array(readFileSync(join(dir, tileNameFor(iy * plan.nX + ix + 1, plan.nX, plan.nY, ext).name)));
      if (pngSize(bytes)) {
        const p = decode(bytes);
        g = toGray(p.data as Uint8Array, p.width, p.height, p.channels);
      } else {
        const t = decodeTga(bytes);
        g = toGray(t.data, t.width, t.height);
      }
      if (cache.size > 6) cache.delete(cache.keys().next().value!);
      cache.set(key, g);
    }
    return g;
  };
  const s = checkSeams(plan, hm, tile, step, long, short, search);
  const gsd = plan.gsdX;
  const bySeam = new Map<string, Sample[]>();
  for (const x of s) bySeam.set(x.seam, [...(bySeam.get(x.seam) ?? []), x]);
  const mag = (x: Sample) => Math.hypot(x.du, x.dv);
  console.log(`run ${dir}\n${s.length} samples, gsd ${gsd.toFixed(3)} m/px, ${plan.nX}x${plan.nY}, Z ${plan.zEye}`);
  for (const [seam, v] of bySeam) {
    const worst = v.reduce((p, q) => (mag(q) > mag(p) ? q : p));
    console.log(`${seam.padEnd(18)} n=${String(v.length).padStart(3)} median du=${median(v.map((x) => x.du)).toFixed(1)} dv=${median(v.map((x) => x.dv)).toFixed(1)} `
      + `|r| med ${median(v.map(mag)).toFixed(1)} max ${mag(worst).toFixed(1)} px at X=${worst.X.toFixed(0)} Y=${worst.Y.toFixed(0)} z=${worst.z.toFixed(0)}${worst.water ? " water" : ""}`);
  }
  const all = s.map(mag), wet = s.filter((x) => x.water).map(mag), dry = s.filter((x) => !x.water).map(mag);
  console.log(`ALL |r| median ${median(all).toFixed(2)} px (${(median(all) * gsd).toFixed(1)} m), p90 ${[...all].sort((p, q) => p - q)[Math.floor(all.length * 0.9)]?.toFixed(1)} px; `
    + `water ${median(wet).toFixed(2)} (n=${wet.length}), land ${median(dry).toFixed(2)} (n=${dry.length})`);
  // Residual vs ground height: a slope means the heightmap misplaces the ground.
  const zs = s.map((x) => x.z), mz = zs.reduce((p, q) => p + q, 0) / zs.length;
  const corr = (f: (x: Sample) => number) => {
    const v = s.map(f), mv = v.reduce((p, q) => p + q, 0) / v.length;
    let num = 0, a = 0, b = 0;
    s.forEach((x, i) => { num += (x.z - mz) * (v[i]! - mv); a += (x.z - mz) ** 2; b += (v[i]! - mv) ** 2; });
    return num / Math.sqrt(a * b);
  };
  console.log(`correlation with z: du ${corr((x) => x.du).toFixed(2)}, dv ${corr((x) => x.dv).toFixed(2)}, |r| ${corr(mag).toFixed(2)}`);
  // A ground height error Δz (true − heightmap) shifts the point by ±f·off·Δz/d² in each tile, in
  // opposite directions: residual = f·step·Δz/d² across the seam (step = distance between the two
  // tile centres). Implied Δz per sample, then a linear fit Δz = a·z + b over the samples.
  const fy = plan.screenH / 2 / Math.tan((plan.fovV * Math.PI) / 180 / 2), fx = fy / plan.pixelAspect;
  const stepX = Math.abs(plan.centers[0]!.x - plan.centers[1]!.x), stepY = plan.nY > 1 ? Math.abs(plan.centers[0]!.y - plan.centers[plan.nX]!.y) : 0;
  const dz = s.map((x) => {
    const d = plan.zEye - x.z;
    return x.seam.startsWith("X") ? x.dv / ((fy * stepX) / (d * d)) : x.du / ((fx * stepY) / (d * d));
  });
  const n = s.length, sz = s.reduce((p, x) => p + x.z, 0), sd = dz.reduce((p, v) => p + v, 0);
  const szz = s.reduce((p, x) => p + x.z * x.z, 0), szd = s.reduce((p, x, i) => p + x.z * dz[i]!, 0);
  const a = (n * szd - sz * sd) / (n * szz - sz * sz), b = (sd - a * sz) / n;
  console.log(`implied height error Δz (true − heightmap): median ${median(dz).toFixed(1)} m; fit Δz = ${a.toFixed(3)}·z + ${b.toFixed(1)} m`);
  for (const [lo, hi] of [[-10, 5], [5, 50], [50, 120], [120, 250], [250, 2000]]) {
    const v = dz.filter((_, i) => s[i]!.z >= lo && s[i]!.z < hi);
    if (v.length) console.log(`  z ${lo}…${hi} m: Δz median ${median(v).toFixed(1)} m (n=${v.length})`);
  }
}
