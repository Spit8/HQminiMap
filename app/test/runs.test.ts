import { beforeEach, describe, expect, it, vi } from "vitest";

/** In-memory file system: path → { size, mtimeMs, text }; folders are implied by their files. */
const fs = new Map<string, { size: number; mtimeMs: number; text: string }>();
const norm = (p: string) => p.replace(/\\/g, "/");
const childrenOf = (dir: string) => {
  const d = norm(dir).replace(/\/$/, "") + "/";
  const files: string[] = [], dirs = new Set<string>();
  for (const p of fs.keys()) {
    if (!p.startsWith(d)) continue;
    const rest = p.slice(d.length);
    if (rest.includes("/")) dirs.add(rest.split("/")[0]!);
    else files.push(rest);
  }
  return { files, dirs: [...dirs] };
};

vi.mock("$lib/platform/fsx", () => ({
  joinPath: (...parts: string[]) => parts.join("/"),
  baseName: (p: string) => norm(p).split("/").pop()!,
  ensureDir: async () => {},
  fileExists: async (p: string) => fs.has(norm(p)) || childrenOf(p).files.length > 0 || childrenOf(p).dirs.length > 0,
  fileStat: async (p: string) => fs.get(norm(p)) ?? null,
  readText: async (p: string) => fs.get(norm(p))?.text ?? null,
  writeText: async (p: string, text: string) => void fs.set(norm(p), { size: text.length, mtimeMs: Date.now(), text }),
  copy: async (a: string, b: string) => void fs.set(norm(b), { ...fs.get(norm(a))! }),
  removeFile: async (p: string) => void fs.delete(norm(p)),
  removeDir: async (p: string) => {
    for (const k of [...fs.keys()]) if (k.startsWith(norm(p) + "/")) fs.delete(k);
    return true;
  },
  listFiles: async (dir: string, filter?: RegExp) =>
    childrenOf(dir).files.filter((n) => !filter || filter.test(n)).map((name) => {
      const path = `${norm(dir)}/${name}`;
      return { name, path, ...fs.get(path)! };
    }),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readDir: async (dir: string) => {
    const c = childrenOf(dir);
    if (!c.files.length && !c.dirs.length) throw new Error("no such folder");
    return [...c.dirs.map((name) => ({ name, isDirectory: true, isFile: false })),
      ...c.files.map((name) => ({ name, isDirectory: false, isFile: true }))];
  },
}));
vi.mock("$lib/i18n/index.svelte", () => ({ fmtDate: () => "date" }));

const { runs } = await import("../src/lib/state/runs.svelte");
const { gamePaths } = await import("../src/lib/platform/paths");

const p = gamePaths("C:/UD");
const old = Date.now() - 5000;
const frame = (dir: string, name: string, n: number, ext = "tga") =>
  fs.set(`C:/UD/recordings/${dir}/${name}_img-${n}.${ext}`, { size: 10 + n, mtimeMs: old, text: `frame ${n}` });
const stampDir = (name: string, atMs: number) => {
  const d = new Date(atMs), z = (v: number) => String(v).padStart(2, "0");
  return `${name}_${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
};
const tick = () => (runs as unknown as { collect(p: unknown): Promise<void> }).collect(p);

describe("run collector (Camera Tool recordings)", () => {
  beforeEach(() => {
    fs.clear();
    runs.start(p);
  });

  it("turns frame N of each sequence into tile first + N + 1, removes the recording, finishes the run", async () => {
    const stamp = Math.floor(Date.now() / 1000) - 10;
    // 2×2 grid split in two sequences of 2 frames.
    await runs.begin({
      stamp, nX: 2, nY: 2, zEye: 3000, plan: "function data()\nM.planStamp = 1\nreturn M\nend\n",
      sequences: [{ name: "hqminimap_scan_1", first: 0, count: 2 }, { name: "hqminimap_scan_2", first: 2, count: 2 }],
    });
    let finished = 0;
    runs.onFinished = () => finished++;
    const d1 = stampDir("hqminimap_scan_1", stamp * 1000 + 5000);
    frame(d1, "hqminimap_scan_1", 0);
    frame(d1, "hqminimap_scan_1", 1);
    frame(d1, "hqminimap_scan_1", 2); // past the sequence end: ignored, removed with the folder
    // The player's own recording and an older recording of the same name are never touched.
    frame("mytest_20261101_160123", "mytest", 0);
    frame(stampDir("hqminimap_scan_2", stamp * 1000 - 3600_000), "hqminimap_scan_2", 0);
    await tick();
    expect(runs.live?.collected).toBe(2);
    expect(runs.live?.sequences?.map((q) => q.got)).toEqual([2, 0]);
    expect(runs.live?.tileExt).toBe(".tga");
    // Capture order 1, 2 = (ix 0, iy 0), (ix 1, iy 0) → display seq 4, 2.
    const dir = runs.live!.dir;
    expect(fs.get(`${dir}/tile_p01_004.tga`)?.text).toBe("frame 0");
    expect(fs.get(`${dir}/tile_p01_002.tga`)?.text).toBe("frame 1");
    expect([...fs.keys()].some((k) => k.includes(d1))).toBe(false);
    expect(fs.has("C:/UD/recordings/mytest_20261101_160123/mytest_img-0.tga")).toBe(true);
    expect(finished).toBe(0);

    const d2 = stampDir("hqminimap_scan_2", stamp * 1000 + 9000);
    frame(d2, "hqminimap_scan_2", 0);
    frame(d2, "hqminimap_scan_2", 1);
    await tick();
    expect(runs.live?.collected).toBe(4);
    expect(runs.live?.finished).toBe(true);
    expect(finished).toBe(1);
    expect(fs.get(`${dir}/tile_p01_003.tga`)?.text).toBe("frame 0");
    expect(fs.get(`${dir}/tile_p01_001.tga`)?.text).toBe("frame 1");
    expect(JSON.parse(fs.get(`${dir}/run.json`)!.text).finished).toBe(true);
  });

  it("waits for frames still being written", async () => {
    const stamp = Math.floor(Date.now() / 1000) - 10;
    await runs.begin({ stamp, nX: 2, nY: 1, zEye: 3000, plan: "x", sequences: [{ name: "hqminimap_scan", first: 0, count: 2 }] });
    const d = stampDir("hqminimap_scan", stamp * 1000 + 2000);
    frame(d, "hqminimap_scan", 0, "png");
    fs.set(`C:/UD/recordings/${d}/hqminimap_scan_img-1.png`, { size: 5, mtimeMs: Date.now(), text: "fresh" });
    await tick();
    expect(runs.live?.collected).toBe(1);
    expect(runs.live?.tileExt).toBe(".png");
    // The folder stays until its last useful frame is taken.
    expect(fs.has(`C:/UD/recordings/${d}/hqminimap_scan_img-1.png`)).toBe(true);
  });
});
