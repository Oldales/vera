// Formerly vera/test/rev132.test.mjs (REV 132)
// REV 132: Play Next edge cases from the REV 128 audit (findStream replace, quality-limited probes, nextLinkFor's
// aired and cross-episode checks, the TV's strict Play, Restart's fresh start, coarse binge groups in the wrong
// language, passing probe outages retried), Episode 2's Quality menu on an on-demand pick, exact retry probes and
// Watch Party scoped to its playback.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { partyRules as rules } from "../../party/rules.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createPartyController } from "../../bridge/playback/party-video.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { isAiredNext, nextLink } from "../../bridge/playback/payload.js";
import { playbackBindings } from "../playback-vm.mjs";
import { repoRoot } from "../repo.mjs";
import { adultCtx, readyMeta } from "../adult-globals.mjs";

const text = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const plugin = text("dxbi.plugin.js");
const page = text("tv/app/src/main/assets/dxbi-tv.js");
const block = (js, from, to) => {
  const a = js.indexOf(from);
  const b = js.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `block ${from.trim()} … ${to.trim()}`);
  return js.slice(a, b);
};
const flush = () => new Promise(setImmediate);

// The picker (describeStream, veraPick, veraLast…) and vera/core/episodes.js, as the plugin has them
function pickerCtx(extra = {}) {
  return {
    settings: { quickPlay: true, quickPlayQuality: "2160", quickPlayFallback: "best", veraMaxRate: "0", veraAdaptiveRate: false, veraHdrScreen: "auto", veraStreamHide: "", veraStreamPrefer: "", veraOriginalAudio: true },
    localStorage: { getItem: () => null, setItem() {} },
    window: { matchMedia: () => ({ matches: true }) },
    store: { get: () => ({}), set() {} },
    viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
    quickPlay: { remember() {}, memory: () => null, label: () => "" },
    watchParty: { streamHints: (st) => ({ infoHash: st.infoHash || null, filename: st.behaviorHints?.filename || null, bingeGroup: st.behaviorHints?.bingeGroup || null }) },
    log() {},
    URL, Map, Set, Date, Math, Number, String, Array, Object, RegExp, JSON, Promise, AbortSignal, AbortController,
    ...extra,
  };
}
const pickerSrc = () => [
  block(plugin, "/* VERA:BEGIN vera/core/episodes.js */", "/* VERA:END vera/core/episodes.js */"),
  block(plugin, "  const FLAG_LANG =", "  const streamTools ="),
].join("\n");
const exportsOf = "({ describeStream, veraPick, veraLast, veraLink, veraStreamRules, veraNormalizeStreams, veraStreamPicker })";

const stream = (res, tag, extra = {}) => ({
  name: `Vera ${res}p`,
  description: `Show.S01E02.${res}p.WEB-DL.x264-${tag}.mkv`,
  url: `https://example.test/${res}/${tag}`,
  behaviorHints: { filename: `Show.S01E02.${res}p.WEB-DL.x264-${tag}.mkv`, ...(extra.bingeGroup ? { bingeGroup: extra.bingeGroup } : {}) },
  ...extra.st,
});

// veraNext.prepare on the phone (pool, not the TV's list), with each link's check answered from [verdicts]
function nextHarness({ streams, quality = "720", verdicts = {}, anyAddonFails = false, current } = {}) {
  const addon = { transportUrl: "https://addon.test", manifest: { name: "Streams" } };
  const player = {
    selected: { metaRequest: { base: "meta", path: { type: "series", id: "tt1" } }, streamRequest: { path: { id: "tt1:1:1" } },
      stream: current ?? { name: "cur", url: "https://example.test/cur" } },
    nextVideo: { id: "tt1:1:2" },
    metaItem: null,
  };
  const encoded = [];
  const records = new Map();
  const ctx = pickerCtx({
    __VERA_TARGET__: "mobile", IN_TV: false, location: { hash: "#/player/cur" }, currentRoute: () => "player",
    viewers: { key: (k) => `${k}:v1`, current: () => ({ id: "v1" }) },
    store: { get: (k, d) => records.get(k) ?? d, set: (k, value) => records.set(k, value) },
    core: () => ({ getState: async (key) => ({ player, ctx: { profile: { addons: [addon] } }, streaming_server: null })[key] }),
    addonServes: () => true, addonBase: () => addon.transportUrl,
    fetch: async () => (anyAddonFails ? { ok: false } : { ok: true, json: async () => ({ streams }) }),
    setTimeout, clearTimeout,
  });
  ctx.settings.quickPlayQuality = quality;
  ctx.window.core = { encodeStream: async (st) => { encoded.push(st.url); return st.url; } };
  const api = vm.runInNewContext([
    pickerSrc(),
    block(plugin, "  const veraTvList =", '  if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop") veraNext.install();'),
    "({ veraNext, veraNextApp, veraLast, veraLink })",
  ].join("\n"), ctx);
  const probed = [];
  api.veraLink.checkKnown = (item) => { probed.push(item.st.url); return Promise.resolve(verdicts[item.st.url] || ""); };
  api.veraLink._startProbe = () => null;
  const key = "#/player/cur";
  api.veraNext.key = key;
  return { ...api, ctx, probed, encoded, key };
}

