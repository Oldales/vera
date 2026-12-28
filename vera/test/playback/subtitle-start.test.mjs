// "Subtitles when a video starts" (veraSubtitlesStart: off, foreign, always) and the language a title was made in:
// vera/playback/subtitle-start.js, and what the plugin does with it in Stremio's own player on the desktop. The
// player here answers as Stremio's does: it picks a subtitle itself, and its menu saves the viewer's choice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import {
  sameLanguage, veraAudioKind, veraCountryLanguage, veraMadeIn, veraSavedStartIndex, veraSignsOnly, veraSpokenLanguage, veraStremioPick,
  veraSubtitlesFor, veraSubtitleStartOf,
} from "../../playback/subtitle-start.js";
import { repoRoot } from "../repo.mjs";

const plugin = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
function slice(from, to) {
  const a = plugin.indexOf(from);
  assert.ok(a >= 0, `not in the plugin: ${from}`);
  const b = plugin.indexOf(to, a);
  assert.ok(b > a, `not after it: ${to}`);
  return plugin.slice(a, b);
}

describe("the audio next to the viewer's subtitle language", () => {
  test("a tag's spoken language, without its region; none for one that doesn't name a language", () => {
    for (const [tag, want] of [["en-US", "en"], ["ENG", "eng"], ["pt_BR", "pt"], ["pob", "por"], ["nob", "no"], ["cn", "yue"],
      ["und", ""], ["mul", ""], ["zxx", ""], ["qaa", ""], ["Track 1", ""], ["EMBEDDED_1", ""], ["", ""], [null, ""]]) {
      assert.equal(veraSpokenLanguage(tag), want, String(tag));
    }
  });
  test("two- and three-letter codes, both three-letter codes, and names of one language agree", () => {
    for (const [a, b] of [["fr", "fre"], ["fre", "fra"], ["ger", "de"], ["pob", "por"], ["chi", "zh"]]) assert.ok(sameLanguage(a, b), `${a} ${b}`);
    assert.equal(sameLanguage("eng", "jpn"), false);
  });
  test("mine, foreign or unknown; a track without a language counts as the title's own", () => {
    assert.equal(veraAudioKind("eng", "en-GB"), "mine");
    assert.equal(veraAudioKind("eng", "jpn"), "foreign");
    assert.equal(veraAudioKind("eng", "und", "ja"), "foreign");
    assert.equal(veraAudioKind("eng", "", "en"), "mine");
    assert.equal(veraAudioKind("eng", "eng", "ja"), "mine");
    assert.equal(veraAudioKind("eng", "", ""), "unknown");
    assert.equal(veraAudioKind("", "jpn", "ja"), "unknown");
  });
  test("what each setting asks for", () => {
    const row = (mode, lang = "eng") => ["mine", "foreign", "unknown"].map((kind) => veraSubtitlesFor(mode, lang, kind));
    assert.deepEqual(row("off"), ["off", "off", "off"]);
    assert.deepEqual(row("foreign"), ["off", "on", "off"]);
    assert.deepEqual(row("always"), ["on", "on", "on"]);
    assert.deepEqual(row("foreign", ""), ["", "", ""]);
    assert.deepEqual(row("off", ""), ["off", "off", "off"]);
  });
});

describe("the language a title was made in", () => {
  test("from its countries as Cinemeta writes them", () => {
    for (const [country, want] of [["Japan", "ja"], ["Japan, United States", "ja"], ["South Korea", "ko"], ["United Kingdom, United States", "en"],
      ["France, Belgium", ""], ["United States, Japan", ""], ["Canada", ""], ["", ""], [undefined, ""]]) {
      assert.equal(veraCountryLanguage(country), want, String(country));
    }
  });
  test("TMDB's answer first, then the country, then an anime catalog's id", () => {
    assert.equal(veraMadeIn("ko", "Japan", "tt1", "series"), "ko");
    assert.equal(veraMadeIn("", "Japan", "tt22248376", "series"), "ja");
    assert.equal(veraMadeIn(null, null, "kitsu:46474", "series"), "ja");
    assert.equal(veraMadeIn(null, null, "tt1", "series"), "");
  });
});

