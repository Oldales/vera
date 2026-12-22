// "Subtitles when a video starts" (veraSubtitlesStart) on the phone, tablet, TV and iPhone: one setting for every
// device, "Only for foreign audio" unless changed, and what the older two settings become. The
// player's own rule is tested in PlayerTrackControllerTest.kt, the desktop's in playback/subtitle-start.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { DESKTOP_ONLY_SETTINGS } from "../../bridge/plugin-loader.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createPayloadHelper } from "../../bridge/playback/payload.js";
import { createSubtitleHelper } from "../../bridge/playback/subtitles.js";
import { repoRoot } from "../repo.mjs";

const helper = (settings) => createSubtitleHelper({
  core: () => ({ getState: async () => ({ profile: { settings: { subtitlesLanguage: "eng" } } }) }),
  api: createPluginAdapter({ win: { __dxbi: { settings } } }),
  playerState: async () => ({}),
  loc: { hash: "#/player/x" },
});

describe("subtitles when a video starts", () => {
  test("only the audio's language decides unless the viewer changed it: no language to start in up front", async () => {
    for (const settings of [null, {}, { veraSubtitlesStart: "foreign" }, { veraSubtitlesStart: "?" }]) {
      assert.equal(helper(settings).subtitlesMode(), "foreign");
      assert.equal(await helper(settings).startSubtitleLanguage(), "");
    }
  });
  test("Always starts them in the viewer's language, Off in none", async () => {
    assert.equal(await helper({ veraSubtitlesStart: "always" }).startSubtitleLanguage(), "eng");
    assert.equal(await helper({ veraSubtitlesStart: "off" }).startSubtitleLanguage(), "");
    assert.equal(helper({ veraSubtitlesStart: "off" }).subtitlesMode(), "off");
  });
});

describe("the language a title was made in, at Play", () => {
  // answers: what TMDB says each time it's asked (undefined: it didn't answer in time); country: Cinemeta's answer,
  // or a list of what it says each time (null: it didn't answer in time; "": the title has none)
  function title(answers, country, id = "tt1") {
    const asked = [], countries = [];
    const { veraOriginalLanguage } = createPayloadHelper({ api: { diagnostics: {
      cachedLanguage: () => undefined,
      lookupLanguage: async (id) => { asked.push(id); return answers[asked.length - 1]; },
      titleCountry: async () => { countries.push(id); return Array.isArray(country) ? country[countries.length - 1] : country; },
    } } });
    return { asked, countries, play: () => veraOriginalLanguage({ id, type: "movie" }, null) };
  }
  test("no answer from TMDB: this Play goes by the country, the next asks again", async () => {
    for (const [country, now] of [["India", ""], ["South Korea", "ko"], ["", ""], [null, ""]]) {
      const t = title([undefined, "hi"], country);
      assert.equal(await t.play(), now, String(country));
      assert.equal(await t.play(), "hi", String(country));
      assert.equal(await t.play(), "hi", String(country));
      assert.equal(t.asked.length, 2, String(country));
    }
  });
  test("TMDB's answer is kept, also when it has no language", async () => {
    for (const [answer, country, want] of [["ja", "United States", "ja"], [null, "South Korea", "ko"], [null, "India", ""]]) {
      const t = title([answer, "hi"], country);
      assert.equal(await t.play(), want);
      assert.equal(await t.play(), want);
      assert.equal(t.asked.length, 1, String(answer));
    }
  });
  test("TMDB has no language and the country didn't answer: the next Play asks again, until one does", async () => {
    const t = title([null, null, null, null], [null, null, "Japan"]);
    assert.deepEqual([await t.play(), await t.play(), await t.play(), await t.play()], ["", "", "ja", "ja"]);
    assert.equal(t.countries.length, 3);
  });
  test("a title that has no country, or whose id says enough, isn't asked for again", async () => {
    for (const [country, id, want] of [["", "tt1", ""], [null, "kitsu:1", "ja"]]) {
      const t = title([null, null], country, id);
      assert.deepEqual([await t.play(), await t.play()], [want, want], id);
      assert.equal(t.countries.length, 1, id);
    }
  });
  test("the audio and the subtitles of one Play share the request, answered or not", async () => {
    const t = title([undefined, "hi"], "South Korea");
    assert.deepEqual(await Promise.all([t.play(), t.play()]), ["ko", "ko"]);
    assert.equal(t.asked.length, 1);
  });
});

describe("as built", () => {
  const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
  const page = readFileSync(join(repoRoot, "tv", "app", "src", "main", "assets", "dxbi-tv.js"), "utf8");

  test("one setting, on every device, in the Subtitles group", () => {
    const at = plugin.indexOf('key: "veraSubtitlesStart"');
    const entry = plugin.slice(at, plugin.indexOf("\n    },", at));
    assert.match(entry, /type: "select"/);
    assert.doesNotMatch(entry, /phoneOnly|tvOnly/);
    for (const value of ["off", "foreign", "always"]) assert.ok(entry.includes(`"${value}"`), value);
    assert.match(plugin, /\["Subtitles", \[[^\]]*"veraSubtitlesStart"/);
    assert.equal(DESKTOP_ONLY_SETTINGS.has("veraSubtitlesStart"), false);
    assert.equal(plugin.includes('key: "subtitlesStart"') || plugin.includes('key: "veraSubtitlesAutoStart"'), false);
  });

  test("what the older settings become: only a choice someone must have made carries over", () => {
    const from = plugin.indexOf("  function normalise(raw) {");
    const context = { DEFAULTS: { veraSubtitlesStart: "foreign" } };
    vm.runInNewContext(`${plugin.slice(from, plugin.indexOf("\n  }\n", from) + 4)}\nglobalThis.normalise = normalise;`, context);
    const now = (raw) => context.normalise(raw).veraSubtitlesStart;
    assert.equal(now(null), "foreign");
    assert.equal(now({}), "foreign");
    assert.equal(now({ subtitlesStart: "off", veraSubtitlesAutoStart: true }), "foreign");
    assert.equal(now({ veraSubtitlesAutoStart: false }), "off");
    assert.equal(now({ veraSubtitlesAutoStart: "false" }), "off");
    assert.equal(now({ subtitlesStart: "stremio" }), "always");
    assert.equal(now({ veraSubtitlesStart: "foreign", subtitlesStart: "stremio", veraSubtitlesAutoStart: false }), "foreign");
  });

  test("the native player gets the menu language, whether subtitles start off, and what it needs to go by the audio", () => {
    for (const field of ["subtitleMenuLanguage:", "subtitlesStartOff:", "subtitlesForeign:", "originalLanguage:"]) assert.ok(page.includes(field), field);
  });
});
