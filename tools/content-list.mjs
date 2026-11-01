#!/usr/bin/env node
/**
 * mod/_content.json: the index of the mod's content/ files. When it exists the game reads its file
 * cache from it ("Reading content cache from json") instead of scanning content/, so an unlisted file
 * is invisible to hqminimap::/ paths. Since the Camera Tool scan (HQ-053) the app writes nothing
 * into the mod: every file is the mod's own.
 *
 *   node tools/content-list.mjs            # (re)write mod/_content.json
 *   node tools/content-list.mjs --check    # exit 1 if mod/_content.json is out of date or the mod
 *                                          # calls os / package / io (HQ-063)
 *
 * The mod uses no os, package nor io (as RealMap, which mod.io approved at once): the game's API
 * only, time counted in frames (HQ-063).
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Never shipped: logs, and files older app versions wrote into the mod (cutscene scan). */
const SKIP = (rel) =>
  rel.endsWith(".log") || rel === "hqminimap/mosaic_plan.lua" || rel.startsWith("hqminimap/cutscenes/");

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** _content.json text for a mod folder (same layout as the game's own mods: 4-space JSON). */
export function contentJson(modDir) {
  const content = join(modDir, "content");
  const files = walk(content)
    .map((full) => relative(content, full).split(sep).join("/"))
    .filter((rel) => !SKIP(rel))
    .sort();
  return JSON.stringify({ archives: null, files }, null, 4) + "\n";
}

/** Lines of the mod's Lua that call os, package or io (comments ignored): "file:line: code". */
export function systemCalls(modDir) {
  const content = join(modDir, "content");
  return walk(content)
    .filter((full) => full.endsWith(".lua"))
    .flatMap((full) =>
      readFileSync(full, "utf8").split(/\r?\n/).flatMap((line, i) => {
        const code = line.replace(/--.*$/, "");
        return /(^|[^\w.:])(os|package|io)\s*\.|(^|[^\w.:])(os|package|io)\s*\[/.test(code)
          ? [`${relative(modDir, full).split(sep).join("/")}:${i + 1}: ${line.trim()}`]
          : [];
      }));
}

/** Current _content.json text, line endings normalised (a Windows checkout has CRLF). */
const readIndex = (path) => (existsSync(path) ? readFileSync(path, "utf8").replace(/\r\n/g, "\n") : null);

/** Rewrite <modDir>/_content.json if needed. @return true when the file changed */
export function writeContentJson(modDir) {
  const path = join(modDir, "_content.json");
  const text = contentJson(modDir);
  if (readIndex(path) === text) return false;
  writeFileSync(path, text);
  return true;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const modDir = join(dirname(fileURLToPath(import.meta.url)), "..", "mod");
  if (process.argv.includes("--check")) {
    const path = join(modDir, "_content.json");
    if (readIndex(path) !== contentJson(modDir)) {
      console.error("mod/_content.json is out of date: run node tools/content-list.mjs");
      process.exit(1);
    }
    const calls = systemCalls(modDir);
    if (calls.length) {
      console.error("the mod must not call os / package / io (HQ-063):\n" + calls.join("\n"));
      process.exit(1);
    }
    console.log("mod/_content.json OK, no os / package / io");
  } else {
    console.log(writeContentJson(modDir) ? "mod/_content.json written" : "mod/_content.json unchanged");
  }
}
