// Source and settings checks for E3 (TV matches the film's frame rate).
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";

const read = (path) => readFileSync(join(repoRoot, path), "utf8").replace(/\r\n/g, "\n");
const filesUnder = (folder) => readdirSync(join(repoRoot, folder), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(repoRoot.length + 1).replaceAll("\\", "/"));

test("VeraFilmDisplay lives only in the TV source set and nothing calls setVideoChangeFrameRateStrategy", () => {
  for (const name of ["VeraFilmDisplay.kt", "VeraFilmMode.kt"]) {
    assert.ok(existsSync(join(repoRoot, "tv/app/src/tv/java/com/notdxbi/dxbi/tv/playback", name)), `missing tv playback/${name}`);
  }
  const sharedAndMobile = [
    ...filesUnder("tv/app/src/main/java"),
    ...filesUnder("tv/app/src/mobile/java"),
  ].filter((f) => f.endsWith(".kt") || f.endsWith(".java"));
  for (const file of sharedAndMobile) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\bVeraFilm(?:Display|Mode|Core|Port|Shared|StartGate|HeldRenderer)\b/, `${file} must not reference TV frame-rate classes`);
  }
  const allCode = [
    ...filesUnder("tv/app/src").filter((f) => f.endsWith(".kt") || f.endsWith(".java")),
    ...filesUnder("vera").filter((f) => f.endsWith(".js") && !f.startsWith("vera/test/")),
  ];
  for (const file of allCode) {
    assert.doesNotMatch(read(file), /setVideoChangeFrameRateStrategy/, `${file} must not call setVideoChangeFrameRateStrategy`);
  }
});

test("the player holds its picture and its sound, and hands the file's frame time on", () => {
  const player = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
  for (const kind of ["Video", "Audio"]) {
    const at = player.indexOf(`override fun build${kind}Renderers(`);
    assert.ok(at > 0, `no build${kind}Renderers`);
    const body = player.slice(at, player.indexOf("\n        }\n", at));
    assert.match(body, /own\.mapTo\(out\) \{ extras\?\.held\(it\) \?: it \}/, `${kind} isn't held`);
  }
  assert.match(player, /VeraExtractors\([\s\S]{0,500}?onFrameTime = extras\?\.frameTime/);
  // (the phone's hooks leave both alone, so nothing waits there)
  for (const file of filesUnder("tv/app/src/mobile/java").filter((f) => f.endsWith(".kt"))) {
    assert.doesNotMatch(read(file), /override (?:val frameTime|fun held)\b/, `${file} must not hold the player`);
  }
});

test("veraMatchRate is device-local, off by default, TV before API 31 only, and passed in playback payload", () => {
  const plugin = read("dxbi.plugin.js");
  assert.match(plugin, /veraMatchRate: false,/);
  assert.match(plugin, /key: "veraMatchRate"[^}]+tvOnly: true,\s*beforeApi31: true/);
  const shared = read("vera/core/settings-shared.js");
  assert.ok(!shared.includes("veraMatchRate"), "veraMatchRate must stay device-local, not synced");
  const payload = read("vera/bridge/playback/payload.js");
  assert.match(payload, /veraMatchRate:\s*!!\(settings && settings\.veraMatchRate === true\)/);
  const tvBundle = read("tv/app/src/main/assets/dxbi-tv.js");
  assert.match(tvBundle, /veraMatchRate:\s*!!\(settings && settings\.veraMatchRate === true\)/);

  // Test the exact filter logic in vera/ai/openrouter.js across desktop, phone, TV 11 and TV 12
  const openrouter = read("vera/ai/openrouter.js");
  const start = openrouter.indexOf("const info = typeof window");
  const end = openrouter.indexOf("if (typeof PLUGIN_KEY", start);
  const snippet = openrouter.slice(start, end) + "\nitems;";
  const run = (inTv, deviceInfo) => vm.runInNewContext(snippet, {
    IN_TV: inTv,
    window: deviceInfo ? { __dxbiTv: { deviceInfo: () => deviceInfo } } : {},
    SCHEMA: [
      { key: "normal" },
      { key: "tvOpt", tvOnly: true },
      { key: "veraMatchRate", tvOnly: true, beforeApi31: true },
    ],
  }).map((o) => o.key);

  assert.deepEqual(run(false, null), ["normal"]);
  assert.deepEqual(run(true, { phone: true, android: "10 (SDK 29)" }), ["normal", "tvOpt"]);
  assert.deepEqual(run(true, { phone: false, android: "12 (SDK 31)" }), ["normal", "tvOpt"]);
  assert.deepEqual(run(true, { phone: false, android: "14 (SDK 34)" }), ["normal", "tvOpt"]);
  assert.deepEqual(run(true, { phone: false, android: "9 (SDK 28)" }), ["normal", "tvOpt", "veraMatchRate"]);
  assert.deepEqual(run(true, { phone: false, android: "11 (SDK 30)" }), ["normal", "tvOpt", "veraMatchRate"]);
});
