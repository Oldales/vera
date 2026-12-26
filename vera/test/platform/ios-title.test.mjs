// The iPhone's title page (ios/Dxbi/UI/Title, Stremio+Title.swift). Swift can't run here, so these read the source.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8");
const engine = read("ios/Dxbi/Engine/Stremio+Title.swift");

test("what a title page changes or asks for a viewer says which viewer", () => {
  for (const method of ["Title", "Hide", "Allow", "StreamWrong", "LibraryCategories", "SaveLibraryCategories"]) {
    assert.match(engine, new RegExp(`veraDxForViewer\\([^\\n]*"phone\\.vera${method}"`), method);
    // (`dx` leaves the viewer out: the page would do it for whoever is watching by then)
    assert.doesNotMatch(engine, new RegExp(`[^\\w]dx\\("phone\\.vera${method}"`), method);
  }
});

test("every score's mark the page names is in the app", () => {
  const ui = resolve(repoRoot, "ios/Dxbi/UI/Title");
  const named = new Set(readdirSync(ui).flatMap((file) => read(`ios/Dxbi/UI/Title/${file}`).match(/vera_rating_\w+/g) ?? []));
  named.delete("vera_rating_");
  assert.equal(named.size, 4);
  for (const mark of named) {
    const folder = `ios/Dxbi/Assets.xcassets/${mark}.imageset`;
    const picture = JSON.parse(read(`${folder}/Contents.json`)).images[0].filename;
    assert.ok(existsSync(resolve(repoRoot, folder, picture)), mark);
  }
});