describe("Stremio's own pick, on the desktop", () => {
  test("signs-only labels", () => {
    for (const label of ["Signs & Songs", "English (Forced)", "S&S"]) assert.ok(veraSignsOnly(label), label);
    for (const label of ["Full + Songs", "Signs & Dialogue", "English", "", undefined]) assert.equal(veraSignsOnly(label), false, String(label));
  });
  test("hidden when the setting asks for none, shown again when it does, and signs in the viewer's language stay", () => {
    const eng = { lang: "eng", label: "English" }, signs = { lang: "eng", label: "Signs & Songs" };
    assert.equal(veraStremioPick("foreign", "eng", "mine", eng, false), "hide");
    assert.equal(veraStremioPick("foreign", "eng", "mine", signs, false), "");
    assert.equal(veraStremioPick("foreign", "fre", "mine", signs, false), "hide");
    for (const [mine, lang, want] of [["eng", "en-US", ""], ["pt-BR", "por", ""], ["eng", "fr-CA", "hide"], ["eng", "und", "hide"], ["eng", "", "hide"]]) {
      assert.equal(veraStremioPick("foreign", mine, "mine", { lang, label: "Signs & Songs" }, false), want, `${mine} ${lang}`);
    }
    // (SubtitleAutoSpec unknown_audio) audio nobody can name: one in the viewer's language stays, another's goes
    assert.equal(veraStremioPick("foreign", "eng", "unknown", eng, false), "");
    assert.equal(veraStremioPick("foreign", "fre", "unknown", eng, false), "hide");
    assert.equal(veraStremioPick("foreign", "eng", "unknown", { lang: "und" }, false), "hide");
    assert.equal(veraStremioPick("foreign", "eng", "unknown", null, true), "");
    assert.equal(veraStremioPick("foreign", "eng", "foreign", eng, false), "");
    assert.equal(veraStremioPick("foreign", "eng", "foreign", null, true), "show");
    assert.equal(veraStremioPick("foreign", "eng", "foreign", null, false), "");
    assert.equal(veraStremioPick("foreign", "eng", "mine", null, true), "");
    assert.equal(veraStremioPick("off", "eng", "foreign", signs, false), "hide");
    assert.equal(veraStremioPick("always", "eng", "mine", eng, false), "");
    assert.equal(veraStremioPick("foreign", "", "unknown", eng, false), "");
  });
});

// The plugin's desktop part, with a player whose clock runs by hand
function desktop({ mode = "foreign", language = "eng", audio = "eng", original = null, country = null, before = null } = {}) {
  const timers = [], saved = new Map(before ? [["subtitlesLanguageBefore", before]] : []), dispatched = [], logged = [], lookups = [];
  const profile = { settings: { subtitlesLanguage: language } };
  const state = {
    stream: {}, audioTracks: [{ id: "a1", lang: audio }, { id: "a2", lang: "jpn" }], selectedAudioTrackId: "a1",
    subtitlesTracks: [{ id: "s1", lang: "eng", label: "English" }], selectedSubtitlesTrackId: null,
    extraSubtitlesTracks: [{ id: "x1", lang: "eng", label: "OpenSubtitles" }], selectedExtraSubtitlesTrackId: null,
  };
  const streamState = {};
  // As Stremio's published build has them (vera-web, December 2026), the shortcut that turns subtitles on and off included
  const handlers = vm.runInNewContext(`[
    function(e){r({type:"command",commandName:"addExtraSubtitlesTracks",commandArgs:{tracks:e}})},
    function(){if(null!==E.state.selectedSubtitlesTrackId||null!==E.state.selectedExtraSubtitlesTrackId)V()},
    function(e){u("selectedSubtitlesTrackId",e),u("selectedExtraSubtitlesTrackId",null)},
    function(e){u("selectedSubtitlesTrackId",null),u("selectedExtraSubtitlesTrackId",e)}
  ]`, { u: (name, id) => { state[name] = id; } });
  const context = {
    settings: { veraSubtitlesStart: mode },
    store: { ready: Promise.resolve(), get: (k, d) => (saved.has(k) ? saved.get(k) : d), set: (k, v) => saved.set(k, v) },
    core: () => ({
      getState: async (model) => (model === "ctx" ? { profile } : { streamState, selected: { metaRequest: { path: { type: "movie", id: "tt1" } } } }),
      dispatch: (a) => { dispatched.push(a); profile.settings = a.args.args; },
    }),
    log: (m) => logged.push(m),
    MutationObserver: class { constructor(f) { context.mutated = f; } observe() {} disconnect() {} },
    setInterval: (f) => { timers.push(f); return timers.length; }, clearInterval: (n) => { if (n) timers[n - 1] = null; },
    setTimeout, Promise, Set, Map, Object, Array, String,
    stremioVideoState: () => ({ ...state }),
    stremioPlayerHandler: (match) => { const f = handlers.find((h) => match(String(h))); return f || null; },
    location: { hash: "#/player/1" }, RegExp, Error,
    veraSearch: { warmLanguage: async (id, type) => { lookups.push([id, type]); return original; } },
    veraTitleCountry: async () => country,
    veraAudioKind, veraSpokenLanguage, veraSubtitlesFor, veraStremioPick, veraMadeIn,
  };
  vm.runInNewContext(slice("  const subtitlesStart = typeof __VERA_TARGET__", "\n  // ---- Skip intro / recap / credits").replace("const subtitlesStart", "globalThis.start"), context);
  return {
    state, streamState, saved, dispatched, logged, lookups, profile, context, start: context.start,
    shown: () => state.selectedSubtitlesTrackId || state.selectedExtraSubtitlesTrackId,
    // several looks at the player, and time for what each asks
    async looks(n = 6) { for (let i = 0; i < n; i++) { for (const f of timers) if (f) f(); await new Promise((r) => setTimeout(r, 2)); } },
  };
}

