// Help for a slow connection on the phone, the page's side of it (vera/proofs/SlowStartSpec.lean): which lighter streams
// the player is given, what may stand in for one whose link is dead, that the loading screen's switch is for this
// playback only, and what the next player is told. The player's own side: VeraSlowStartSpecTest.kt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { createPlaybackSession, veraOfferOf } from "../../bridge/playback-session.js";
import { createRouteHealth } from "../../picker/route-health.js";
import { adultCtx, readyMeta } from "../adult-globals.mjs";
import { readBuiltPlugin, sliceBetween } from "../repo.mjs";

const plugin = readBuiltPlugin();
const spec = JSON.parse(readFileSync(new URL("../fixtures/slow-start-spec.json", import.meta.url), "utf8"));
const plain = (x) => JSON.parse(JSON.stringify(x));
const VIDEO = "tt1:1:2";

// a listed stream as the phone's stream list keeps it: [rate] in Mbit/s
const item = (n, rate, d = {}, name = `Show.S01E02.${n}.mkv`) => ({
  st: { deepLinks: { player: `#/player/${n}` }, name }, addon: "A", torrent: false,
  hint: { infoHash: null, filename: name, bingeGroup: `g${n}` },
  d: { res: 1080, rate, instant: true, langs: ["English"], ...d },
});

function page(items, { first = async (list) => list[0], options = {}, meta = {}, health } = {}) {
  const saved = new Map();
  const remembered = [];
  const veraLast = health || createRouteHealth({
    store: { get: (k, d) => (saved.has(k) ? JSON.parse(saved.get(k)) : d), set: (k, v) => saved.set(k, JSON.stringify(v)) },
    viewers: { key: (k) => k, current: () => ({ id: "v" }) },
    quickPlay: { remember: (id, entry) => remembered.push({ id, entry }) },
    rememberQuickPlay: (id, entry) => remembered.push({ id, entry }),
    rememberHeard: (id, lang) => remembered.push({ id, heard: lang }),
  });
  const ps = {
    items, options: { torrents: true, limit: 2160, _net: 20, ...options },
    state: { selected: { streamPath: { id: VIDEO }, metaPath: { id: "tt1", type: "series" } }, metaItem: readyMeta({ id: "tt1", ...meta }) },
  };
  const orders = [];
  const ctx = {
    phoneStreams: ps, veraLast, String, Math, window: {},
    veraPick: {
      playable: (d) => !d.cannotPlay, order: (l, o) => { orders.push(o); return l.slice(); }, rank: () => 0,
      langFit: (d) => ({ tier: d.langs.includes("English") ? 2 : 0 }),
    },
    veraLink: {}, veraStreamPicker: { probeFirst: (list) => first(list) },
    isUsableStream: (x) => !x.d.unusable,
    quickPlay: { label: (d) => `${d.res}p` },
    ...adultCtx(),
  };
  const api = vm.runInNewContext(`({
    ${sliceBetween(plugin, "    veraStreamChoices: (videoId, playing) => {", "    // Vera: the episode's streams in Best match's order")}
    ${sliceBetween(plugin, "    veraQualityLink: async (link", "    } : {}),\n    saveYear")}
  })`, ctx);
  return { api, ps, veraLast, saved, remembered, orders };
}

const links = (list) => plain(list).map((x) => x.link.replace("#/player/", ""));

