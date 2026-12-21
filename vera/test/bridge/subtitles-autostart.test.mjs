// Phone "Start subtitles automatically" (veraSubtitlesAutoStart, on by default) vs the desktop's
// "Subtitles when a video starts" (subtitlesStart, off by default): each decides only its own platform.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createSubtitleHelper } from "../../bridge/playback/subtitles.js";
import { repoRoot } from "../repo.mjs";

function helper(settings, isPhone) {
  return createSubtitleHelper({
    core: () => ({ getState: async () => ({ profile: { settings: { subtitlesLanguage: "eng" } } }) }),
    api: createPluginAdapter({ win: { __dxbi: { settings } } }),
    playerState: async () => ({}),
    loc: { hash: "#/player/x" },
    isPhone,
  });
}

describe("subtitles start automatically", () => {
  test("phone: on by default, even with the desktop's setting at its default (off)", async () => {
    const h = helper({ subtitlesStart: "off" }, true);
    assert.equal(h.subtitlesAutoStart(), true);
    assert.equal(await h.startSubtitleLanguage(), "eng");
  });
  test("phone: the switch turned off starts without subtitles", async () => {
    const h = helper({ veraSubtitlesAutoStart: false, subtitlesStart: "on" }, true);
    assert.equal(h.subtitlesAutoStart(), false);
    assert.equal(await h.startSubtitleLanguage(), "");
  });
  test("phone: no settings yet counts as on", async () => {
    assert.equal(helper(null, true).subtitlesAutoStart(), true);
  });
  test("desktop: still follows its own setting, not the phone switch", async () => {
    assert.equal(helper({ subtitlesStart: "off", veraSubtitlesAutoStart: true }, false).subtitlesAutoStart(), false);
    assert.equal(helper({ subtitlesStart: "on", veraSubtitlesAutoStart: false }, false).subtitlesAutoStart(), true);
  });
});

describe("as built", () => {
  const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
  const page = readFileSync(join(repoRoot, "tv", "app", "src", "main", "assets", "dxbi-tv.js"), "utf8");
  test("the switch is a phone-only setting, on by default, in the Subtitles group", () => {
    assert.match(plugin, /veraSubtitlesAutoStart:\s*true/);
    const entry = plugin.slice(plugin.indexOf('key: "veraSubtitlesAutoStart"'), plugin.indexOf('key: "veraSubtitlesAutoStart"') + 400);
    assert.match(entry, /phoneOnly:\s*true/);
  });
  test("the native player gets the menu language and whether subtitles start off", () => {
    assert.match(page, /subtitleMenuLanguage:/);
    assert.match(page, /subtitlesStartOff:/);
  });
});