describe("the desktop's player", () => {
  test("audio in the viewer's language: Stremio's pick is hidden, from the file or an addon", async () => {
    for (const key of ["selectedSubtitlesTrackId", "selectedExtraSubtitlesTrackId"]) {
      const d = desktop();
      d.start.watch({});
      d.state[key] = key === "selectedSubtitlesTrackId" ? "s1" : "x1";
      await d.looks();
      assert.equal(d.shown(), null, key);
      assert.deepEqual(d.logged, []);
    }
  });
  test("audio in another language: it stays; and comes back when the viewer changes to that audio", async () => {
    const d = desktop();
    d.start.watch({});
    d.state.selectedExtraSubtitlesTrackId = "x1";
    await d.looks();
    assert.equal(d.shown(), null);
    d.state.selectedAudioTrackId = "a2";
    await d.looks();
    assert.equal(d.shown(), "x1");
    d.state.selectedAudioTrackId = "a1";
    await d.looks();
    assert.equal(d.shown(), null);
  });
  test("a subtitle the viewer picks stays, and so do their choices for the show", async () => {
    const d = desktop();
    d.start.watch({});
    await d.looks();
    d.state.selectedSubtitlesTrackId = "s1";
    await d.looks(1);
    d.streamState.subtitlesEnabled = true; // (Stremio's menu saves it a moment after the subtitle shows)
    await d.looks();
    assert.equal(d.shown(), "s1");
    const off = desktop({ audio: "jpn" });
    off.streamState.subtitlesEnabled = false;
    off.start.watch({});
    await off.looks();
    assert.equal(off.shown(), null);
  });
  test("a track picked in an older Stremio, which didn't also save that subtitles are on, is their choice too", async () => {
    const d = desktop();
    d.streamState.subtitleTrack = { id: "s1", embedded: true, lang: "eng" };
    d.start.watch({});
    d.state.selectedSubtitlesTrackId = "s1";
    await d.looks();
    assert.equal(d.shown(), "s1");
    d.streamState.subtitleTrack = null; // (nothing saved: Stremio's own pick)
    d.context.location.hash = "#/player/2";
    await d.looks();
    assert.equal(d.shown(), null);
  });
  test("off after hiding: a change of audio doesn't bring the subtitles back", async () => {
    const d = desktop();
    d.start.watch({});
    d.state.selectedSubtitlesTrackId = "s1";
    await d.looks();
    d.streamState.subtitlesEnabled = false;
    d.state.selectedAudioTrackId = "a2";
    await d.looks();
    assert.equal(d.shown(), null);
  });
  test("audio without a language counts as the title's own, looked up once", async () => {
    const d = desktop({ audio: "Track 1", country: "Japan" });
    d.start.watch({});
    d.state.selectedSubtitlesTrackId = "s1";
    await d.looks(10);
    assert.equal(d.shown(), "s1");
    assert.deepEqual(d.lookups, [["tt1", "movie"]]);
    const mine = desktop({ audio: "Track 1", original: "en", country: "Japan" });
    mine.start.watch({});
    mine.state.selectedSubtitlesTrackId = "s1";
    await mine.looks(10);
    assert.equal(mine.shown(), null);
  });
  test("Off hides in any audio, Always never does", async () => {
    for (const [mode, want] of [["off", null], ["always", "s1"]]) for (const audio of ["eng", "jpn"]) {
      const d = desktop({ mode, audio });
      d.start.watch({});
      d.state.selectedSubtitlesTrackId = "s1";
      await d.looks();
      assert.equal(d.shown(), want, `${mode} ${audio}`);
    }
  });
  test("a steady video asks Stremio nothing more", async () => {
    const d = desktop({ audio: "jpn" });
    d.start.watch({});
    d.state.selectedSubtitlesTrackId = "s1";
    await d.looks();
    let asked = 0;
    const { getState } = d.context.core();
    d.context.core = () => ({ getState: async (m) => { asked++; return getState(m); }, dispatch() {} });
    await d.looks(20);
    assert.equal(asked, 0);
  });
  test("the embedded-subtitle loader's track: hidden under the viewer's language, back in another", async () => {
    const d = desktop();
    const track = { mode: "showing" };
    d.start.watch({ textTracks: [track] });
    const now = d.start.now;
    await d.start.settleLoader(now);
    assert.equal(track.mode, "disabled");
    d.state.selectedAudioTrackId = "a2";
    await d.looks();
    assert.equal(track.mode, "showing");
  });
  test("the embedded-subtitle loader's track: off for good where the show was saved Off, left alone where it was saved on", async () => {
    for (const mode of ["foreign", "always", "off"]) for (const audio of ["eng", "jpn"]) {
      for (const [saved, want] of [[{ subtitlesEnabled: false }, "disabled"], [{ subtitlesEnabled: false, subtitleTrack: { id: "s1" } }, "disabled"],
        [{ subtitlesEnabled: true }, "showing"], [{ subtitleTrack: { id: "s1" } }, "showing"]]) {
        const d = desktop({ mode, audio }), what = `${mode} ${audio} ${JSON.stringify(saved)}`;
        const track = { mode: "showing" };
        Object.assign(d.streamState, saved);
        d.start.watch({ textTracks: [{ mode: "disabled" }, track] });
        await d.start.settleLoader(d.start.now);
        assert.equal(track.mode, want, what);
        d.state.selectedAudioTrackId = "a2"; // (nor does a change of audio bring it back)
        await d.looks();
        assert.equal(track.mode, want, `${what}, then other audio`);
        assert.deepEqual(d.logged, []);
      }
    }
  });
  test("a player without the setters says so once, and the next episode in the same player starts over", async () => {
    const d = desktop();
    const known = d.context.stremioPlayerHandler;
    d.context.stremioPlayerHandler = () => null;
    d.start.watch({});
    d.state.selectedSubtitlesTrackId = "s1";
    await d.looks();
    assert.equal(d.shown(), "s1");
    assert.equal(d.logged.length, 1);
    d.context.stremioPlayerHandler = known;
    d.context.location.hash = "#/player/2";
    await d.looks();
    assert.equal(d.shown(), null);
    d.context.location.hash = "#/player/3"; // this one has no subtitles to bring back
    d.state.selectedAudioTrackId = "a2";
    await d.looks();
    assert.equal(d.shown(), null);
  });
  test("the account's subtitle language: never cleared; the one an older version cleared comes back once", async () => {
    const d = desktop({ mode: "off" });
    await d.start.apply();
    assert.deepEqual(d.dispatched, []);
    const old = desktop({ language: null, before: "fre" });
    await old.start.apply();
    assert.equal(old.profile.settings.subtitlesLanguage, "fre");
    old.profile.settings.subtitlesLanguage = null; // (set to None since, by the viewer)
    await old.start.apply();
    assert.equal(old.profile.settings.subtitlesLanguage, null);
    const changed = desktop({ language: "ger", before: "fre" });
    await changed.start.apply();
    assert.equal(changed.profile.settings.subtitlesLanguage, "ger");
    assert.equal(changed.saved.get("subtitlesLanguageBefore"), null);
  });
});