describe("the lighter streams a slow connection can be offered", () => {
  test("every case of the proof's fixture: the records of the picker's order, thinned", () => {
    assert.ok(spec.offers.length >= 300);
    for (const [i, c] of spec.offers.entries()) {
      const now = item("now", c.file / 10);
      const { api } = page([now, ...c.rates.map((r, n) => item(n, r / 10))]);
      const got = plain(api.veraLighterStreams(VIDEO, "#/player/now"));
      assert.deepEqual(got.map((x) => Number(x.link.slice(9))), c.sent, `offer ${i}`);
      for (const x of got) assert.equal(Math.round(x.mbps * 10), c.rates[Number(x.link.slice(9))]);
    }
  });

  test("a lighter copy of the same resolution is there, which the Quality menu's one row a resolution never has", () => {
    const { api, orders } = page([item("now", 20), item("light", 8), item("small", 4, { res: 720 })]);
    assert.deepEqual(plain(api.veraLighterStreams(VIDEO, "#/player/now")), [
      { link: "#/player/light", label: "1080p", res: 1080, mbps: 8 },
      { link: "#/player/small", label: "720p", res: 720, mbps: 4 },
    ]);
    assert.equal(orders[0]._net, 0, "the player measures the connection: the picker's guess isn't in it twice");
  });

  test("never one that isn't clean, can't play here, isn't ready, is larger, in a worse language, or of unknown bitrate", () => {
    const bad = {
      unknown: item("unknown", 0), larger: item("larger", 6, { res: 2160 }), noRes: item("noRes", 6, { res: 0 }),
      cannot: item("cannot", 6, { cannotPlay: true }), waits: item("waits", 6, { instant: false }), unusable: item("unusable", 6, { unusable: true }),
      foreign: item("foreign", 6, { langs: ["Italian"] }), pack: item("pack", 6, { multiEp: true }), other: item("other", 6, { offTitle: true }),
      adult: item("adult", 6, {}, "Show.S01E02.XXX.1080p.mkv"),
    };
    for (const [why, x] of Object.entries(bad)) {
      const { api } = page([item("now", 20), x, item("ok", 5)]);
      assert.deepEqual(links(api.veraLighterStreams(VIDEO, "#/player/now")), ["ok"], why);
    }
  });

  test("nothing for another video, a stream that isn't in the list, or one whose link just failed", () => {
    const { api, veraLast, ps } = page([item("now", 20), item("dead", 8), item("ok", 5)]);
    assert.deepEqual(links(api.veraLighterStreams("tt1:1:3", "#/player/now")), []);
    assert.deepEqual(links(api.veraLighterStreams(VIDEO, "#/player/gone")), []);
    veraLast.playing(ps, ps.items[1], false);
    veraLast.closed(false, true);
    assert.deepEqual(links(api.veraLighterStreams(VIDEO, "#/player/now")), ["ok"]);
  });

  test("the resolution limit counts, unless everything is above it", () => {
    const over = page([item("now", 40, { res: 2160 }), item("a", 20, { res: 2160 }), item("b", 8)], { options: { limit: 1080 } });
    assert.deepEqual(links(over.api.veraLighterStreams(VIDEO, "#/player/now")), ["b"]);
    const all = page([item("now", 40, { res: 2160 }), item("a", 20, { res: 2160 })], { options: { limit: 1080 } });
    assert.deepEqual(links(all.api.veraLighterStreams(VIDEO, "#/player/now")), ["a"]);
  });
});

describe("the stream offered has a dead link", () => {
  const list = () => [item("now", 20), item("heavy", 12), item("offered", 8), item("small", 4, { res: 720 }), item("same", 7), item("unknown", 0)];
  const asked = async (options) => {
    let checked;
    const p = page(list(), { first: async (l) => { checked = l; return null; } });
    assert.equal(await p.api.veraQualityLink("#/player/offered", options), null);
    return checked.map((x) => x.st.deepLinks.player.replace("#/player/", ""));
  };

  test("only streams of a known bitrate under the same cap stand in: the same quality first, then a lower one", async () => {
    assert.deepEqual(plain(await asked({ maxMbps: 9 })), ["offered", "same", "small"]);
    // (the last resort of a stop may weigh more than the line carries: nothing heavier than itself)
    assert.deepEqual(plain(await asked({ maxMbps: 5 })), ["offered", "same", "small"]);
  });

  test("a pick from the Quality menu keeps its own rule: that quality, whatever it weighs", async () => {
    assert.deepEqual(plain(await asked({})), ["offered", "now", "heavy", "same", "unknown"]);
  });
});

