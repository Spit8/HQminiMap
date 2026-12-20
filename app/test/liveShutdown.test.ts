import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseUserdata } from "../src/lib/core/luadata";
import { gamePaths } from "../src/lib/platform/paths";

// The request file written for the mod, captured instead of written to disk.
const writes: { path: string; text: string }[] = [];
let closeHandler: (() => Promise<void>) | null = null;
let slowWrite = false;

vi.mock("../src/lib/platform/fsx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/platform/fsx")>()),
  ensureDir: async () => {},
  fileStat: async () => null,
  readText: async () => null,
  removeFile: async () => {},
  writeText: async (path: string, text: string) => {
    if (slowWrite) await new Promise(() => {}); // a write that never ends
    writes.push({ path, text });
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: () => Promise<void>) => {
      closeHandler = handler;
      return () => {};
    },
  }),
}));

const request = () => parseUserdata(writes.at(-1)!.text) as Record<string, unknown>;

describe("app closing", () => {
  beforeEach(() => {
    writes.length = 0;
    closeHandler = null;
    slowWrite = false;
    vi.resetModules();
  });

  async function started() {
    const { live } = await import("../src/lib/state/live.svelte");
    live.start(gamePaths("C:/UD"));
    await new Promise((r) => setTimeout(r, 0));
    return live;
  }

  it("asks the mod to stop exporting, with no command left", async () => {
    const live = await started();
    expect(closeHandler).not.toBeNull();
    expect(request().enabled).toBe(true);
    await closeHandler!();
    expect(writes.at(-1)!.path).toMatch(/hqminimap_live_request\.lua$/);
    expect(request().enabled).toBe(false);
    expect(request()).not.toHaveProperty("cmd");
    // The saved setting is untouched: the next start of the app turns the live data on again.
    expect(live.settings.enabled).toBe(true);
  });

  it("a later write (frame rate, settings) does not turn it back on", async () => {
    const live = await started();
    await closeHandler!();
    live.setSettings({ enabled: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(request().enabled).toBe(false);
  });

  it("does not keep the window open when the write never ends", async () => {
    const live = await started();
    vi.useFakeTimers();
    try {
      slowWrite = true;
      const closing = live.shutdown();
      await vi.advanceTimersByTimeAsync(1600);
      await expect(closing).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