describe("the title's country", () => {
  function meta(answer, cached = {}) {
    const asked = [], cache = new Map(Object.entries(cached));
    const context = {
      Promise, setTimeout, clearTimeout, AbortSignal, Map, String,
      isImdb: (id) => /^tt\d+$/.test(id), readCached: (k) => cache.get(k), writeCached: (k, v) => cache.set(k, v), veraRememberPicture() {},
      fetch: async (url) => { asked.push(url); return answer === null ? { ok: false } : { ok: true, json: async () => ({ meta: answer }) }; },
    };
    vm.runInNewContext(`let active = 0; const queue = [], inflight = new Map();
      ${slice("  function slimMeta(meta) {", "\n  }\n")}\n  }
      ${slice("  function veraCachedCountry(type, id) {", "\n  function pump() {")}
      ${slice("  function pump() {", "\n  }\n")}\n  }
      globalThis.country = veraTitleCountry; globalThis.cached = veraCachedCountry;`, context);
    return { ...context, asked };
  }
  test("Cinemeta's answer is kept with the title, and asked for once", async () => {
    const m = meta({ name: "Frieren", type: "series", country: "Japan" });
    assert.deepEqual(await Promise.all([m.country("series", "tt1"), m.country("series", "tt1")]), ["Japan", "Japan"]);
    assert.equal(await m.country("series", "tt1"), "Japan");
    assert.equal(m.cached("series", "tt1"), "Japan");
    assert.equal(m.asked.length, 1);
  });
  test("a title saved before countries were kept is asked for again; one without a country isn't", async () => {
    const old = meta({ name: "Frieren", type: "series", country: "Japan" }, { "series:tt1": { name: "Frieren" } });
    assert.equal(old.cached("series", "tt1"), undefined);
    assert.equal(await old.country("series", "tt1"), "Japan");
    const none = meta({ name: "X", type: "movie" });
    assert.equal(await none.country("movie", "tt2"), "");
    assert.equal(await none.country("movie", "tt2"), "");
    assert.equal(none.asked.length, 1);
  });
  test("no answer is null, and another catalog's id isn't asked for", async () => {
    assert.equal(await meta(null).country("movie", "tt3"), null);
    const kitsu = meta({ country: "Japan" });
    assert.equal(await kitsu.country("series", "kitsu:1"), null);
    assert.equal(kitsu.asked.length, 0);
  });
});