describe("Play Next uses the last sound and playable routes", () => {
  const key = "#/player/cur/addon/meta/series/tt1/tt1%3A1%3A1";
  function spoken(res, tag, language, episode = "02") {
    const item = stream(res, tag);
    item.description = item.description.replace("E02.", `E${episode}.${language}.`);
    item.behaviorHints.filename = item.description;
    return item;
  }

  test("an old pick in the wrong language is replaced, and a matching pick is reused", async () => {
    const english = spoken(2160, "AAA", "ENGLISH");
    const french = spoken(1080, "BBB", "FRENCH");
    const current = spoken(2160, "AAA", "ENGLISH", "01");
    current.url = "https://example.test/current";
    const h = nextHarness({ streams: [english, french], current, quality: "2160" });
    h.ctx.location.hash = key;
    await h.veraNext.start(key, { playbackId: "p" });
    assert.equal(h.veraNextApp.peek("p").item.st.url, english.url);
    assert.equal(h.veraNextApp.peek("p", { heard: "French" }), null);
    const fresh = await h.veraNextApp.peekAsync(2000, { playbackId: "p", heard: "French" });
    assert.equal(fresh?.item.st.url, french.url);
    const encoded = h.encoded.length;
    assert.equal(await h.veraNextApp.peekAsync(2000, { playbackId: "p", heard: "French" }), fresh);
    assert.equal(h.encoded.length, encoded);

    const already = nextHarness({ streams: [french], current, quality: "2160" });
    already.ctx.location.hash = key;
    await already.veraNext.start(key, { playbackId: "p" });
    const prepared = already.veraNextApp.peek("p");
    assert.equal(await already.veraNextApp.peekAsync(2000, { playbackId: "p", heard: "French" }), prepared);
  });

  test("the language heard is weighed as Play weighs it: it never beats the viewer's speed limit", async () => {
    const english = spoken(2160, "AAA", "ENGLISH"), french = spoken(720, "BBB", "FRENCH.ENGLISH");
    const current = spoken(2160, "AAA", "ENGLISH", "01");
    current.url = "https://example.test/current";
    english.description += " 20 Mbps";
    // (nothing fits a limit of 10: the one nearest to it, not the French one at 45)
    for (const [rate, want] of [["45 Mbps", english], ["8 Mbps", french]]) {
      const h = nextHarness({ streams: [english, { ...french, description: `${french.description} ${rate}` }], current, quality: "2160" });
      Object.assign(h.ctx.settings, { veraMaxRate: "10" });
      h.ctx.location.hash = key;
      const got = await h.veraNextApp.peekAsync(2000, { playbackId: "p", heard: "French" });
      assert.equal(got?.item.st.url, want.url, `French at ${rate}, limit 10`);
    }
  });

  test("an earlier decoder failure keeps a working HTTP link out of Play Next and its retries", async () => {
    const one = spoken(2160, "AAA", "ENGLISH"), two = spoken(1080, "BBB", "ENGLISH");
    const h = nextHarness({ streams: [one, two], quality: "2160" });
    h.ctx.location.hash = key;
    await h.veraNext.start(key, { playbackId: "p" });
    const old = h.veraNextApp.peek("p");
    assert.equal(old.item.st.url, one.url);
    h.veraLast.invalidateRoute(old.videoId, old.hash, "v1", "broken");
    const fresh = await h.veraNextApp.peekAsync(2000, { playbackId: "p" });
    assert.equal(fresh?.item.st.url, two.url);
    assert.ok(fresh.pool.every((x) => x.st.url !== one.url));
    assert.ok(fresh.spares.every((x) => x.st.url !== one.url));
    h.veraLast.invalidateRoute(fresh.videoId, fresh.hash, "v1", "broken");
    assert.equal(await h.veraNextApp.peekAsync(2000, { playbackId: "p" }), null);
  });

  test("a spare that failed after the pick was made isn't handed over with it", async () => {
    for (const fails of [false, true]) {
      const h = nextHarness({ streams: [spoken(2160, "AAA", "ENGLISH"), spoken(1080, "BBB", "ENGLISH")], quality: "2160" });
      h.ctx.location.hash = key;
      await h.veraNext.start(key, { playbackId: "p" });
      const ready = h.veraNextApp.peek("p"), spare = ready.spares[0];
      assert.ok(spare);
      if (fails) h.veraLast.invalidateRoute(ready.videoId, spare.st.deepLinks.player, "v1", "broken");
      assert.equal(h.veraNextApp.commit(ready), ready.hash);
      assert.equal(h.ctx.quickPlay.spares.length, fails ? 0 : 1);
    }
  });

  test("one failed link among many copies: what's saved is read a few times, not once for each copy", async () => {
    const many = Array.from({ length: 60 }, (_, i) => spoken(1080, `C${i}`, "ENGLISH"));
    const h = nextHarness({ streams: many, quality: "2160" });
    h.ctx.location.hash = key;
    await h.veraNext.start(key, { playbackId: "p" });
    const first = h.veraNextApp.peek("p");
    h.veraLast.invalidateRoute(first.videoId, first.hash, "v1", "broken");
    let reads = 0;
    const { get } = h.ctx.store;
    h.ctx.store.get = (...a) => { reads++; return get(...a); };
    const fresh = await h.veraNextApp.peekAsync(2000, { playbackId: "p" });
    assert.ok(fresh && fresh.hash !== first.hash);
    assert.ok(reads < 20, `${reads} reads`);
  });
});