describe("the loading screen's switch is for this playback only", () => {
  // the viewer picked "now"; the slow start asked for "light"
  const lent = async (options = { maxMbps: 9, lend: true }, first) => {
    const p = page([item("now", 20), item("light", 8), item("same", 7)], { first });
    p.veraLast.playing(p.ps, p.ps.items[0], true);
    assert.equal(p.veraLast.closed(false, false, undefined)?.videoId, VIDEO);
    p.veraLast.playing(p.ps, p.ps.items[0], true);
    p.to = await p.api.veraQualityLink("#/player/light", options);
    return p;
  };
  const rows = (p) => plain(p.veraLast.all());

  test("played to the end, it's neither this video's stream next time nor the series' choice", async () => {
    const p = await lent();
    assert.equal(p.to, "#/player/light");
    assert.deepEqual(plain(p.veraLast.closed(true, false)), { videoId: VIDEO, manual: false, lent: true, like: plain(p.ps.items[0].st) });
    assert.deepEqual(rows(p), {});
    assert.deepEqual(p.remembered, []);
    // (the same stream from the Quality menu is both)
    const q = await lent({});
    q.veraLast.pending.manual = true;
    q.veraLast.closed(true, false);
    assert.equal(rows(q)[VIDEO].filename, "Show.S01E02.light.mkv");
    assert.equal(q.remembered.length, 1);
  });

  test("the sound picked under it still counts for the series", async () => {
    const p = await lent();
    p.veraLast.closed(true, false, { heard: "French" });
    assert.deepEqual(p.remembered, [{ id: "tt1", heard: "French" }]);
    assert.deepEqual(rows(p), {});
  });

  test("its failure is its own: the stream they left isn't blamed", async () => {
    const p = await lent();
    p.veraLast.closed(false, true);
    assert.equal(p.veraLast.isFailedRoute(VIDEO, "#/player/light"), true);
    assert.equal(p.veraLast.isFailedRoute(VIDEO, "#/player/now"), false);
  });

  test("a close or failure while the link is checked isn't the left stream's either", async () => {
    let p;
    const during = async (l) => { p.seen = p.veraLast.pending.item; return l[0]; };
    p = page([item("now", 20), item("light", 8)], { first: during });
    p.veraLast.playing(p.ps, p.ps.items[0], true);
    await p.api.veraQualityLink("#/player/light", { maxMbps: 9, lend: true });
    assert.equal(p.seen, p.ps.items[1]);
  });

  test("a switch that comes to nothing leaves nothing behind", async () => {
    const none = await lent({ maxMbps: 9, lend: true }, async () => null);
    assert.equal(none.to, null);
    assert.equal(none.veraLast.pending.item, none.ps.items[0], "no link answered");
    assert.equal(none.veraLast.lentFrom(VIDEO), null);
    const gone = await lent({ maxMbps: 9, lend: true, current: () => false });
    assert.equal(gone.veraLast.pending.item, gone.ps.items[0], "whoever asked has gone on");
    const adult = page([item("now", 20), item("XXX", 8)]);
    adult.veraLast.playing(adult.ps, adult.ps.items[0], true);
    assert.equal(await adult.api.veraQualityLink("#/player/XXX", { maxMbps: 9, lend: true }), null);
    assert.equal(adult.veraLast.pending.item, adult.ps.items[0], "18+");
    // (told of the close meanwhile: it isn't brought back)
    let p;
    p = page([item("now", 20), item("light", 8)], { first: async () => { p.veraLast.closed(false, true); return null; } });
    p.veraLast.playing(p.ps, p.ps.items[0], true);
    await p.api.veraQualityLink("#/player/light", { maxMbps: 9, lend: true });
    assert.equal(p.veraLast.pending, null);
  });

  test("the next episode goes by the stream they had, through a stand-in, a retry and a later offer", async () => {
    const p = await lent({ maxMbps: 9, lend: true }, async (l) => l[1]);
    const had = p.ps.items[0];
    assert.equal(p.to, "#/player/same");
    assert.equal(p.veraLast.lentFrom(VIDEO).item, had);
    p.veraLast.closed(false, true);
    p.veraLast.again(p.ps.items[1]);
    assert.equal(p.veraLast.lentFrom(VIDEO).item, had, "a retry");
    await p.api.veraQualityLink("#/player/same", { maxMbps: 9 });
    assert.equal(p.veraLast.lentFrom(VIDEO).item, had, "an offer for its stops");
    assert.equal(p.veraLast.lentFrom("tt1:1:3"), null, "another video");
    assert.match(plugin, /const lent = now && typeof veraLast !== "undefined" && veraLast\.lentFrom \? veraLast\.lentFrom\(cur\.videoId\) : null;\s+const like = lent \? lent\.item\.st : now;/);
  });

  test("their own pick from Quality after it counts again", async () => {
    const p = await lent();
    await p.api.veraQualityLink("#/player/same");
    assert.equal(p.veraLast.lentFrom(VIDEO), null);
    p.veraLast.closed(true, false);
    assert.equal(rows(p)[VIDEO].filename, "Show.S01E02.same.mkv");
  });

  test("a stream not in the list: nothing is kept, and nobody is blamed", async () => {
    const p = await lent();
    p.veraLast.playing(p.ps, p.ps.items[0], true);
    p.veraLast.lend(null);
    assert.equal(p.veraLast.pending, null);
    assert.equal(p.veraLast.closed(false, true), null);
    assert.equal(p.veraLast.isFailedRoute(VIDEO, "#/player/now"), false);
  });
});

