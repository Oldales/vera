// The iPhone's sound modes are the computer's: the same filters, by the same names as on Android.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const only = (found, what) => {
  assert.equal(found.length, 1, what);
  return found[0][1];
};

test("Dialogue boost and Night mode sound the same on an iPhone as on a computer", () => {
  const plugin = only([...read("dxbi.plugin.js").matchAll(/const MPV_SOUND = \{([^}]*)\}/g)], "MPV_SOUND in the plugin");
  const model = read("ios/Dxbi/Player/PlayerControlsModel.swift");
  for (const [mode, name] of [["dialogue", "dialogueBoost"], ["night", "nightMode"]]) {
    const computer = only([...plugin.matchAll(new RegExp(`${mode}: "(lavfi=[^"]+)"`, "g"))], mode);
    const iphone = only([...model.matchAll(new RegExp(`case \\.${name}:\\s*return "(lavfi=[^"]+)"`, "g"))], name);
    assert.equal(iphone, computer, mode);
  }
});

test("The names of the sound modes are Android's, as they're saved", () => {
  const android = [...read("tv/app/src/main/java/com/notdxbi/dxbi/tv/SoundMode.kt").matchAll(/Mode\("([^"]+)"/g)].map((m) => m[1]);
  const block = only([...read("ios/Dxbi/Player/PlayerControlsModel.swift").matchAll(/enum SoundMode[^{]*\{([\s\S]*?)var id/g)], "SoundMode");
  assert.deepEqual([...block.matchAll(/case \w+ = "([^"]+)"/g)].map((m) => m[1]), android);
});
