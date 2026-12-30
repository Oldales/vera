// Formerly vera/test/rev124-tv-playback.test.mjs (REV 124)
// REV 124: the TV's player as the phone's. A stream that can't play goes on down Best match's whole order (the title
// page's list the TV keeps, veraTvList), the stream that played is kept for Play and Resume next time (veraPlayed),
// Vera picks the next episode (veraNextTick / veraNextLink) and Stremio's own skip times are asked for (veraTvSkipGaps).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { repoRoot } from "../repo.mjs";

const page = join(repoRoot, "tv/app/src/main/assets/dxbi-tv.js");
const pluginPath = join(repoRoot, "dxbi.plugin.js");
const hasEsbuild = existsSync(join(repoRoot, "node_modules", "esbuild"));
const text = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const block = (js, from, to) => {
  const a = js.indexOf(from);
  const b = js.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `block ${from.trim()} … ${to.trim()}`);
  return js.slice(a, b);
};

// closeHandoff as the TV runs it (PHONE false, no phone engine)
function tvCloses(dx, state) {
  const replaced = [];
  const toasts = [];
  const started = [];
  let backCalls = 0;
  let pendingClose = null;
  const location = {
    hash: "#/player/a",
    href: "https://vera.local/#/player/a",
    replace: (link) => { replaced.push(link); location.hash = link; },
  };
  const win = {
    location,
    history: { back() { backCalls++; } },
    navigator: { onLine: true },
    document: { querySelectorAll: () => [] },
    addEventListener() {},
    __dxbi: { veraLinkVerdict: async () => "allow", veraViewer: () => "v1", veraPlayNote() {}, veraQualityLink: async (link) => link, ...dx },
    __dxbiEngine: undefined,
  };
  const native = {
    activePlayback: () => null,
    takePendingClose: () => { const r = pendingClose; pendingClose = null; return r; },
    play: (json) => started.push(JSON.parse(json)),
    control() {},
    veraOfferOtherApp() { throw new Error("a TV offers no other app"); },
  };
  const session = createPlaybackSession();
  const tv = {};
  const host = { raw: {}, capabilities: { phone: false }, callbacks: { dismissTorrentPrompt() {} }, native };
  const hub = {
    core: () => ({
      getState: async (model) => {
        if (model === "ctx") return { profile: { settings: {} } };
        return typeof state === "function" ? state(location.hash) : state || {};
      },
      dispatch() {},
    }),
  };
  const ctrl = createPlaybackHandoff({
    host, hub, tv, readSettings: () => ({}), toast: (t) => toasts.push(t), session, win,
  });
  const waitIdle = async () => {
    for (let i = 0; i < 40 && session.getActive(); i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 15));
  };
  const runner = {
    setHandoff: (h) => { session.promotePlaying(h); if (h) location.hash = h.hash; },
    open: async () => {
      ctrl.onRoute();
      for (let i = 0; i < 40 && session.getPhase() === "preparing"; i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 10));
    },
    close: async () => { tv.playerClosed(); await waitIdle(); },
    progress: (t, d, id) => tv.onProgress(t, d, false, id),
    resume: async () => { await ctrl.resumePlayback(); await waitIdle(); },
  };
  const finish = (playback, fields) => {
    pendingClose = JSON.stringify({
      hash: playback.hash, playbackId: playback.playbackId, durationMs: 3600000, timeMs: 0, ended: false, next: false, ...fields,
    });
    return runner.close();
  };
  const close = async (h, fields) => {
    runner.setHandoff(h);
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn) => realSetTimeout(fn, 0);
    try {
      await finish(h, fields);
      await new Promise((r) => realSetTimeout(r, 20));
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  };
  const resume = (fields) => { pendingClose = JSON.stringify(fields); return runner.resume(); };
  return { runner, close, finish, resume, replaced, toasts, started, backCalls: () => backCalls };
}

