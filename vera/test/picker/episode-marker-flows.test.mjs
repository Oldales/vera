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
  const play = async (meta, x, opts = {}) => {
    const l = lookups(meta), alerts = [], actions = [], location = { hash: "" };
    const lookupFn = opts.lookup || l.veraAdultTitleLookup;
    let on = opts.on === true;
    const api = vm.runInNewContext(`({ ${sliceBetween(plugin, "    async play(x) {", "    // Plain playback runs no page passes")} encode, close() {}, watchPlaying() {} })`, {
      ...adultCtx({ veraAdultTitleLookup: lookupFn, veraAdultOptIn: () => on,
        veraStreamAdultVerdict: (st, m, args) => normalize.veraStreamAdultVerdict(st, m, { allowAdult: on, ...args }) }),
      encode: async () => { if (opts.optOut) on = false; return "enc"; },
      viewers: {}, core: () => away, location, log() {}, navigate: (h) => { location.hash = h; },
      navigator: { onLine: opts.onLine !== undefined ? opts.onLine : true },
      setTimeout, clearTimeout,
      window: { StremioEnhancedAPI: { showAlert: async (_k, title) => { alerts.push(title); } }, location },
    });
    if (opts.cleanLookupMs !== undefined) api.cleanLookupMs = opts.cleanLookupMs;
    api.api = { action: async (act, id) => { actions.push([act, id]); return true; } };
    const entry = { id: "dl-1", play: { url: "http://127.0.0.1/f" }, type: "series", metaId: ROCK.id, videoId: E11, name: "30 Rock", filename: F, ...x };
    await api.play(entry);
    return { result: location.hash ? "plays" : alerts[0], lookups: l.seen.length, actions, veraAdult: entry.veraAdult };
  };
  assert.deepEqual([(await play(ROCK, { veraAdult: "clean" })).result, (await play(ROCK, { veraAdult: "clean" })).lookups], ["plays", 1]);
  const marked = { veraAdult: "adult", filename: "Other.XXX.2160p.mkv" };
  assert.equal((await play(ROCK, marked, { on: true })).result, "18+ blocked");
  assert.equal((await play(ADULT, marked, { on: true })).result, "plays");
  assert.notEqual((await play(ADULT, marked, { on: true, optOut: true })).result, "plays");
  const legacyClean = await play(ROCK, {});
  assert.equal(legacyClean.result, "plays");
  assert.equal(legacyClean.lookups, 1);
  assert.deepEqual(legacyClean.actions, [["markClean", "dl-1"]]);

  const failedClean = await play(null, { veraAdult: "clean" });
  assert.deepEqual([failedClean.result, failedClean.lookups, failedClean.actions], ["plays", 1, []]);
  const failedCleanUnmarked = await play(null, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" });
  assert.deepEqual([failedCleanUnmarked.result, failedCleanUnmarked.lookups], ["plays", 1], "clean unmarked file still looks up online, and keeps clean when lookup fails");

  // Legacy download with marked filename ("MILF Island"): failed lookup refuses for now, writes NOTHING (does not poison as "adult"),
  // so once the title is found online later the same entry plays and is persisted as "clean" (reclassify_failed_keeps).
  const legacyFailed = await play(null, {});
  assert.deepEqual([legacyFailed.result, legacyFailed.lookups, legacyFailed.actions, legacyFailed.veraAdult], ["18+ blocked", 1, [], undefined]);
  const legacyRecovered = await play(ROCK, { veraAdult: legacyFailed.veraAdult });
  assert.deepEqual([legacyRecovered.result, legacyRecovered.lookups, legacyRecovered.actions, legacyRecovered.veraAdult], ["plays", 1, [["markClean", "dl-1"]], "clean"]);

  // Found adult online within the limit: refused AND persisted as "adult" via markAdult
  const foundAdult = await play(ADULT, { veraAdult: "clean" });
  assert.deepEqual([foundAdult.result, foundAdult.lookups, foundAdult.veraAdult], ["18+ blocked", 1, "adult"]);
  assert.deepEqual(foundAdult.actions, [["markAdult", "dl-1"]]);

  // Saved as clean before PR #126 read Stremio core's genre links: looked up online, blocked, and persisted as "adult"
  const ADULT_LINKS = { ...ROCK, genres: undefined, links: [{ name: "Adult", category: "Genres" }] };
  const foundLinks = await play(ADULT_LINKS, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" });
  assert.deepEqual([foundLinks.result, foundLinks.lookups, foundLinks.veraAdult], ["18+ blocked", 1, "adult"]);
  assert.deepEqual(foundLinks.actions, [["markAdult", "dl-1"]]);

  // Once reclassified as "adult", playing offline later stays refused with 0 lookups
  const offlineAfterReclass = await play(ROCK, { veraAdult: foundLinks.veraAdult }, { onLine: false });
  assert.deepEqual([offlineAfterReclass.result, offlineAfterReclass.lookups], ["18+ blocked", 0]);

  const markedFile = await play(ROCK, { veraAdult: "clean", filename: "30.Rock.S02E11.XXX.mkv" });
  assert.deepEqual([markedFile.result, markedFile.lookups, markedFile.actions], ["18+ blocked", 1, [["markAdult", "dl-1"]]]);

  const savedAdult = await play(ROCK, { veraAdult: "adult" });
  assert.deepEqual([savedAdult.result, savedAdult.lookups, savedAdult.actions], ["18+ blocked", 0, []]);

  // Offline (navigator.onLine === false): clean download plays at once with 0 lookups; legacy still refuses
  const offlineClean = await play(ADULT_LINKS, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" }, { onLine: false });
  assert.deepEqual([offlineClean.result, offlineClean.lookups, offlineClean.actions], ["plays", 0, []]);
  const offlineLegacy = await play(null, {}, { onLine: false });
  assert.deepEqual([offlineLegacy.result, offlineLegacy.lookups], ["18+ blocked", 1]);

  // Slow / hanging lookup: clean download does not hang — plays after the limit
  let started = 0;
  const hangingLookup = () => { started++; return new Promise(() => {}); };
  const t0 = Date.now();
  const timedOut = await play(null, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" }, { lookup: hangingLookup, cleanLookupMs: 25 });
  const elapsed = Date.now() - t0;
  assert.equal(started, 1);
  assert.equal(timedOut.result, "plays");
  assert.deepEqual(timedOut.actions, []);
  assert.ok(elapsed < 1000, `expected timeout well under 1s, got ${elapsed}ms`);

  // Found adult within the limit (async lookup faster than limit): refused and persisted as adult
  const fastAdult = await play(null, { veraAdult: "clean", filename: "30.Rock.S02E12.mkv" }, {
    lookup: async () => { await new Promise((r) => setTimeout(r, 10)); return ADULT_LINKS; },
    cleanLookupMs: 200,
  });
  assert.equal(fastAdult.result, "18+ blocked");
  assert.equal(fastAdult.veraAdult, "adult");
  assert.deepEqual(fastAdult.actions, [["markAdult", "dl-1"]]);
});