describe("the page's close of a slow start", () => {
  // the close as the player tells it: a switch, at 0:00 or where it stopped
  async function close(told, { startMs = 0, fromZero = false, rendered = false, timeMs = 0 } = {}) {
    const asked = [];
    const loc = { hash: "#/player/now", replace: (link) => { loc.hash = link; } };
    const session = createPlaybackSession();
    session.promotePlaying({ hash: loc.hash, videoId: VIDEO, playbackId: "p1", viewer: "", url: "https://media.example/a.mkv", startMs, veraFromZero: fromZero });
    const win = { __dxbi: { veraViewer: () => "", note() {}, veraQualityLink: async (link, o) => { asked.push([link, o && plain({ ...o, current: undefined })]); return link; } } };
    const { closeHandoff } = createRetryCloseController({
      tv: { playHash: (link) => link, onProgress() {} }, native: { control() {} }, api: createPluginAdapter({ win }), session,
      core: () => ({ dispatch() {} }), dispatch() {}, playerState: async () => ({}), note() {}, toast() {}, isPhone: true,
      stopPartyPoll() {}, discardNextRoute() { session.discardLaunch(); }, startHandoff() {}, nextLink: () => null, isAiredNext: () => false,
      loc, hist: { back() {} }, nav: { onLine: true }, win,
    });
    await closeHandoff(timeMs, 3600000, false, null, false, told.veraSwitch, null, "#/player/now", "p1", null, rendered, null, 0, undefined, veraOfferOf(told));
    return { asked, switched: session.getSwitched(), at: loc.hash };
  }

  test("an offer's cap reaches the link check, and only the loading screen's is lent", async () => {
    const slow = await close({ veraSwitch: "#/player/light", veraSwitchMaxMbps: 5.6, veraSwitchSlowStart: true });
    assert.deepEqual(slow.asked, [["#/player/light", { maxMbps: 5.6, lend: true }]]);
    assert.equal(slow.at, "#/player/light");
    const stop = await close({ veraSwitch: "#/player/light", veraSwitchMaxMbps: 5.6 }, { rendered: true, timeMs: 60000 });
    assert.deepEqual(stop.asked, [["#/player/light", { maxMbps: 5.6 }]]);
    const menu = await close({ veraSwitch: "#/player/light" }, { rendered: true, timeMs: 60000 });
    assert.deepEqual(menu.asked, [["#/player/light", undefined]]);
  });

  test("the next player starts with more loaded, where this one was to start, under the same cap for its own retries", async () => {
    const told = { veraSwitch: "#/player/light", veraSwitchMaxMbps: 5.6, veraSwitchSlowStart: true };
    const later = (await close(told, { startMs: 90000 })).switched;
    assert.deepEqual([later.slowStart, later.maxMbps, later.ms, later.fromZero], [true, 5.6, 90000, false]);
    const zero = (await close(told, { fromZero: true })).switched;
    assert.deepEqual([zero.ms, zero.fromZero], [0, true]);
    // (its first picture was there, but it hadn't moved)
    const still = (await close(told, { startMs: 90000, rendered: true, timeMs: 90000 })).switched;
    assert.deepEqual([still.slowStart, still.ms, still.fromZero], [true, 90000, false]);
    const stillZero = (await close(told, { rendered: true })).switched;
    assert.deepEqual([stillZero.ms, stillZero.fromZero], [0, true]);
    const stop = (await close({ veraSwitch: "#/player/light", veraSwitchMaxMbps: 5.6 }, { startMs: 90000, rendered: true, timeMs: 600000 })).switched;
    assert.deepEqual([stop.slowStart, stop.maxMbps, stop.ms], [undefined, 5.6, 600000]);
    const menu = (await close({ veraSwitch: "#/player/light" }, { rendered: true, timeMs: 600000 })).switched;
    assert.deepEqual([menu.slowStart, menu.maxMbps], [undefined, undefined]);
    const payload = readFileSync(new URL("../../bridge/playback/payload.js", import.meta.url), "utf8");
    assert.match(payload, /switched\?\.slowStart \? \{ veraSlowStart: true \} : \{\}/);
    assert.match(payload, /veraMaxRetryMbps: switched\?\.retry\?\.veraMaxRetryMbps \|\| switched\?\.maxMbps \|\| 0,/);
  });

  test("the search for the next episode at the close doesn't go by the stream it switched to either", async () => {
    const hints = async (played) => {
      const asked = [];
      const loc = { hash: "#/player/light", replace: (link) => { loc.hash = link; } };
      const session = createPlaybackSession();
      session.promotePlaying({ hash: loc.hash, videoId: VIDEO, playbackId: "p2", viewer: "", url: "https://media.example/b.mkv", startMs: 0 });
      const win = { __dxbi: {
        veraViewer: () => "", note() {}, veraPlayed: () => played,
        streamHints: (st) => (st.had ? { bingeGroup: "had", quality: "4K" } : { bingeGroup: "light", quality: "480p" }),
        findStream: async (media) => { asked.push(plain(media.hints)); return null; },
      } };
      const state = { selected: { metaRequest: { path: { type: "series", id: "tt1" } }, stream: { url: "https://x/1" } }, nextVideo: { id: "tt1:1:3", released: "2020-01-01T00:00:00Z" } };
      const { closeHandoff } = createRetryCloseController({
        tv: { playHash: (link) => link, onProgress() {}, cancelNext() {} }, native: { control() {} }, api: createPluginAdapter({ win }), session,
        core: () => ({ dispatch() {} }), dispatch() {}, playerState: async () => state, note() {}, toast() {}, isPhone: true,
        stopPartyPoll() {}, discardNextRoute() { session.discardLaunch(); }, startHandoff() {}, nextLink: () => null, isAiredNext: () => true,
        loc, hist: { back() {} }, nav: { onLine: true }, win,
      });
      await closeHandoff(3599000, 3600000, true, null, true, null, null, "#/player/light", "p2", null, true, null, 0);
      return asked;
    };
    assert.deepEqual(await hints({ videoId: VIDEO, manual: false }), [{ bingeGroup: "light", quality: "480p" }]);
    assert.deepEqual(await hints({ videoId: VIDEO, manual: false, lent: true, like: { had: true } }), [{ bingeGroup: "had", quality: "4K" }]);
    assert.deepEqual(await hints({ videoId: VIDEO, manual: false, lent: true }), [{}], "not known: by nothing, and never by the lighter one");
  });

  test("veraOfferOf: only with a switch, and never a cap that isn't a number", () => {
    assert.equal(veraOfferOf(null), null);
    assert.equal(veraOfferOf({ veraSwitchMaxMbps: 5 }), null);
    assert.equal(veraOfferOf({ veraSwitch: "#/player/a" }), null);
    assert.equal(veraOfferOf({ veraSwitch: "#/player/a", veraSwitchMaxMbps: "x" }), null);
    assert.deepEqual(veraOfferOf({ veraSwitch: "#/player/a", veraSwitchMaxMbps: -1, veraSwitchSlowStart: true }), { maxMbps: 0, slowStart: true });
  });
});
