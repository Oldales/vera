// The iPhone app's made-up accounts (ios/Tests/Fixtures, ios/Dxbi/Engine/Fixture.swift): nothing real in them, and
// nothing of them in the app people install.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const folder = "ios/Tests/Fixtures";
const files = readdirSync(join(repoRoot, folder));
const GUARD = "#if DEBUG && targetEnvironment(simulator)";

const strings = (value, key = "") =>
  typeof value === "string" ? [[key, value]] : value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => strings(v, Array.isArray(value) ? key : k)) : [];

function* titles(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.type === "string" && typeof value.id === "string" && "poster" in value) yield value;
  for (const inner of Object.values(value)) yield* titles(inner);
}

test("made-up accounts hold no web address, no real title and no picture that isn't drawn", () => {
  assert.ok(files.length > 0);
  for (const file of files) {
    const fixture = JSON.parse(read(`${folder}/${file}`));
    if (fixture.from) assert.ok(existsSync(join(repoRoot, folder, fixture.from)), `${file}: no ${fixture.from}`);
    for (const [key, text] of strings(fixture)) {
      if (key === "transportUrl") assert.match(text, /^https:\/\/[a-z.]+\.invalid\//, `${file}: ${text}`);
      else assert.doesNotMatch(text, /https?:/i, `${file}: ${key}`);
      if (["poster", "background", "logo", "still", "thumbnail", "photo", "image"].includes(key)) assert.match(text, /^(drawn:(poster|wide|logo):.+)?$/, `${file}: ${key}`);
      if (key === "email") assert.match(text, /@example\.com$/);
      // (real IMDb ids are far below these)
      for (const id of text.match(/\btt\d+/g) ?? []) assert.match(id, /^tt999999\d\d$/, `${file}: ${id}`);
    }
    // (a tt title without its own picture would ask the web for one: Models.swift)
    for (const title of titles(fixture)) {
      if (title.id.startsWith("tt")) for (const key of ["poster", "background", "logo"]) assert.ok(title[key], `${file}: ${title.id} has no ${key}`);
    }
  }
});

test("only a debug build for the simulator can open on a made-up account", () => {
  const fixture = read("ios/Dxbi/Engine/Fixture.swift");
  assert.ok(fixture.startsWith(`${GUARD}\n`) && fixture.trimEnd().endsWith("#endif"));
  assert.equal(fixture.match(/^#(if|else|endif)/gm).length, 2, "one block, the whole file");
  for (const file of readdirSync(join(repoRoot, "ios/Dxbi"), { recursive: true }).map(String)) {
    if (!file.endsWith(".swift") || file.endsWith("Fixture.swift")) continue;
    let guarded = false;
    for (const line of read(join("ios/Dxbi", file)).split("\n")) {
      const at = line.trim();
      if (at.startsWith("#if")) guarded = at === GUARD;
      else if (at.startsWith("#else") || at.startsWith("#endif")) guarded = false;
      else if (/\bVeraFixture\b/.test(at)) assert.ok(guarded, `${file}: ${at}`);
    }
  }
  assert.doesNotMatch(read("ios/project.yml").split("  DxbiTests:")[0], /Fixtures/, "the app's own files");
});
