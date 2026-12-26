// AdultSafetySpec.lean Section 9 on the phone: an episode whose own title holds a marker word ("MILF Island") plays
// from the list, resumes, and its saved copy counts as clean.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import * as normalize from "../../picker/normalize.js";
import { adultCtx } from "../adult-globals.mjs";
import { readBuiltPlugin, sliceBetween } from "../repo.mjs";
const plugin = readBuiltPlugin();
const ROCK = { id: "tt0496424", type: "series", name: "30 Rock", genres: ["Comedy"], videos: [{ id: "tt0496424:2:11", season: 2, episode: 11, title: "MILF Island" }] };
const E11 = ROCK.videos[0].id, F = "30.Rock.S02E11.MILF.Island.1080p.WEB.mkv";
const st = { url: "https://x.test/f", behaviorHints: { filename: F } };
const link = `#/player/${encodeURIComponent(deflateSync(JSON.stringify(st)).toString("base64"))}/a/b/series/${ROCK.id}/${encodeURIComponent(E11)}`;
st.deepLinks = { player: link };
const page = { selected: { metaPath: { type: "series", id: ROCK.id }, streamPath: { id: E11 } }, metaItem: { addon: { transportUrl: "t" }, content: { type: "Ready", content: ROCK } } };
test("phone Play, Continue Watching and a saved copy of an episode whose title holds a marker word", async () => {
  const it = { st, d: { res: 1080 } }, qp = { play() {}, spares: [] };
  const play = vm.runInNewContext(`({ ${sliceBetween(plugin, "      async play(index, veraManual, veraWant, nextToken) {", "      // Vera: a Play called off before the player opened")} veraFind, libraryLink: async () => null })`, {
    ...adultCtx(), veraFind: () => ({ item: it }), phoneStreams: { items: [it], options: {}, library: [], state: page }, quickPlay: qp,
    veraPick: { spares: () => [] }, veraLast: { route: (u) => u, playing() {} }, location: { hash: "" }, window: { __dxbi: { veraViewer: () => "A" } }, log() {},
  });
  assert.equal(await play.play(0, true, null, 0), link);
  const hidden = vm.runInNewContext(`({ ${sliceBetween(plugin, "      async veraLinkHidden(", "      veraSyncVault(")} }).veraLinkHidden`, {
    ...adultCtx(), Blob, Response, DecompressionStream, atob, log() {}, core: () => ({ getState: async (k) => (k === "meta_details" ? page : null) }),
    veraStreamRules: { hidden: () => false }, veraIsMultiEp: normalize.veraIsMultiEp, veraLast: {},
  });
  assert.equal(await hidden(link, E11, { type: "series", id: ROCK.id }), false);
  const saved = vm.runInNewContext(`({ ${sliceBetween(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
    ...adultCtx({ veraAdultTitleLookup: async () => ROCK }), core: () => ({ getState: async (k) => (k === "meta_details" ? page : null) }),
    downloads: { encode: async () => "enc" }, quickPlay: {}, veraLast: {}, window: {},
  });
  assert.equal((await saved.veraSavedLink({ url: "file:///f", type: "series", metaId: ROCK.id, videoId: E11, filename: F })).veraAdult, "clean");
});

// (Section 10: with no title page open the marker is only known to be the title's own word once it's looked up)
const away = { getState: async () => null };
const lookups = (meta) => { const seen = []; return { seen, veraAdultTitleLookup: async (type, id) => { seen.push(id); return meta; } }; };
const ADULT = { ...ROCK, genres: ["Adult"] };
test("with no page open, the title is looked up before a marked episode is refused", async () => {
  for (const [meta, want] of [[ROCK, "allow"], [null, "deny"], [ADULT, "deny"]]) {
    assert.equal((await normalize.veraPlayerLinkVerdict(link, { allowAdult: false, lookup: async () => meta })).verdict, want);
  }
  // (another episode's word, or another marker, is still refused)
  const other = link.replace(encodeURIComponent(E11), encodeURIComponent("tt0496424:2:12"));
  assert.equal((await normalize.veraPlayerLinkVerdict(other, { allowAdult: false, lookup: async () => ROCK })).verdict, "deny");
});
test("a saved copy on the phone: looked up, and what it was saved as decides when that fails", async () => {
  const ask = async (meta, veraAdult) => {
    const l = lookups(meta);
    const api = vm.runInNewContext(`({ ${sliceBetween(plugin, "      async veraSavedLink(saved, next) {", "      // Vera: tap-time lookup of this viewer's last played route")} })`, {
      ...adultCtx({ veraAdultTitleLookup: l.veraAdultTitleLookup }), core: () => away, downloads: { encode: async () => "enc" }, quickPlay: {}, veraLast: {}, window: {},
    });
    const r = await api.veraSavedLink({ url: "file:///f", type: "series", metaId: ROCK.id, videoId: E11, filename: F, veraAdult });
    return [r && r.veraDenied ? r.veraDenied : "plays", l.seen.length];
  };
  assert.deepEqual(await ask(ROCK, "clean"), ["plays", 1]);
  assert.deepEqual(await ask(null, "clean"), ["unavailable", 1], "the app then plays it from what it was saved as");
  assert.deepEqual(await ask(ADULT, "clean"), ["deny", 1]);
  assert.deepEqual(await ask(null, "adult"), ["deny", 0]);
});
test("a download on the computer: the episode's own words are no marker, and a failed lookup leaves what it was saved as", async () => {
  const play = async (meta, x) => {
    const l = lookups(meta), alerts = [], location = { hash: "" };
    const api = vm.runInNewContext(`({ ${sliceBetween(plugin, "    async play(x) {", "    // Plain playback runs no page passes")} encode: async () => "enc", close() {}, watchPlaying() {} })`, {
      ...adultCtx({ veraAdultTitleLookup: l.veraAdultTitleLookup }), viewers: { allowAdult: () => false }, core: () => away, location, log() {}, navigate: (h) => { location.hash = h; },
      window: { StremioEnhancedAPI: { showAlert: async (_k, title) => { alerts.push(title); } }, location },
    });
    await api.play({ play: { url: "http://127.0.0.1/f" }, type: "series", metaId: ROCK.id, videoId: E11, name: "30 Rock", filename: F, ...x });
    return [location.hash ? "plays" : alerts[0], l.seen.length];
  };
  assert.deepEqual(await play(ROCK, { veraAdult: "clean" }), ["plays", 1]);
  assert.deepEqual(await play(ROCK, {}), ["plays", 1]);
  assert.deepEqual(await play(null, { veraAdult: "clean" }), ["plays", 1]);
  assert.deepEqual(await play(null, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" }), ["plays", 1], "clean unmarked file still looks up online, and keeps clean when lookup fails");
  assert.deepEqual(await play(null, {}), ["18+ blocked", 1]);
  assert.deepEqual(await play(ADULT, { veraAdult: "clean" }), ["18+ blocked", 1]);
  // (saved as clean before PR #126 read Stremio core's genre links: looked up online and blocked even with an unmarked file name)
  const ADULT_LINKS = { ...ROCK, genres: undefined, links: [{ name: "Adult", category: "Genres" }] };
  assert.deepEqual(await play(ADULT_LINKS, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" }), ["18+ blocked", 1]);
  assert.deepEqual(await play(ROCK, { veraAdult: "clean", filename: "30.Rock.S02E11.XXX.mkv" }), ["18+ blocked", 1]);
  assert.deepEqual(await play(ROCK, { veraAdult: "adult" }), ["18+ blocked", 0]);
});