describe("a download the app plays from its own copy", () => {
  const profile = { subtitlesLanguage: "eng", secondarySubtitlesLanguage: "fre" };
  const vm2 = (mode, settingsOf = profile) => vm.runInNewContext(`({
    ${slice("      async veraSubtitleStart(languages) {", "      // Vera: a finished download played as its title's own")}
    ${slice("      async downloadAnswer(r, type, metaId, videoId) {", "/* VERA:BEGIN vera/stats/phone-bridge.js */")}
  })`, {
    core: () => ({ getState: async () => ({ profile: { settings: settingsOf } }) }),
    settings: { veraSubtitlesStart: mode }, veraSubtitleStartOf, veraSavedStartIndex,
  });
  const spec = (langs) => ({ spec: { veraAdult: "clean", url: "https://x/a.mkv", headers: {}, original: "ja", subtitles: langs.map((lang) => ({ lang, url: `https://x/${lang}.srt` })) } });
  const saved = async (mode, langs, settingsOf) => {
    const { stream } = await vm2(mode, settingsOf).downloadAnswer(spec(langs), "movie", "tt1", "tt1");
    return { stream, starts: [...stream.subtitles].filter((x) => x.start).map((x) => x.lang) };
  };

  test("it's saved with the setting: no subtitle file starts by itself unless it's Always", async () => {
    const foreign = await saved("foreign", ["eng", "fre"]);
    assert.deepEqual(foreign.starts, []);
    assert.equal(foreign.stream.subtitlesForeign, true);
    assert.equal(foreign.stream.subtitleMenuLanguage, "eng");
    assert.equal(foreign.stream.originalLanguage, "ja");
    const off = await saved("off", ["eng"]);
    assert.deepEqual(off.starts, []);
    assert.equal(off.stream.subtitlesStartOff, true);
    assert.equal("start" in off.stream, false);
  });
  test("Always: the first file in the viewer's language, else in the second one, else none", async () => {
    assert.deepEqual((await saved("always", ["fre", "en"])).starts, ["en"]);
    assert.deepEqual((await saved("always", ["spa", "fr"])).starts, ["fr"]);
    assert.deepEqual((await saved("always", ["spa"])).starts, []);
    assert.deepEqual((await saved("always", ["eng"], {})).starts, []);
  });
  test("asked again when it plays: the setting as it is then", async () => {
    assert.deepEqual({ ...(await vm2("always").veraSubtitleStart(["fre", "eng"])) },
      { subtitleLanguage: "eng", subtitleLanguage2: "fre", subtitleMenuLanguage: "eng", subtitlesStartOff: false, subtitlesForeign: false, start: 1 });
    assert.deepEqual({ ...(await vm2("off").veraSubtitleStart(["eng"])) },
      { subtitleLanguage: "", subtitleLanguage2: "", subtitleMenuLanguage: "eng", subtitlesStartOff: true, subtitlesForeign: false, start: -1 });
    assert.equal((await vm2("foreign").veraSubtitleStart()).start, -1);
  });
});