test("a TV: a stream that can't play goes on to the next of Best match's order, and says so as a TV", async () => {
  const played = [], retried = [];
  const { close, replaced, toasts } = tvCloses({
    veraPlayed: (ok, failed) => { played.push([ok, failed]); return { videoId: "tt1", manual: false }; },
    veraRetried: (link) => retried.push(link),
  });
  await close({ hash: "#/player/a", playbackId: "p1", viewer: "v1", videoId: "tt1", veraRelease: "4K HEVC",
    veraNext: ["#/player/a", "#/player/b", "#/player/c"], veraTried: [], veraNextTraits: {}, veraFailedTraits: null },
  { error: "this TV can't decode its picture or sound", veraFailed: "ERROR_CODE_DECODING_FAILED" });
  assert.deepEqual(replaced, ["#/player/b"], "the next one not tried yet, not dx.bi's single spare");
  assert.deepEqual(retried, ["#/player/b"], "kept for next time once it plays");
  assert.deepEqual(played, [[false, true]], "the one that failed is forgotten");
  assert.ok(toasts.some((t) => /couldn't play on this TV\. Trying the next one/.test(t)), toasts.join(" | "));
  assert.ok(!toasts.some((t) => /this phone/.test(t)));
});

test("a TV uses the larger of native and page playback time on a normal close", async () => {
  const played = [];
  const { close } = tvCloses({ veraPlayed: (ok, failed) => { played.push([ok, failed]); return null; } });
  const handoff = { hash: "#/player/a", playbackId: "p1", viewer: "v1", videoId: "tt1", veraNext: [], veraTried: [] };
  await close({ ...handoff }, { timeMs: 50000, veraNativePlayedMs: 9999, veraRendered: true });
  await close({ ...handoff }, { timeMs: 50000, veraNativePlayedMs: 10000, veraRendered: true });
  await close({ ...handoff, veraPlayedMs: 11000 }, { veraNativePlayedMs: 9000, veraRendered: true });
  assert.deepEqual(played, [[false, false], [true, false], [true, false]]);
});

test("a TV: Vera picks the next episode from the player's progress, and plays that pick on Next", async () => {
  const ticks = [];
  const { runner, close, replaced } = tvCloses({
    veraNextTick: (t, d) => ticks.push([t, d]),
    veraNextLink: () => "#/player/next-pick",
    veraLinkVerdict: async () => "allow",
    veraPlayed: () => null,
    phone: { veraNextTick() { throw new Error("the phone's"); }, veraNextLink() { throw new Error("the phone's"); } },
  });
  runner.setHandoff({ hash: "#/player/a", playbackId: "p1", viewer: "v1", videoId: "tt1:1:1", veraNext: [], veraTried: [] });
  runner.progress(2100000, 2400000, "p1");
  assert.deepEqual(ticks, [[2100000, 2400000]]);
  await close({ hash: "#/player/a", playbackId: "p1", viewer: "v1", videoId: "tt1:1:1", veraNext: [], veraTried: [] }, { next: true, timeMs: 2300000 });
  assert.deepEqual(replaced, ["#/player/next-pick"]);
});

test("the TV page asks the plugin which stream is playing, and for Stremio's skip times, as the phone's player does", () => {
  const js = text(page);
  assert.match(js, /if \(!PHONE && api\.streams\.hasTvPlaying\(\)\) \{\s+try \{ await api\.streams\.tvPlaying\(videoId, hash,/);
  assert.match(js, /if \(!nativeSkips && api\.diagnostics\.hasTvSkipGaps\(\) && videoId/);
  assert.match(js, /native\.control\(\{ cmd: "skips", playbackId: playback\.playbackId, source: "stremio", list \}\)/);
  assert.doesNotMatch(js, /retrying = PHONE/);
  assert.doesNotMatch(js, /PHONE && (?:dx|api\.streams)\?\.(?:veraStream(?:Order|Traits|Rates)|order|traits|rates)/);
  // (the plugin: the TV's list, its Play keeping to last time's stream, and the exports dxbi-tv.js calls)
  const plugin = text(pluginPath);
  const run = block(plugin, "    async run() {", "    // Vera: the cover over the title's page");
  assert.match(run, /const sel = veraStreamPicker\.selectStreams\(\{[\s\S]{0,400}hints: \{ useLastStream: true \}/);
  assert.match(plugin, /veraTvPlaying: \(videoId, link, playback\) => veraTvList\?\.playing\(videoId, link, playback\),/);
  assert.match(plugin, /steps\.push\(\(\) => \{ if \(veraTvList\) veraTvList\.ensure\(\); \}\)/);
});

test("built for the TV, the page keeps the hand-over and the plugin keeps the TV's list; the phone's plugin leaves it out", { skip: !hasEsbuild && "node_modules/esbuild not installed" }, async () => {
  const { buildTargetInMemory } = await import("../../build-bundles.mjs");
  const tv = await buildTargetInMemory("tv");
  const mobile = await buildTargetInMemory("mobile");
  assert.ok(tv["dxbi-tv.js"].includes("function veraFailOrder("), "veraRetryStream isn't stripped from the TV's page");
  assert.ok(tv["dxbi.plugin.js"].includes("veraTvList.ensure()"));
  assert.ok(tv["dxbi.plugin.js"].includes("build(state) {"));
  assert.ok(!mobile["dxbi.plugin.js"].includes("veraTvList.take(lastState"), "the phone's plugin has no TV Play");
});

function tvPlugin(overrides = {}) {
  const js = text(pluginPath);
  const ctx = {
    __VERA_TARGET__: "tv", IN_TV: true, phoneStreams: null,
    location: { hash: "#/detail/movie/tt1" },
    settings: { quickPlay: true, quickPlayQuality: 2160, quickPlayFallback: "best" },
    quickPlay: { label: () => "1080p" }, log() {},
    currentRoute: () => ctx.location.hash.split("/")[1],
    watchParty: { streamHints: (st) => ({ filename: st.behaviorHints?.filename }) },
    veraPick: { limit: Number },
    veraRuntimeSec: () => ({ runtimeSec: 0, runtimeKnown: false }),
    isUsableStream: () => true,
    store: { get: () => ({}), set: (_key, value) => { ctx.saved = value; } },
    viewers: { key: (key) => key },
    ...overrides,
  };
  const api = vm.runInNewContext([
    block(js, "/* VERA:BEGIN vera/core/episodes.js */", "/* VERA:END vera/core/episodes.js */"),
    block(js, "/* VERA:BEGIN vera/core/adult-safety.js */", "/* VERA:END vera/core/adult-safety.js */"),
    block(js, "/* VERA:BEGIN vera/picker/normalize.js */", "/* VERA:END vera/picker/normalize.js */"),
    block(js, "/* VERA:BEGIN vera/picker/route-health.js */", "/* VERA:END vera/picker/route-health.js */"),
    "const veraLast = createRouteHealth({ isUsable: isUsableStream });",
    "const veraLink = createLinkProber({});",
    "if (typeof veraStreamPicker === 'undefined') var veraStreamPicker = { prepareStreams: (opts) => veraNormalizeStreams(opts.rawEntries || [], opts), buildProbeCandidates: (items, pickedItem, opts) => [pickedItem, ...(veraPick.spares ? veraPick.spares(items, pickedItem, opts) : [])], probeFirst: (list, opts) => veraLink.first(list, opts?.bad, opts?.live, opts?.budgetMs, opts?.accel, opts?.info), probeAhead: (item, delayMs, fallback) => veraLink.ahead(item, delayMs, fallback) };",
    block(js, "  const veraTvList =", '  if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop") veraNext.install();'),
    '({ veraTvList, veraLast, veraNextApp, veraNext })',
  ].join("\n"), ctx);
  return { ...api, ctx };
}

const streamItem = (hash) => ({ st: { deepLinks: { player: hash } }, hint: {} });
const flush = () => new Promise(setImmediate);

test("TV stream capture reads again after busy and throttled updates, and notices new options", async () => {
  const timers = [];
  let now = 2000;
  let reads = 0;
  let finishFirst;
  const selected = { streamPath: { id: "tt1" } };
  const initial = { selected, items: [] };
  let state = initial;
  const { veraTvList, ctx } = tvPlugin({
    Date: { now: () => now },
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    core: () => ({ getState: async (key) => {
      if (key !== "meta_details") return null;
      if (++reads === 1) return new Promise((done) => { finishFirst = () => done(initial); });
      return state;
    } }),
  });
  const runTimer = async () => {
    assert.equal(timers.length, 1);
    const { fn, delay } = timers.shift();
    now += delay;
    fn();
    await flush();
  };
  veraTvList.build = (details) => details.items;
  veraTvList.ensure();
  state = { selected, items: [streamItem("#/player/a")] };
  veraTvList.ensure(); // during the initial read
  finishFirst();
  await flush();
  await runTimer();
  assert.equal(ctx.phoneStreams.items[0].st.deepLinks.player, "#/player/a");
  now += 800;
  state = { selected, items: [streamItem("#/player/b")] };
  veraTvList.ensure(); // inside the throttle window, no later sync
  await runTimer();
  assert.equal(ctx.phoneStreams.items[0].st.deepLinks.player, "#/player/b");
  Object.assign(ctx.settings, { quickPlayQuality: 1080, quickPlayFallback: "ask", tvTorrents: true });
  veraTvList.ensure();
  await runTimer();
  assert.equal(ctx.phoneStreams.options.limit, 1080);
  assert.equal(ctx.phoneStreams.options.fallback, "ask");
  assert.equal(ctx.phoneStreams.options.torrents, true);
});

test("TV stream capture reads again while an addon is still loading, with no other sync (seen on the emulator)", async () => {
  const timers = [];
  let now = 2000;
  const selected = { streamPath: { id: "tt1" } };
  let state = { selected, items: [], streams: [{ content: { type: "Loading" } }] };
  const { veraTvList, ctx } = tvPlugin({
    Date: { now: () => now },
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    core: () => ({ getState: async (key) => (key === "meta_details" ? state : null) }),
  });
  veraTvList.build = (details) => details.items;
  veraTvList.ensure(); // the one sync when the page opened
  await flush();
  assert.equal(ctx.phoneStreams.items.length, 0);
  assert.equal(timers.length, 1, "a later read is scheduled while it loads");
  state = { selected, items: [streamItem("#/player/a")], streams: [{ content: { type: "Ready", content: [] } }] };
  const { fn, delay } = timers.shift();
  now += delay;
  fn();
  await flush();
  assert.equal(ctx.phoneStreams.items[0].st.deepLinks.player, "#/player/a");
  assert.equal(timers.length, 0, "nothing more once every addon answered");
  ctx.location.hash = "#/board";
  state = { selected, items: [], streams: [{ content: { type: "Loading" } }] };
  veraTvList.ensure();
  await flush();
  assert.equal(timers.length, 0, "not once the page was left");
});

test("TV Next prepares and hands over the ranked list and records a successful spare as automatic", async () => {
  const current = "#/player/current/streams/meta/series/tt1/tt1:1:1";
  const nextId = "tt1:1:2";
  const streams = ["a", "b", "c", "d"].map((id) => ({ name: id, url: "https://example.test/" + id }));
  const addon = { transportUrl: "https://example.test", manifest: { name: "Streams" } };
  const player = { selected: { metaRequest: { base: "meta", path: { type: "series", id: "tt1" } },
    streamRequest: { path: { id: "tt1:1:1" } }, stream: { name: "cur", url: "https://example.test/cur" } }, nextVideo: { id: nextId },
    metaItem: { type: "Ready", content: { id: "tt1", type: "series", name: "Show" } } };
  const { veraTvList, veraLast, veraNextApp, veraNext, ctx } = tvPlugin({
    location: { hash: current },
    core: () => ({ getState: async (key) => ({ player, ctx: { profile: { addons: [addon] } } })[key] }),
    addonServes: () => true, addonBase: () => addon.transportUrl,
    AbortSignal, fetch: async () => ({ ok: true, json: async () => ({ streams }) }),
    describeStream: () => ({ res: 1080, rate: 8, veraTraits: ["h264"] }),
    veraStreamRules: { hidden: () => false },
    veraPick: { limit: Number, choose: (items) => ({ item: items[0] }), spares: (items) => items.slice(1, 3), order: (items) => items, dedupeKey: () => null },
    window: { core: { encodeStream: async (st) => st.name } },
  });
  const js = text(pluginPath);
  const streamsApi = vm.runInNewContext('({' + block(js, "    veraStreamOrder:", "    veraTraitsOfLabel:") + '})', ctx);
  veraNext.key = current;
  await veraNext.prepare(current);
  const pick = veraNextApp.link();
  assert.equal(ctx.phoneStreams.state.selected.streamPath.id, nextId);
  assert.equal(ctx.phoneStreams.options.limit, 2160);
  assert.equal(ctx.quickPlay.veraSparesVideoId, nextId);
  const order = streamsApi.veraStreamOrder(nextId);
  assert.equal(order.length, 4);
  assert.equal(order[0], pick);
  const spare = order[3];
  assert.equal(streamsApi.veraStreamRates(nextId, [spare])[spare], 8);
  assert.deepEqual(Array.from(streamsApi.veraStreamTraits(nextId, [spare])[spare]), ["h264"]);
  await veraTvList.playing(nextId, pick);
  veraLast.closed(false, true);
  vm.runInNewContext('({' + block(js, "    veraRetried:", "\n    // Vera (REV 124): the TV") + '})', { ...ctx, veraLast }).veraRetried(spare);
  await veraTvList.playing(nextId, spare);
  assert.equal(veraLast.closed(true, false).manual, false);
  assert.equal(ctx.saved[nextId].key, spare.slice(1));
});

test("TV consumes the automatic marker on the next opening", async () => {
  const { veraTvList, veraLast, ctx } = tvPlugin();
  const hash = "#/player/a";
  veraTvList.take({ selected: { streamPath: { id: "tt1" } } }, [streamItem(hash)], {});
  ctx.quickPlay.veraAutoKey = veraLast.key(hash);
  await veraTvList.playing("tt1", hash);
  assert.equal(veraLast.closed(false, false).manual, false);
  await veraTvList.playing("tt1", hash);
  assert.equal(veraLast.closed(false, false).manual, true);
});

test("Quick Play candidates include the addon name on TV and on the computer (Track A M6), with a local identity (M8)", async () => {
  const { createStreamPipeline } = await import("../../picker/index.js");
  const pipeline = createStreamPipeline();
  const groups = [{ addon: { manifest: { name: "Streams" }, transportUrl: "https://streams.test/manifest.json" },
    content: { type: "Ready", content: [streamItem("#/player/a").st] } }];
  const [item] = pipeline.extractRawEntries({ streams: groups });
  assert.equal(item.addon, "Streams");
  assert.equal(item.addonKey, "https://streams.test/manifest.json");
});

test("TV reload restores the stream and saves playback completed before the renderer restarted", async () => {
  const { veraTvList, veraLast, ctx } = tvPlugin();
  const hash = "#/player/recovered";
  const state = { selected: { streamRequest: { path: { id: "tt1" } }, metaRequest: { path: { id: "tt1", type: "movie" } },
    stream: { behaviorHints: { filename: "film.mkv" } } } };
  let result;
  const { resume } = tvCloses({
    veraTvPlaying: (...args) => veraTvList.playing(...args),
    veraPlayed: (...args) => (result = veraLast.closed(...args)),
  }, state);
  await resume({
    hash, playbackId: "p1", viewer: "v1", videoId: "tt1",
    durationMs: 3600000, timeMs: 55000, veraNativePlayedMs: 55000, veraRendered: true,
  });
  assert.equal(result.manual, false);
  assert.equal(ctx.saved.tt1.key, hash.slice(1));
  assert.equal(ctx.saved.tt1.filename, "film.mkv");
});

test("TV Quick Play hands over visible streams and only spends its spares on the same video", async () => {
  const js = text(pluginPath);
  const selected = { streamPath: { id: "tt1" }, metaPath: { id: "tt1", type: "movie" } };
  const streams = ["Visible", "Blocked", "Spare"].map((name) => ({
    addon: { manifest: { name } },
    content: { type: "Ready", content: [{ name, behaviorHints: { filename: "Film.1080p.mkv" }, deepLinks: { player: "#/player/" + name } }] },
  }));
  const mockPick = {
    limit: Number,
    cap: () => 0,
    fits: () => true,
    playable: () => true,
    mineFitsCap: () => true,
    dedupeKey: () => null,
    choose: (items) => ({ item: items[0], how: "best" }),
    spares: (items) => items.filter((x) => x.addon === "Spare"),
    order: (items) => items,
  };
  const { veraLast, ctx } = tvPlugin({
    core: () => ({ getState: async (key) => key === "meta_details" ? { selected, streams, metaItem: { content: { type: "Ready", content: { id: "tt1", type: "movie", name: "Film" } } } } : null }),
    describeStream: () => ({ res: 1080 }),
    veraOnlyThisEpisode() {}, navigate() {},
    veraPick: mockPick,
    setTimeout: (fn) => fn(),
  });
  ctx.settings.veraStreamHide = "Blocked";
  const { createStreamPicker } = await import("../../picker/core.js");
  const { createStreamPipeline } = await import("../../picker/index.js");
  const realPicker = createStreamPicker({ getSettings: () => ctx.settings });
  const realRules = realPicker.veraStreamRules;
  ctx.veraStreamRules = realRules;
  ctx.veraLast = veraLast;
  ctx.veraStreamPicker = createStreamPipeline({
    getSettings: () => ctx.settings,
    picker: {
      ...realPicker,
      veraStreamRules: realRules,
      veraPick: mockPick,
      isUsableStream: () => true,
      selectPlaybackStreams: ({ items, options = {} }) => {
        const visible = realRules.keep(items);
        return { choice: mockPick.choose(visible), options, healthy: visible, canQuickStart: false, cap: 0, net: null, target: 0 };
      },
    },
    routeHealth: veraLast,
    describeStream: ctx.describeStream,
    streamHints: ctx.watchParty.streamHints,
  });
  Object.assign(ctx.quickPlay, vm.runInNewContext('({' + block(js, "    async run() {", "    // Vera: the cover over the title's page") + '})', ctx), {
    videoOf: () => ({ id: "tt1", videoId: "tt1", type: "movie" }),
    status() {}, veraCover() {}, play() {},
    next() { return this.spares.shift()?.addon || ""; },
  });
  const { veraStreamOrder } = vm.runInNewContext('({' + block(js, "    veraStreamOrder:", "    // Vera: how a stream did") + '})', ctx);
  const { veraQuickPlayNext } = vm.runInNewContext('({' + block(js, "    veraQuickPlayNext:", "    veraStreamChoices:") + '})', ctx);
  await ctx.quickPlay.run();
  assert.deepEqual(Array.from(veraStreamOrder("tt1")), ["#/player/Visible", "#/player/Spare"]);

  const requested = [];
  const { close } = tvCloses({
    quickPlayNext() { throw new Error("TV must use the video-scoped fallback"); },
    veraQuickPlayNext: async (id) => { requested.push(id); return veraQuickPlayNext(id); },
  });
  await close({ hash: "#/player/other", playbackId: "p1", viewer: "v1", videoId: "tt2", veraNext: [], veraTried: [] },
    { error: "connection timed out" });
  assert.deepEqual(requested, ["tt2"]);
  assert.equal(ctx.quickPlay.spares.length, 1);
  assert.equal(await veraQuickPlayNext(), "");
  assert.equal(await veraQuickPlayNext("tt1"), "Spare");
});

test("TV opening a late stream recaptures the details and remembers the manual pick", async () => {
  const selected = { streamPath: { id: "tt1" }, metaPath: { id: "tt1", type: "movie" } };
  const hash = "#/player/late";
  const late = { name: "1080p", url: "https://example.test/late", deepLinks: { player: hash } };
  const { veraTvList, veraLast, ctx } = tvPlugin({
    location: { hash },
    core: () => ({ getState: async (key) => key === "meta_details" ? {
      selected, streams: [{ addon: { manifest: { name: "Late addon" } }, content: { type: "Ready", content: [late] } }],
    } : null }),
    veraStreamRules: { keep: (items) => items },
    veraStreamPicker: { prepareStreams: () => [{ st: late, addon: "Late addon", hint: {}, d: { res: 1080 } }] },
    describeStream: () => ({ res: 1080 }),
  });
  veraTvList.take({ selected }, [streamItem("#/player/first")], { limit: 720 });
  await veraTvList.playing("tt1", hash);
  assert.equal(ctx.phoneStreams.options.limit, 2160);
  assert.equal(ctx.phoneStreams.items[0].st, late);
  assert.equal(veraLast.closed(true, false).manual, true);
  assert.equal(ctx.saved.tt1.addon, "Late addon");
});

test("TV retry after a renderer restart tracks the spare and returns to the title page", async () => {
  const { veraTvList, veraLast, ctx } = tvPlugin({ core: () => ({ getState: async () => null }) });
  const first = "#/player/first/streams/meta/series/tt1/tt1%3A1%3A2";
  const spare = "#/player/spare/streams/meta/series/tt1/tt1%3A1%3A2";
  const videoId = "tt1:1:2";
  const state = (hash) => ({
    selected: {
      stream: { url: "https://example.test/video", behaviorHints: { filename: hash === spare ? "spare.mkv" : "first.mkv" } },
      streamRequest: { path: { id: videoId } },
      metaRequest: { path: { id: "tt1", type: "series" } },
    },
    metaItem: { type: "Ready", content: {} },
    libraryItem: null,
  });
  const played = [];
  const { resume, runner, finish, replaced, started, backCalls } = tvCloses({
    veraTvPlaying: (...args) => veraTvList.playing(...args),
    veraPlayed: (...args) => { const result = veraLast.closed(...args); played.push(result); return result; },
  }, state);
  await resume({
    hash: first, playbackId: "p1", viewer: "v1", videoId, veraNext: [first, spare],
    error: "can't decode", veraFailed: "ERROR_CODE_DECODING_FAILED",
  });
  assert.deepEqual(replaced, [spare]);
  await runner.open();
  assert.equal(started.length, 1);
  assert.equal(started[0].hash, spare);
  await finish(started[0], { veraNativePlayedMs: 10001, veraRendered: true });
  assert.equal(played[1].manual, false);
  assert.equal(ctx.saved[videoId].key, spare.slice(1));
  assert.equal(ctx.saved[videoId].filename, "spare.mkv");
  assert.deepEqual(replaced, [spare, "#/detail/series/tt1/tt1%3A1%3A2"]);
  assert.equal(backCalls(), 0);
});
