/**
 * Seam check of a capture run (HQ-054): how far apart two neighbouring tiles put the same ground
 * point at their seam, once projected like the ortho does (pinhole + heightmap, core/ortho.ts). A
 * residual of r px at a seam is a break of r px in the ortho there. Used by test/tools/seam-check.mts.
 */
import { heightAt } from "./geometry";
import type { Heightmap, PlanInfo } from "./lua";

export interface Gray { w: number; h: number; g: Float32Array }

export function toGray(data: ArrayLike<number>, w: number, h: number, ch = 4): Gray {
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = data[i * ch]! * 0.3 + data[i * ch + 1]! * 0.59 + data[i * ch + 2]! * 0.11;
  return { w, h, g };
}

/**
 * Best offset (du, dv) such that b(ub + du + x, vb + dv + y) ≈ a(ua + x, va + y) over a bw×bh block
 * centred on (ua, va), searched ±`search` px. Seams have little overlap (a few % of a frame): only
 * the block pixels inside both images count (at least half of them). Null if flat or too few pixels.
 */
export function matchBlock(a: Gray, ua: number, va: number, b: Gray, ub: number, vb: number, bw: number, bh: number, search: number) {
  const ax = Math.round(ua) - (bw >> 1), ay = Math.round(va) - (bh >> 1);
  const bx = Math.round(ub) - (bw >> 1), by = Math.round(vb) - (bh >> 1);
  const inA = (x: number, y: number) => ax + x >= 0 && ay + y >= 0 && ax + x < a.w && ay + y < a.h;
  let mean = 0, n = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (inA(x, y)) { mean += a.g[(ay + y) * a.w + ax + x]!; n++; }
  if (n < (bw * bh) / 2) return null;
  mean /= n;
  let varA = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (inA(x, y)) varA += (a.g[(ay + y) * a.w + ax + x]! - mean) ** 2;
  if (Math.sqrt(varA / n) < 6) return null; // flat: no reliable match
  let best = { du: 0, dv: 0, e: Infinity };
  for (let dv = -search; dv <= search; dv++) for (let du = -search; du <= search; du++) {
    let e = 0, m = 0;
    for (let y = 0; y < bh; y++) {
      const yb = by + dv + y;
      if (yb < 0 || yb >= b.h) continue;
      for (let x = 0; x < bw; x++) {
        const xb = bx + du + x;
        if (xb < 0 || xb >= b.w || !inA(x, y)) continue;
        e += Math.abs(a.g[(ay + y) * a.w + ax + x]! - b.g[yb * b.w + xb]!);
        m++;
      }
    }
    if (m >= (bw * bh) / 2 && e / m < best.e) best = { du, dv, e: e / m };
  }
  if (!Number.isFinite(best.e)) return null;
  return { du: best.du + (Math.round(ub) - ub) - (Math.round(ua) - ua), dv: best.dv + (Math.round(vb) - vb) - (Math.round(va) - va), e: best.e };
}

export interface Sample { seam: string; X: number; Y: number; z: number; water: boolean; du: number; dv: number }

/** Samples every `step` m along every seam; blocks are `long` px along the seam, `short` across it. */
export function checkSeams(plan: PlanInfo, hm: Heightmap, tile: (ix: number, iy: number) => Gray, step = 50, long = 96, short = 12, search = 10): Sample[] {
  const fy = plan.screenH / 2 / Math.tan((plan.fovV * Math.PI) / 180 / 2), fx = fy / plan.pixelAspect;
  const W = plan.screenW, H = plan.screenH;
  const xs = [...Array(plan.nX).keys()].map((i) => plan.centers[i]!.x);
  const ys = [...Array(plan.nY).keys()].map((j) => plan.centers[j * plan.nX]!.y);
  const proj = (ix: number, iy: number, X: number, Y: number, d: number) =>
    [W / 2 + (fx * (Y - ys[iy]!)) / d, H / 2 + (fy * (X - xs[ix]!)) / d] as const;
  const isWater = (X: number, Y: number) => {
    if (!hm.water) return false;
    const i = Math.floor((X - hm.minX) / hm.cellX), j = Math.floor((Y - hm.minY) / hm.cellY);
    return i >= 0 && j >= 0 && i < hm.n && j < hm.n && hm.water[j * hm.n + i] === 1;
  };
  const out: Sample[] = [];
  // X seams run along screen u (world Y), Y seams along screen v (world X).
  const sample = (seam: string, a: [number, number], b: [number, number], X: number, Y: number, alongU: boolean) => {
    const z = heightAt(hm, X, Y), d = plan.zEye - z;
    const [ua, va] = proj(a[0], a[1], X, Y, d), [ub, vb] = proj(b[0], b[1], X, Y, d);
    const m = matchBlock(tile(a[0], a[1]), ua, va, tile(b[0], b[1]), ub, vb, alongU ? long : short, alongU ? short : long, search);
    if (m) out.push({ seam, X, Y, z, water: isWater(X, Y), du: m.du, dv: m.dv });
  };
  const span = (list: number[], k: number) => [
    k > 0 ? (list[k - 1]! + list[k]!) / 2 : list[k]! - Math.abs(list[1]! - list[0]!) / 2,
    k < list.length - 1 ? (list[k]! + list[k + 1]!) / 2 : list[k]! + Math.abs(list[1]! - list[0]!) / 2,
  ].sort((p, q) => p - q) as [number, number];
  // Seams across X (between rows ix / ix+1), sampled along Y inside each column iy.
  for (let ix = 0; ix + 1 < plan.nX; ix++) {
    const X = (xs[ix]! + xs[ix + 1]!) / 2;
    for (let iy = 0; iy < plan.nY; iy++) {
      const [y0, y1] = plan.nY > 1 ? span(ys, iy) : [ys[0]! - 1e4, ys[0]! + 1e4];
      for (let Y = y0 + step / 2; Y < y1; Y += step) sample(`X${ix}|${ix + 1} col${iy}`, [ix, iy], [ix + 1, iy], X, Y, true);
    }
  }
  // Seams across Y (between columns iy / iy+1), sampled along X inside each row ix.
  for (let iy = 0; iy + 1 < plan.nY; iy++) {
    const Y = (ys[iy]! + ys[iy + 1]!) / 2;
    for (let ix = 0; ix < plan.nX; ix++) {
      const [x0, x1] = plan.nX > 1 ? span(xs, ix) : [xs[0]! - 1e4, xs[0]! + 1e4];
      for (let X = x0 + step / 2; X < x1; X += step) sample(`Y${iy}|${iy + 1} row${ix}`, [ix, iy], [ix, iy + 1], X, Y, false);
    }
  }
  return out;
}

