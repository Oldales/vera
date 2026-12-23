import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const hasEsbuild = existsSync(join(repoRoot, "node_modules", "esbuild"));

function desktopRefs(objName) {
  const dir = join(repoRoot, "vera/desktop");
  const names = new Set();
  const re = new RegExp(`(?<![\\w$.])${objName}\\??\\.([A-Za-z_$][\\w$]*)`, "g");
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".js")) continue;
    const src = read(`vera/desktop/${file}`);
    for (const m of src.matchAll(re)) names.add(m[1]);
  }
  return [...names].sort();
}

describe("Desktop search & mood surface in target-transformed code", {
  skip: !hasEsbuild && "node_modules/esbuild not installed",
}, () => {
  test("every veraSearch.* and veraMood.* method used by vera/desktop/*.js survives __VERA_TARGET__ === 'desktop'", async () => {
    const req = createRequire(import.meta.url);
    const esbuild = req(join(repoRoot, "node_modules", "esbuild"));

    const searchSrc = read("vera/search/index.js");
    const transformed = await esbuild.transform(searchSrc, {
      loader: "js",
      define: { __VERA_TARGET__: '"desktop"' },
      minifySyntax: true,
      minifyWhitespace: false,
      minifyIdentifiers: false,
      target: "es2022",
    });

    const wantedSearch = desktopRefs("veraSearch");
    assert.ok(wantedSearch.length >= 6, "expected desktop to reference veraSearch methods");
    for (const name of wantedSearch) {
      const hasMethod = new RegExp(`\\b${name}\\s*\\(`).test(transformed.code)
        || new RegExp(`\\b${name}\\s*:`).test(transformed.code);
      assert.equal(hasMethod, true, `desktop-transformed vera/search/index.js is missing veraSearch.${name}`);
    }

    const moodSources = [
      read("vera/reco/moods.js"),
      read("vera/reco/moods/state.js"),
      read("vera/reco/moods/catalog.js"),
    ].join("\n");
    const wantedMood = desktopRefs("veraMood");
    assert.ok(wantedMood.length >= 2, "expected desktop to reference veraMood properties");
    for (const name of wantedMood) {
      const hasProp = new RegExp(`\\b${name}\\s*(?:\\(|:)`).test(moodSources);
      assert.equal(hasProp, true, `vera/reco/moods*.js is missing veraMood.${name}`);
    }
  });
});

describe("No raw viewer .kids reads outside shared helpers in vera/reco", () => {
  test("vera/reco modules check kids via host.viewer.isKids() / viewerIsRestricted(), not raw cur.kids", () => {
    const recoRoot = join(repoRoot, "vera/reco");
    const files = [];
    const walk = (dir, prefix = "") => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(join(dir, entry.name), rel);
        else if (entry.name.endsWith(".js")) files.push(rel);
      }
    };
    walk(recoRoot);

    // Only shared helper definitions (and fallback bodies inside them) may inspect viewer.kids directly.
    const allowedFiles = new Set(["host.js"]);
    const rawViewerKidsRe = /\b(?:cur|curViewer|owner|viewer|current|viewers\.current\(\))\.kids\b/;
    const allowedLineHints = [
      /host\.viewer\.kidsAge\(\)\s*\|\|/, // moods/state.js fallback
      /Number\.isFinite\(maxAge\)\s*&&\s*maxAge\s*>\s*0/, // fallback inside isKids/isKidsViewer
    ];

    const violations = [];
    for (const rel of files) {
      if (allowedFiles.has(rel)) continue;
      const lines = read(`vera/reco/${rel}`).split("\n");
      lines.forEach((line, idx) => {
        if (!rawViewerKidsRe.test(line)) return;
        if (allowedLineHints.some((re) => re.test(line))) return;
        violations.push(`vera/reco/${rel}:${idx + 1}: ${line.trim()}`);
      });
    }
    assert.deepEqual(violations, [], `raw viewer .kids reads bypass maxAge-only restriction:\n${violations.join("\n")}`);
  });
});
