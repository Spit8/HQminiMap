import { describe, expect, it } from "vitest";
import { i18n, tRich } from "../src/lib/i18n/index.svelte";

describe("in-game steps in bold", () => {
  it("puts the values and the quoted UI names in bold", () => {
    i18n.set("fr");
    const parts = tRich("grid.record.settings", { size: "3840 × 2160", fps: "30 FPS" });
    expect(parts.filter((p) => p.bold).map((p) => p.text)).toEqual(["3840 × 2160", "30 FPS"]);
    expect(parts.map((p) => p.text).join("")).toBe("Sortie 3840 × 2160, 30 FPS (réglage par défaut de l'outil), PNG ou TGA.");
    const open = tRich("grid.record.open");
    expect(open.filter((p) => p.bold).map((p) => p.text)).toEqual(["« Activer l'outil de caméra avancé »"]);
  });
});