describe("REV 132 Play Next picker fixes", () => {
  test("automatic next-episode probes stay within the quality limit; the Quality menu still gets every tier", async () => {
    const streams = [stream(2160, "A"), stream(1080, "B"), stream(720, "C"), stream(720, "D")];
    const dead = { [streams[2].url]: "dead (HTTP 404)", [streams[3].url]: "dead (HTTP 404)" };
    const gone = nextHarness({ streams, verdicts: dead });
    assert.equal(await gone.veraNext.prepare(gone.key), true, "a 404 isn't retried");
    assert.deepEqual([...gone.probed].sort(), [streams[2].url, streams[3].url], "a 720p limit never probes 1080p or 2160p");
    assert.equal(gone.veraNext.ready, null, "nothing past the limit is picked when the 720p links are gone");

    const ok = nextHarness({ streams, verdicts: { [streams[2].url]: "dead (HTTP 404)" } });
    assert.equal(await ok.veraNext.prepare(ok.key), true);
    assert.equal(ok.veraNext.ready.item.st.url, streams[3].url, "the next 720p one that answers");
    assert.ok(ok.probed.every((u) => /\/720\//.test(u)));
    const tiers = new Set(ok.veraNext.ready.pool.map((x) => x.d.res));
    assert.deepEqual([...tiers].sort((a, b) => a - b), [720, 1080, 2160], "Episode 2's Quality menu keeps 1080p and 2160p");

    // nothing within the limit: the lowest resolution listed, as choose() takes it
    const high = [stream(2160, "A"), stream(1080, "B"), stream(1080, "E")];
    const low = nextHarness({ streams: high, verdicts: { [high[1].url]: "dead (HTTP 404)", [high[2].url]: "dead (HTTP 404)" } });
    await low.veraNext.prepare(low.key);
    assert.ok(low.probed.length > 0 && low.probed.every((u) => /\/1080\//.test(u)), "never jumps to 2160p");
    assert.equal(low.veraNext.ready, null);
  });

  test("a passing probe outage (HTTP 429/5xx, no answer) is retried; a dead link isn't", async () => {
    const streams = [stream(720, "C"), stream(720, "D")];
    for (const [why, ok] of [["dead (HTTP 503)", false], ["dead (HTTP 429)", false], ["dead (no answer)", false], ["dead (HTTP 404)", true], ["a short clip, not the file", true]]) {
      const h = nextHarness({ streams, verdicts: { [streams[0].url]: why, [streams[1].url]: "dead (HTTP 404)" } });
      assert.equal(await h.veraNext.prepare(h.key), ok, why);
    }
    // the probe helper itself
    const { veraLink } = vm.runInNewContext(pickerSrc() + "\n" + exportsOf, pickerCtx({ setTimeout, clearTimeout }));
    const items = streams.map((st) => ({ st }));
    const verdict = { [streams[0].url]: "dead (HTTP 502)", [streams[1].url]: "" };
    veraLink.checkKnown = (item) => Promise.resolve(verdict[item.st.url]);
    const info = {};
    const good = await veraLink.first(items, new Set(), null, 0, null, info);
    assert.equal(good, items[1]);
    assert.equal(info.transient, true);
    const quiet = {};
    verdict[streams[0].url] = "dead (HTTP 404)";
    await veraLink.first(items, new Set(), null, 0, null, quiet);
    assert.equal(quiet.transient, undefined);
    assert.equal(await veraLink.first(items, new Set(), null, 0), items[1], "info stays optional");
  });

  test("an on-demand pick publishes Episode 2's Quality tiers with it, within the deadline, and nothing after", async () => {
    const streams = [stream(2160, "A"), stream(1080, "B"), stream(720, "C"), stream(720, "D")];
    const accelFor = (deadlineAt) => ({ onDemand: true, deadlineAt, listen: (fn) => { fn(); return () => {}; } });
    const h = nextHarness({ streams });
    assert.equal(await h.veraNext.prepare(h.key, "v1", { accel: accelFor(Date.now() + 8000) }), true);
    const ready = h.veraNext.ready;
    assert.deepEqual([...new Set(ready.pool.map((x) => x.d.res))].sort((a, b) => a - b), [720, 1080, 2160]);
    const count = h.encoded.length;
    await flush(); await flush();
    assert.equal(h.encoded.length, count, "no detached pool write after ready");
    assert.equal(h.veraNext.ready.pool, ready.pool);

    // a deadline too close: the pick and its spares only
    const late = nextHarness({ streams });
    await late.veraNext.prepare(late.key, "v1", { accel: accelFor(Date.now() + 500) });
    assert.ok(late.veraNext.ready, "still published");
    assert.deepEqual([...new Set(late.veraNext.ready.pool.map((x) => x.d.res))], [720]);
    const lateCount = late.encoded.length;
    await flush(); await flush();
    assert.equal(late.encoded.length, lateCount);
    const src = block(plugin, "      if (accel.onDemand) {\n        // (REV 132)", "      log(\"next episode picked:\"");
    assert.ok(src.indexOf("await addTiers(") < src.indexOf("this.ready = readyObj"), "tiers before ready");
    assert.doesNotMatch(src, /buildPool\([^)]*\)\.then/);
  });

  test("a coarse binge group in the wrong language gives way; unlabeled (Torrentio) streams keep it", () => {
    const { veraPick, describeStream } = vm.runInNewContext(pickerSrc() + "\n" + exportsOf, pickerCtx());
    const row = (tag, bingeGroup, lang = "") => {
      const st = { name: "Torrentio 1080p", description: `Show.S01E02.1080p.WEB.x264-${tag}.mkv${lang}`, url: `https://example.test/${tag}`, behaviorHints: { bingeGroup, filename: `Show.S01E02.1080p.WEB.x264-${tag}.mkv` } };
      return { st, torrent: false, hint: { infoHash: null, filename: st.behaviorHints.filename, bingeGroup }, d: describeStream(st.name, `${st.name}\n${st.description}`) };
    };
    const memory = { infoHash: null, filename: null, bingeGroup: "torrentio|1080p", langs: ["English"], res: 1080 };
    const ita = row("ITA", "torrentio|1080p", "\n🇮🇹");
    const eng = row("ENG", "torrentio|1080p|other", "\n🇬🇧");
    const pick = veraPick.choose([ita, eng], memory, { desiredLangs: ["English"] });
    assert.equal(pick.item, eng, "the English stream, not the Italian one in the old binge group");
    // the group in the right language still wins
    const engGroup = row("ENG2", "torrentio|1080p", "\n🇬🇧");
    assert.equal(veraPick.choose([ita, eng, engGroup], memory, { desiredLangs: ["English"] }).item, engGroup);
    // no language tags anywhere: the binge group as before
    const plainA = row("PA", "torrentio|1080p");
    const plainB = row("PB", "torrentio|1080p|other");
    const kept = veraPick.choose([plainB, plainA], memory, { desiredLangs: ["English"] });
    assert.equal(kept.item, plainA);
    assert.equal(kept.how, "same");
    // Episode 1 had no language either
    assert.equal(veraPick.choose([plainB, plainA], { ...memory, langs: [] }, {}).item, plainA);
  });
});

describe("REV 132 Play Next hand-over (findStream, nextLinkFor)", () => {
  function findStreamHarness() {
    const calls = [];
    const ctx = {
      location: { hash: "#/player/ep1" },
      history: {
        state: { usr: null, key: "k1", idx: 4 },
        pushState(state, _t, url) { calls.push(["push", url, state]); ctx.history.state = state; ctx.location.hash = url; },
        replaceState(state, _t, url) { calls.push(["replace", url, state]); ctx.history.state = state; ctx.location.hash = url; },
      },
      PopStateEvent: class { constructor(type, init) { this.type = type; this.state = init && init.state; } },
      window: { dispatchEvent: (e) => calls.push(["event", e.type]) },
      setTimeout: (fn) => fn(), Date, Math, Number, String, Promise, Array,
      core: () => ({ getState: async () => null }),
      streamHints: () => ({}),
    };
    const api = vm.runInNewContext(`
      ${block(plugin, "  function navigate(path) {", "\n  }\n")}
      }
      ${block(plugin, "    async function findStream(", "\n    // -------")}
      ({ findStream, navigate })`, ctx);
    return { ...api, calls, ctx };
  }
  const media = { type: "series", metaId: "tt1", videoId: "tt1:1:2", hints: {} };

  test("findStream({ replace: true }) replaces the player in history and sends navigate()'s popstate", async () => {
    const h = findStreamHarness();
    assert.equal(await h.findStream(media, () => false, { replace: true }), null);
    assert.deepEqual(h.calls.map((c) => c.slice(0, 2)), [["replace", "#/detail/series/tt1/tt1%3A1%3A2"], ["event", "popstate"]]);
    assert.equal(h.calls[0][2].idx, 4, "the same place in history");
    assert.equal(h.ctx.navigate?.veraLast?.hash ?? h.navigate.veraLast.hash, "#/detail/series/tt1/tt1%3A1%3A2");
    // A lookup with no existing native player pushes a new entry.
    const g = findStreamHarness();
    await g.findStream(media, () => false);
    assert.deepEqual(g.calls.map((c) => c.slice(0, 2)), [["push", "#/detail/series/tt1/tt1%3A1%3A2"], ["event", "popstate"]]);
    assert.equal(g.calls[0][2].idx, 5);
    // the export hands the option on
    assert.match(plugin, /findStream: \(media, stillWanted, opts\) => watchParty\.findStream\(media, stillWanted, opts\),/);
    assert.match(plugin, /const stream = await findStream\(media, current, \{ replace: !!releaseRoute, mayOpen: wanted \}\);/);
  });

  function nextLinkHarness() {
    const found = [];
    const win = { __dxbi: {
      streamHints: () => ({ infoHash: "a".repeat(40), filename: "Show.S01E01.mkv", bingeGroup: "torrentio|1080p", quality: "1080p" }),
      findStream: async (m, _still, opts) => { found.push({ m, opts }); return { link: "/player/ep2", fallback: true }; },
    } };
    const api = createPluginAdapter({ win });
    const { nextLinkFor } = createRetryCloseController({
      tv: {}, native: {}, api, session: createPlaybackSession(),
      core: () => ({}), dispatch() {}, playerState: async () => ({}),
      note() {}, toast() {}, isPhone: true, stopPartyPoll() {},
      discardNextRoute() {}, startHandoff() {}, nextLink, isAiredNext,
      loc: { hash: "#/player/ep1" }, hist: { back() {} }, nav: { onLine: true }, win,
    });
    return { nextLinkFor, found };
  }
  const state = (nextVideo) => ({ selected: { metaRequest: { path: { type: "series", id: "tt1" } }, stream: { url: "https://x/1" } },
    nextVideo: { deepLinks: { player: "#/player/stremio-ep2" }, ...nextVideo } });

  test("nextLinkFor: an aired episode only, by binge group and quality, never Episode 1's own file", async () => {
    const h = nextLinkHarness();
    assert.equal(await h.nextLinkFor(state({ id: "tt1:1:2", upcoming: true })), null);
    assert.equal(await h.nextLinkFor(state({ id: "tt1:1:2", released: new Date(Date.now() + 864e5).toISOString() })), null);
    assert.equal(await h.nextLinkFor({ selected: {}, nextVideo: null }), null);
    assert.equal(h.found.length, 0, "findStream isn't asked for an episode that isn't out");
    assert.equal(await h.nextLinkFor(state({ id: "tt1:1:2", released: "2020-01-01T00:00:00Z" })), "#/player/ep2");
    assert.equal(h.found.length, 1);
    assert.deepEqual({ ...h.found[0].m.hints }, { bingeGroup: "torrentio|1080p", quality: "1080p" });
    assert.equal(h.found[0].m.hints.infoHash, undefined);
    assert.equal(h.found[0].m.hints.filename, undefined);
    assert.deepEqual({ ...h.found[0].opts }, { replace: true, timeoutMs: 8000, nextEpisode: true });
  });
});

describe("REV 132 TV Play, phone Restart and Quality checks", () => {
  test("the TV's Play picks only this episode's files; its list still gets every stream", async () => {
    // (a named title: P0-A's check at Play treats a nameless one as unknown, which 18+ off never plays)
    const meta = { type: "Ready", content: { name: "Show", videos: [
      { id: "tt1:1:1", season: 1, episode: 1, title: "Pilot" },
      { id: "tt1:1:2", season: 1, episode: 2, title: "Second" },
    ] } };
    const st = (res, file) => ({ name: `Vera ${res}p`, description: file, url: `https://example.test/${file}`, behaviorHints: { filename: file }, deepLinks: { player: `#/player/${file}` } });
    const run = async (streams) => {
      const taken = [];
      const played = [];
      const toasts = [];
      const ctx = pickerCtx({
        __VERA_TARGET__: "tv", IN_TV: true, location: { hash: "#/detail/series/tt1/tt1:1:2" },
        setTimeout: (fn) => fn(), clearTimeout() {},
        core: () => ({ getState: async (key) => (key === "meta_details"
          ? { selected: { streamPath: { id: "tt1:1:2" } }, metaItem: { content: meta }, streams: [{ addon: { manifest: { name: "Streams" } }, content: { type: "Ready", content: streams } }] }
          : null) }),
        veraTvList: { take: (state, items) => taken.push(items) },
        navigate: () => {},
      });
      ctx.window.__dxbiTv = { toast: (t) => toasts.push(t) };
      const qp = vm.runInNewContext(`${pickerSrc()}
        veraLink.first = async (items) => items[0];
        ({ ${block(plugin, "    async run() {\n      const hash = location.hash;", "    // Vera: the cover over the title's page")} })`, ctx);
      Object.assign(qp, { videoOf: () => ({ type: "series", id: "tt1", videoId: "tt1:1:2" }), memory: () => null, status() {}, veraCover() {}, play: (item) => played.push(item) });
      await qp.run();
      return { qp, taken, played, toasts };
    };
    // only Episode 1's files are listed for Episode 2: Play doesn't start one of them
    const wrong = await run([st(2160, "Show.S01E01.2160p.mkv"), st(1080, "Show.S01E01.1080p.mkv")]);
    assert.equal(wrong.played.length, 0);
    assert.deepEqual(wrong.toasts, ["Pick a stream from the list"]);
    // with Episode 2's own: that one, its spares from the same strict list, and the TV's list with everything listed
    const mixed = await run([st(2160, "Show.S01E01.2160p.mkv"), st(1080, "Show.S01E02.1080p.mkv"), st(720, "Show.S01E02.720p.mkv")]);
    assert.equal(mixed.played[0].st.behaviorHints.filename, "Show.S01E02.1080p.mkv");
    assert.ok(mixed.qp.spares.every((x) => /S01E02/.test(x.st.behaviorHints.filename)));
    assert.equal(mixed.taken.length, 1);
    const run_ = block(plugin, "    async run() {\n      const hash = location.hash;", "    // Vera: the cover over the title's page");
    assert.match(run_, /veraStreamPicker\.prepareStreams\(\{[\s\S]{0,250}keepHidden: false, requirePlayerLink: true/);
    assert.match(run_, /const sel = veraStreamPicker\.selectStreams\(\{/);
    assert.match(run_, /veraPick\.spares\(pickItems, picked\.item, pickedOpts\)/);
    assert.match(run_, /this\.spares = veraPick\.spares\(pickItems\.filter/);
    assert.match(run_, /veraTvList\.take\(lastState, veraStreamRules\.keep\(lastItems\), pickedOpts\);/);
  });

  test("the phone's Restart ({ fromStart: true }) is a fresh start: Prefer streams with beats last time's stream", () => {
    const streams = block(plugin, '      async streams(field = "meta_details") {', "        const choice = sel.choice;");
    assert.match(streams, /const veraFromStart = !!\(arguments\[1\] && arguments\[1\]\.fromStart\);/);
    assert.match(streams, /const veraResuming = !veraFromStart && !!\(veraLibSt && /);
  });

  function qualityApi({ first, switched }) {
    const items = [720, 720, 1080].map((res, i) => ({ st: { deepLinks: { player: `#/player/${i}` } }, d: { res, source: "WEB" }, torrent: false }));
    const chooseOpts = [];
    const ctx = {
      phoneStreams: { items, options: { torrents: true, limit: 2160, desiredLangs: ["Italian"] }, state: { selected: { streamPath: { id: "tt1:1:2" } }, metaItem: readyMeta({ id: "tt1" }) } },
      veraLink: { first },
      veraLast: { switched },
      veraPick: { playable: () => true, order: (l) => l, choose: (l, _m, o) => { chooseOpts.push(o); return { item: l[0] }; } },
      veraStreamPicker: { probeFirst: (list) => first(list) },
      isUsableStream: () => true,
      quickPlay: { label: () => "" },
      String,
      ...adultCtx(),
    };
    const api = vm.runInNewContext(`({
      ${block(plugin, "    veraStreamChoices: (videoId, playing) => {", "    // Vera: the episode's streams in Best match's order")}
      ${block(plugin, "    veraQualityLink: async (link", "    } : {}),\n    saveYear")}
    })`, ctx);
    return { api, items, chooseOpts };
  }

  test("veraQualityLink({ exact: true }) checks that stream alone and keeps nothing; Quality still falls back", async () => {
    const probes = [];
    const kept = [];
    const { api, items } = qualityApi({ first: async (list) => { probes.push(list); return null; }, switched: (x) => kept.push(x) });
    assert.equal(await api.veraQualityLink("#/player/0", { exact: true }), null);
    assert.equal(probes[0].length, 1, "no same-quality fallback");
    assert.equal(probes[0][0], items[0]);
    const ok = qualityApi({ first: async (list) => { probes.push(list); return list[list.length - 1]; }, switched: (x) => kept.push(x) });
    assert.equal(await ok.api.veraQualityLink("#/player/0", { exact: true }), "#/player/0");
    assert.equal(kept.length, 0, "an automatic retry isn't kept as the viewer's choice");
    // the Quality menu (no options): its tier's others, and kept
    assert.equal(await ok.api.veraQualityLink("#/player/0"), "#/player/1");
    assert.equal(probes[2].length, 2);
    assert.equal(probes[2][0], ok.items[0]);
    assert.equal(probes[2][1], ok.items[1]);
    assert.equal(kept.length, 1);
    assert.match(page, /api\.streams\.qualityLink\(link, \{ exact: true \}\)/);
    assert.match(page, /api\.streams\.qualityLink\(veraSwitch\)/, "a Quality switch still checks its tier's others");
  });

  test("veraStreamChoices picks each tier in the viewer's languages", () => {
    const { api, chooseOpts } = qualityApi({ first: async () => null, switched() {} });
    api.veraStreamChoices("tt1:1:2", "#/player/9");
    assert.ok(chooseOpts.length > 0);
    for (const o of chooseOpts) assert.deepEqual([...o.desiredLangs], ["Italian"]);
  });
});

describe("REV 132 Watch Party scoped to its playback", () => {
  test("the host waits for matching native playback and player state before announcing a new episode", async () => {
    const source = block(plugin, "    const local = {", "    // Party: membership, shared timeline, sync engine");
    const location = { hash: "#/player/episode-2" };
    const route = () => "player";
    const state = (id) => ({ selected: { streamRequest: { path: { type: "series", id } } } });
    let player = state("episode-1");
    const tv = { partyVideo: { hash: "#/player/episode-1", videoId: "episode-1" } };
    const local = vm.runInNewContext(source + "\nlocal", {
      IN_TV: true,
      location,
      currentRoute: route,
      window: { __dxbiTv: tv },
      core: () => ({ getState: async () => player }),
      streamHints: () => ({}),
    });
    assert.equal(local.findVideo(), null);
    await local.refreshMedia();
    assert.equal(local.videoId(), null);
    tv.partyVideo = { hash: location.hash, videoId: "episode-2" };
    await local.refreshMedia();
    assert.equal(local.videoId(), null, "the old core selection cannot be cached under the new route");
    player = state("episode-2");
    await local.refreshMedia();
    assert.equal(local.videoId(), "episode-2");
  });

  test("Cancel and rejoining the same party invalidate in-flight stream selection", async () => {
    const follow = block(plugin, "      async follow(media, {", "      addChat(");
    const cancel = block(plugin, '        this.joining.querySelector("button").addEventListener("click", () => {', "        document.body.append(this.joining);");
    const media = { videoId: "episode-2" };
    const navigated = [];
    const lookups = [];
    const ctx = {
      IN_TV: false,
      partyRules: rules,
      note() {},
      local: { videoId: () => "episode-1", hereVideoId: () => "episode-1" },
      ui: { showJoining() {}, hideJoining() {} },
      findStream: (_media, wanted) => new Promise((resolve) => lookups.push({ wanted, resolve })),
      navigate: (link) => navigated.push(link),
      log() {}, setTimeout() {},
      joining: { querySelector: () => ({ addEventListener: (_event, callback) => { ctx.cancel = callback; } }) },
    };
    const party = vm.runInNewContext(`
      const party = { active: true, code: "same-code", links: [], state: {}, ${follow} };
      (function () { ${cancel} }).call({ joining, hideJoining() {} });
      party`, ctx);
    party.state.media = media;
    const cancelled = party.follow(media);
    assert.equal(lookups[0].wanted(), true);
    ctx.cancel();
    assert.equal(lookups[0].wanted(), false);

    const beforeRejoin = party.follow(media);
    party.links = [];
    assert.equal(lookups[1].wanted(), false);
    lookups[0].resolve({ link: "#/player/cancelled" });
    lookups[1].resolve({ link: "#/player/old-membership" });
    await Promise.all([cancelled, beforeRejoin]);
    assert.deepEqual(navigated, []);

    const current = party.follow(media);
    lookups[2].resolve({ link: "#/player/wanted" });
    await current;
    assert.deepEqual(navigated, ["#/player/wanted"]);
  });

  function partyHarness() {
    const controls = [];
    const opened = [];
    const session = createPlaybackSession();
    const ctx = {
      native: { control: (c) => controls.push(c) },
      tv: {},
      window: { __dxbi: { partyInfo: () => null }, Event },
      location: { hash: "#/player/a" },
    };
    const party = createPartyController({
      tv: ctx.tv,
      native: ctx.native,
      api: createPluginAdapter({ win: ctx.window }),
      session,
      onRoute() {},
      startHandoff: () => opened.push(ctx.location.hash),
      checkLateNext() {},
      loc: ctx.location,
      hist: { replaceState() {} },
      win: ctx.window,
    });
    return {
      NativeVideo: party.NativeVideo,
      startPartyPoll: () => { party.startPartyPoll(); party.stopPartyPoll(); },
      setHandoff: (h) => session.setActive(h),
      getHandoff: () => session.getActive(),
      ctx,
      controls,
      opened,
    };
  }

  test("the poll closes only the player it was for", () => {
    const h = partyHarness();
    h.setHandoff({ hash: "#/player/a", playbackId: "p1", started: Date.now() });
    h.ctx.location.hash = "#/library";
    h.startPartyPoll();
    assert.equal(h.getHandoff(), null);
    assert.deepEqual(h.controls.map((c) => ({ ...c })), [{ cmd: "close", playbackId: "p1" }]);
  });

  test("the guest player stays open while resolving the host's next stream", () => {
    const h = partyHarness();
    const playing = { hash: "#/player/a", playbackId: "p1", started: Date.now() };
    h.setHandoff(playing);
    const hold = h.ctx.tv.holdPartyRoute({ type: "series", metaId: "tt1", videoId: "tt1:1:2" });
    h.ctx.location.hash = "#/detail/series/tt1/tt1%3A1%3A2";
    assert.equal(hold.current(), true);
    h.startPartyPoll();
    assert.equal(h.getHandoff(), playing);
    assert.deepEqual(h.controls.map(({ cmd, playbackId, on }) => [cmd, playbackId, on]), [["party", "p1", false]]);
    h.ctx.location.hash = "#/library";
    assert.equal(hold.current(), false);

    const next = partyHarness();
    next.setHandoff(playing);
    next.ctx.location.hash = "#/player/b";
    next.startPartyPoll();
    assert.deepEqual(next.opened, ["#/player/b"]);
    assert.deepEqual(next.controls, []);
  });

  test("NativeVideo's controls carry its playback", async () => {
    const h = partyHarness();
    const v = new h.NativeVideo("p7");
    assert.equal(v.readyState, 0);
    v.update(0, 0, false, true, 1);
    assert.equal(v.readyState, 0);
    v.update(100, 1000, false, false, 1);
    assert.equal(v.readyState, 4);
    v.currentTime = 12.5;
    v.playbackRate = 1.5;
    await v.play();
    v.pause();
    assert.deepEqual(h.controls.map((c) => ({ ...c })), [
      { cmd: "seek", playbackId: "p7", ms: 12500 },
      { cmd: "rate", playbackId: "p7", rate: 1.5 },
      { cmd: "play", playbackId: "p7" },
      { cmd: "pause", playbackId: "p7" },
    ]);
    assert.equal(new h.NativeVideo().playbackId, "");
    assert.match(page, /tv\.partyVideo = new NativeVideo\(playback\.playbackId, hash, videoId\);/);
    const resume = block(page, "  async function resumePlayback()", "\n  function onRoute()");
    assert.match(resume, /\} else \{\n\s+tv\.partyVideo = new NativeVideo\(info\.playbackId, info\.hash, info\.videoId\);\n\s+startPartyPoll\(\);/);
  });

  test("onPartyTick drops Android ticks from another playback, and keeps iOS's (no playbackId)", () => {
    const h = partyHarness();
    const ticks = [];
    h.ctx.tv.partyVideo = { update: (...a) => ticks.push(a) };
    const tick = (pid) => h.ctx.tv.onPartyTick(1000, 60000, false, false, 1, pid);
    tick("p1"); // no handoff
    h.setHandoff({ playbackId: "p1", pending: true });
    tick("p1"); // pending
    h.setHandoff({ playbackId: "p2" });
    tick("p1"); // another playback
    assert.equal(ticks.length, 0);
    tick("p2");
    assert.equal(ticks.length, 1);
    h.setHandoff(null);
    tick(undefined); // iOS
    tick("");
    assert.equal(ticks.length, 3);
  });
});
