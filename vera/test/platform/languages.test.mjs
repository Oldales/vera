// Stremio's second-choice subtitle language in the phone and TV apps' page script as built (dxbi-tv.js
// pickSubtitles, changed by vera/mobile.mjs), and the native player's second-choice languages.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs and vera/mobile.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createSubtitleHelper } from "../../bridge/playback/subtitles.js";
import { createPayloadHelper } from "../../bridge/playback/payload.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const pagePath = root && join(root, "tv", "app", "src", "main", "assets", "dxbi-tv.js");
const pluginPath = root && join(root, "dxbi.plugin.js");
const playerPath = root && join(root, "tv", "app", "src", "main", "java", "com", "notdxbi", "dxbi", "tv", "PlayerActivity.kt");
// (dx.bi's Android files are in every checkout; only a build vera/mobile.mjs ran on has the phone's Search, so
// the Windows build's test stage skips this. In the Android job, VERA_ANDROID_BUILD set there: a missing patch fails)
const android = !!(process.env.VERA_ANDROID_BUILD || _veraRepoRoot) || (!!root && existsSync(join(root, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/search/VeraSearch.kt")));
const skip = !root ? "VERA_BUILD not set" : !android ? "no Android patch in this build: checked in the Android job" : false;

// subtitleLabel, sameLanguage and pickSubtitles from subtitles.js, with Stremio's settings stubbed
function page(settings) {
  const { pickSubtitles } = createSubtitleHelper({
    core: () => ({ getState: async () => ({ profile: { settings } }) }),
    api: createPluginAdapter({ win: {} }),
    playerState: async () => ({}),
    loc: { hash: "#/player/x" },
  });
  return { pickSubtitles };
}

describe("second-choice languages as built", { skip }, () => {
  const list = [
    { url: "a", lang: "eng", source: "addon" },
    { url: "b", lang: "spa", source: "addon" },
    { url: "c", lang: "eng", source: "addon" },
    { url: "d", lang: "ger", source: "addon" },
  ];
  // (a plain array: the sandbox's own Array isn't this one's)
  const started = (out) => [...out.filter((x) => x.start).map((x) => `${x.lang}:${x.url}`)];

  test("no subtitles in the first language: the first in the second starts", async () => {
    const { pickSubtitles } = page({ subtitlesLanguage: "fre" });
    assert.deepEqual(started(await pickSubtitles(list, "fre", "spa")), ["spa:b"]);
  });
  test("the first language there: it starts, not the second", async () => {
    const { pickSubtitles } = page({ subtitlesLanguage: "ger" });
    assert.deepEqual(started(await pickSubtitles(list, "ger", "spa")), ["ger:d"]);
  });
  test("no second language: none starts (as before)", async () => {
    const { pickSubtitles } = page({ subtitlesLanguage: "fre" });
    assert.deepEqual(started(await pickSubtitles(list, "fre", "")), []);
  });
  test("subtitles off at the start: none starts, whatever the second", async () => {
    const { pickSubtitles } = page({ subtitlesLanguage: "fre" });
    assert.deepEqual(started(await pickSubtitles(list, "", "spa")), []);
  });
  test("the second language is listed right after the first", async () => {
    const { pickSubtitles } = page({ subtitlesLanguage: "ger" });
    const order = (out) => out.map((x) => x.lang).join(",");
    const two = [{ url: "i", lang: "ita" }, { url: "s", lang: "spa" }, { url: "g", lang: "ger" }];
    assert.equal(order(await pickSubtitles(two, "ger", "spa")), "ger,spa,ita");
    assert.equal(order(await pickSubtitles(two, "ger", "")), "ger,ita,spa", "without one: as before");
  });
  test("Japanese and Korean titles start in their own language, then the viewer's", async () => {
    const plugin = readFileSync(pluginPath, "utf8");
    const start = plugin.indexOf("      async veraLookupLanguage(id, type, timeout) {");
    assert.ok(start > 0);
    const lookup = plugin.slice(start, plugin.indexOf("\n      },", start) + "\n      },".length);
    // TMDB stubbed: [tmdb] maps an IMDb id to its original language (no entry: TMDB doesn't answer)
    const run = async (meta, id, profile, settings = {}, tmdb = {}) => {
      const win = {};
      vm.runInNewContext(`window.__dxbi = { settings, ${lookup} };`, {
        settings, window: win, apiKey: (key) => settings[key]?.trim(), AbortSignal,
        fetch: async (url) => {
          const m = /find\/(tt\d+)/.exec(url);
          if (!m || !(m[1] in tmdb)) throw new Error("offline");
          return { ok: true, json: async () => ({ movie_results: tmdb[m[1]] ? [{ original_language: tmdb[m[1]] }] : [], tv_results: [] }) };
        },
      });
      const { veraAudio } = createPayloadHelper({
        api: createPluginAdapter({ win }),
        native: {},
        session: createPlaybackSession(),
        playerState: async () => ({}),
        pickSubtitles: async () => [],
        isPhone: true,
        loc: { hash: "#/player/x" },
        doc: null,
        nav: { onLine: true },
        win,
      });
      return { ...(await veraAudio(meta, { selected: { metaRequest: { path: { id, type: meta.type || "movie" } } } }, profile)) };
    };
    const me = { audioLanguage: "eng", secondaryAudioLanguage: null };
    const key = { tmdbKey: "abc123" };
    // without TMDB: the guess from where it's from
    assert.deepEqual(await run({ country: "South Korea" }, "tt6751668", me), { audioLanguage: "kor", audioLanguage2: "eng" }, "Parasite");
    assert.deepEqual(await run({ country: "Japan, South Korea" }, "tt21209876", me), { audioLanguage: "jpn", audioLanguage2: "eng" }, "Solo Leveling: its first country");
    assert.deepEqual(await run({}, "kitsu:48105", me), { audioLanguage: "jpn", audioLanguage2: "eng" }, "an anime addon's id");
    assert.deepEqual(await run({ country: "United States, Japan" }, "tt1", me), { audioLanguage: "eng", audioLanguage2: "" }, "a film only partly from Japan");
    assert.deepEqual(await run({ country: "South Korea" }, "tt6751668", me, { veraOriginalAudio: false }), { audioLanguage: "eng", audioLanguage2: "" }, "switched off");
    assert.deepEqual(await run({ country: "Japan" }, "tt2", { audioLanguage: "jpn", secondaryAudioLanguage: "spa" }), { audioLanguage: "jpn", audioLanguage2: "spa" }, "the viewer's own is Japanese");
    // with TMDB: its original language, whatever the countries say
    assert.deepEqual(await run({ country: "United States" }, "tt3", me, key, { tt3: "ja" }), { audioLanguage: "jpn", audioLanguage2: "eng" }, "Japanese-language, first country the US");
    assert.deepEqual(await run({ country: "Japan" }, "tt4", me, key, { tt4: "en" }), { audioLanguage: "eng", audioLanguage2: "" }, "English-language, made in Japan");
    assert.deepEqual(await run({ country: "Japan" }, "tt5", me, key, {}), { audioLanguage: "jpn", audioLanguage2: "eng" }, "TMDB not answering: the guess");
    assert.deepEqual(await run({ country: "Japan" }, "tt6", me, key, { tt6: "" }), { audioLanguage: "jpn", audioLanguage2: "eng" }, "TMDB answering with nothing for it: the guess");
  });
  test("the page sends both languages, and the player prefers them in order", () => {
    const pageSource = readFileSync(pagePath, "utf8");
    assert.ok(pageSource.includes("...(await veraAudioSoon),"));
    assert.ok(pageSource.includes("subtitleLanguage2: veraSubtitleLanguage2"));
    const player = readFileSync(playerPath, "utf8");
    assert.ok(player.includes("setPreferredAudioLanguages(*audio.toTypedArray())"));
    assert.ok(player.includes('setPreferredTextLanguages(*listOfNotNull(subtitleLanguage, stream.optString("subtitleLanguage2")'));
  });
});
