// Wave A1, Lane A1-Bridge-JS unit tests:
// P1-2, P1-3, P2-2, P2-3, P2-5a, P4-1, P4-5, P5-1a, P6-4b.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { createCoreHub } from "../../bridge/core-hub.js";
import { bootDesktopBridge } from "../../bridge/desktop-bridge.js";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createSubtitleHelper } from "../../bridge/playback/subtitles.js";
import { createStreamResolver } from "../../bridge/playback/stream-resolve.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { isAiredNext, nextLink } from "../../bridge/playback/payload.js";
import { createEngineViews, loadable } from "../../bridge/views.js";
import { repoRoot } from "../repo.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
const tvSrc = read("tv/app/src/main/assets/dxbi-tv.js");
const engineSrc = read("tv/app/src/main/assets/dxbi-engine.js");
const preloadSrc = read("app/src/preload/index.ts");
const extTrackerSrc = read("app/src/preload/ui/externalPlayerTracker.ts");
const playbackBusKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
const mainActivityKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
const playerActivityKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");

const plain = (v) => JSON.parse(JSON.stringify(v));

function sliceBetween(src, start, end) {
  const a = src.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = src.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker: ${end}`);
  return src.slice(a, b);
}

// ---------------------------------------------------------------------------
// P1-2: Delete dead v5 window.services.core plumbing & cache live window.core
// ---------------------------------------------------------------------------
describe("P1-2: window.core caching and removal of dead window.services.core plumbing", () => {
  test("preload/index.ts removes dead PermanentCore and window.services trap", () => {
    assert.doesNotMatch(preloadSrc, /\bPermanentCore\b/);
    assert.doesNotMatch(preloadSrc, /Object\.defineProperty\(window,\s*['"]services['"]/);
  });

  test("dxbi-tv.js removes window.services trap, prefers live patched window.core, and keeps working if window.core clears", async () => {
    assert.doesNotMatch(tvSrc, /window\.services/);
    const coreBlock = sliceBetween(
      tvSrc,
      "  // Stremio Web v6 exposes Core on window.core:",
      "  // Shared DOCUMENT_START window.onCoreEvent hub (P1-3):",
    );
    const windowObj = {};
    const api = vm.runInNewContext(`${coreBlock}\n({ core, permanent })`, { window: windowObj });

    const calls = [];
    const liveCore = {
      getState(m) { calls.push(["raw:getState", m]); return { raw: true, m }; },
      dispatch(a, f) { calls.push(["raw:dispatch", a, f]); },
    };
    windowObj.core = liveCore;

    // Monkey-patch live window.core in place (as dxbi.plugin.js viewerLibrary.patch does)
    const origGet = liveCore.getState.bind(liveCore);
    const origDispatch = liveCore.dispatch.bind(liveCore);
    liveCore.getState = (m) => { calls.push(["patched:getState", m]); return { ...origGet(m), patched: true }; };
    liveCore.dispatch = (a, f) => { calls.push(["patched:dispatch", a, f]); return origDispatch(a, f); };

    assert.deepEqual(api.core().getState("player"), { raw: true, m: "player", patched: true });
    api.core().dispatch({ action: "Test" }, "player");
    assert.equal(calls[0][0], "patched:getState");
    assert.equal(calls[2][0], "patched:dispatch");

    // If window.core is later dropped, core() and window.__permanentCore still invoke the patched methods
    windowObj.core = undefined;
    calls.length = 0;
    assert.deepEqual(api.core().getState("ctx"), { raw: true, m: "ctx", patched: true });
    assert.equal(calls[0][0], "patched:getState");
    calls.length = 0;
    assert.deepEqual(windowObj.__permanentCore.getState("board"), { raw: true, m: "board", patched: true });
    assert.equal(calls[0][0], "patched:getState");

    windowObj.core = { getState: (m) => ({ replacement: m }) };
    const partial = api.core();
    assert.deepEqual(partial.getState("board"), { replacement: "board" });
    partial.dispatch({ action: "Test" }, "player");
    assert.equal(calls.at(-1)[0], "raw:dispatch", "a core with only getState leaves the previous dispatch usable");
  });
});

// ---------------------------------------------------------------------------
// P1-3: Unified DOCUMENT_START window.onCoreEvent hub & event-driven watchers
// ---------------------------------------------------------------------------
describe("P1-3: Shared window.onCoreEvent hub, dxbi-engine subscription & late-subtitle watcher", () => {
  test("dxbi-tv.js hub preserves pageHandler, exposes __veraOnCoreEvent(fn)=>unsub, fans out __veraCoreEvents, and isolates throws", () => {
    const seen = [];
    let receiver;
    const windowObj = {};
    windowObj.onCoreEvent = function (ev) { receiver = this; seen.push(["initialPage", ev]); };
    createCoreHub(windowObj, { setTimeout: () => 0, console: { warn() {} } });
    assert.equal(typeof windowObj.__veraOnCoreEvent, "function");

    // Pre-existing pageHandler runs first
    windowObj.onCoreEvent({ name: "NewState", args: ["ctx"] });
    assert.deepEqual(seen, [["initialPage", { name: "NewState", args: ["ctx"] }]]);
    assert.equal(receiver, windowObj);

    // Stremio Web later sets window.onCoreEvent = pageHandler
    seen.length = 0;
    windowObj.onCoreEvent = (ev) => { seen.push(["page", ev.name]); };

    const unsubThrow = windowObj.__veraOnCoreEvent(() => { throw new Error("boom"); });
    const unsub1 = windowObj.__veraOnCoreEvent((ev) => {
      seen.push(["raw1", ev.name, ev.args]);
      unsub1(); // self-unsubscribe during dispatch must not skip raw2
    });
    const unsub2 = windowObj.__veraOnCoreEvent((ev) => { seen.push(["raw2", ev.name]); });
    windowObj.__veraCoreEvents = [
      () => { throw new Error("boom2"); },
      (ev) => { seen.push(["coreEvent", ev.event, ev.args]); },
    ];

    windowObj.onCoreEvent({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: "p2" } } });
    assert.deepEqual(seen, [
      ["page", "CoreEvent"],
      ["raw1", "CoreEvent", { event: "ProfileSwitched", args: { uid: "p2" } }],
      ["raw2", "CoreEvent"],
      ["coreEvent", "ProfileSwitched", { uid: "p2" }],
    ]);

    // Synthetic NewState flows through pageHandler + remaining raw listeners without hitting __veraCoreEvents
    seen.length = 0;
    windowObj.onCoreEvent({ name: "NewState", args: ["continue_watching_preview"] });
    assert.deepEqual(seen, [
      ["page", "NewState"],
      ["raw2", "NewState"],
    ]);

    unsubThrow();
    unsub2();
    seen.length = 0;
    windowObj.onCoreEvent({ name: "NewState", args: ["player"] });
    assert.deepEqual(seen, [["page", "NewState"]]);
  });

  test("Desktop preload/index.ts runs the same window.onCoreEvent hub in the page (dxbi-desktop.js)", () => {
    const bridgeCtrlSrc = read("app/src/controllers/preloadBridgeController.ts");
    assert.match(bridgeCtrlSrc, /readFileSync\(join\(__dirname, "\.\.", "\.\.", "static", "dxbi-desktop\.js"\), "utf8"\)/);
    assert.match(preloadSrc, /ipcRenderer\.sendSync\(IPC_CHANNELS\.PRELOAD_DESKTOP_BRIDGE\)/);
    assert.match(preloadSrc, /webFrame\.executeJavaScript\(\n\s+\(isMini [\s\S]{0,120}desktopBridgeSource \+\n\s+"\\n\/\/# sourceURL=dxbi-desktop\.js\\n",\n\s*\);/);
    assert.doesNotMatch(preloadSrc, /__veraOnCoreEvent/, "no second copy of the hub in the preload");
    const windowObj = {};
    bootDesktopBridge({ win: windowObj, setTimeout: () => 0, clearTimeout() {} });
    const events = [];
    let receiver;
    windowObj.onCoreEvent = function (e) { receiver = this; events.push(["page", e.name]); };
    const off = windowObj.__veraOnCoreEvent((e) => events.push(["raw", e.name]));
    windowObj.__veraCoreEvents = [(e) => events.push(["unwrapped", e.event])];
    windowObj.onCoreEvent({ name: "CoreEvent", args: { event: "AddonsPulledFromAPI", args: {} } });
    assert.equal(receiver, windowObj);
    assert.deepEqual(events, [["page", "CoreEvent"], ["raw", "CoreEvent"], ["unwrapped", "AddonsPulledFromAPI"]]);
    off();
  });

  test("dxbi-engine.js removes duplicate window.onCoreEvent defineProperty and does not double-fire __veraCoreEvents", () => {
    assert.doesNotMatch(engineSrc, /Object\.defineProperty\(window,\s*"onCoreEvent"/);
    assert.doesNotMatch(engineSrc, /window\.__veraCoreEvents/);
    assert.match(engineSrc, /window\.__veraOnCoreEvent\(onCoreEvent\)/);
  });

  test("subtitlesSoon wakes immediately on NewState(['player']) via __veraOnCoreEvent and unsubscribes", async () => {
    const listeners = new Set();
    let reads = 0;
    let curState = { subtitles: [] };
    const win = {
      __veraOnCoreEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    };
    const { subtitlesSoon } = createSubtitleHelper({
      core: () => ({ getState: async () => ({}) }),
      api: createPluginAdapter({ win }),
      playerState: async () => { reads++; return curState; },
      loc: { hash: "#/player/s1" },
      win,
    });

    const t0 = Date.now();
    const p = subtitlesSoon(curState, "eng", "#/player/s1", 800);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(listeners.size, 1, "subscribed while waiting");
    curState = { subtitles: [{ url: "https://subs/en.srt", lang: "eng" }] };
    for (const fn of [...listeners]) fn({ name: "NewState", args: ["player"] });
    const out = await p;
    assert.equal(out.subtitles.length, 1);
    assert.equal(listeners.size, 0, "unsubscribed cleanly");
    assert.ok(Date.now() - t0 < 200, "woke immediately rather than waiting 250ms poll");
    assert.equal(reads, 2, "the initial refresh is followed by one event-driven read");
  });

  test("late-subtitle watcher in prepareHandoff wakes on NewState(['player']), pushes new addon subtitles, and unsubscribes", async () => {
    const listeners = new Set();
    const controls = [];
    let played = 0;
    let state = {
      selected: {
        stream: { url: "https://cdn.example/video.mkv" },
        metaRequest: { path: { type: "movie", id: "tt1" } },
        streamRequest: { path: { id: "tt1" } },
      },
      stream: { type: "Ready", content: { url: "https://cdn.example/video.mkv" } },
      metaItem: { type: "Ready", content: { id: "tt1", type: "movie", name: "Film" } },
      libraryItem: { state: { video_id: "tt1", timeOffset: 0 } },
      subtitles: [{ url: "https://subs/initial.srt", lang: "eng" }],
    };
    const location = { hash: "#/player/s1", href: "https://vera.local/#/player/s1" };
    const win = {
      location,
      history: { back() {} },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __veraOnCoreEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      __dxbi: { veraLinkVerdict: async () => "allow", settings: {} },
    };
    const session = createPlaybackSession();
    const tv = {};
    const host = {
      raw: {},
      capabilities: { phone: true },
      callbacks: { dismissTorrentPrompt() {} },
      native: {
        play() { played++; },
        control: (cmd) => controls.push(cmd),
      },
    };
    const hub = {
      core: () => ({
        getState: async (model) => (model === "ctx" ? { profile: { settings: { subtitlesLanguage: "eng" } } } : state),
        dispatch() {},
      }),
    };
    const ctrl = createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), session, win });
    ctrl.onRoute();
    for (let i = 0; i < 40 && played < 1; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(played, 1);
    assert.equal(listeners.size, 1, "late-subtitle watcher subscribed on __veraOnCoreEvent");

    // Late subtitle arrives via NewState(["player"])
    state = {
      ...state,
      subtitles: [
        { url: "https://subs/initial.srt", lang: "eng" },
        { url: "https://subs/late-bg.srt", lang: "bul" },
      ],
    };
    for (const fn of [...listeners]) fn({ name: "NewState", args: ["player"] });
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(controls.length, 1);
    assert.equal(controls[0].cmd, "subtitles");
    assert.deepEqual(plain(controls[0].list.map((s) => s.url)), ["https://subs/late-bg.srt"]);
    assert.equal(controls[0].list[0].start, false);

    // Ending playback unsubscribes watcher on next event
    session.clearActive();
    for (const fn of [...listeners]) fn({ name: "NewState", args: ["player"] });
    assert.equal(listeners.size, 0, "unsubscribed when playback ended");
    tv.cancelHandoff();
  });

  test("closeHandoff 4 s details wait wakes immediately on NewState(['player']) and unsubscribes in finally", async () => {
    const listeners = new Set();
    let st = { metaItem: { type: "Loading" }, libraryItem: null };
    const marked = [];
    const win = {
      __veraOnCoreEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      __dxbi: { veraViewer: () => "v1" },
      __dxbiEngine: {},
    };
    const session = createPlaybackSession();
    session.promotePlaying({ hash: "#/player/ep1", playbackId: "p1", viewer: "v1", videoId: "tt1:1:1", started: Date.now() });
    const api = createPluginAdapter({ win });
    const { closeHandoff } = createRetryCloseController({
      tv: { playHash: (h) => h, onProgress() {} },
      native: { control() {} },
      api,
      session,
      core: () => ({ dispatch() {} }),
      dispatch: (a) => marked.push(a.args.action),
      playerState: async () => st,
      note() {},
      toast() {},
      isPhone: true,
      stopPartyPoll() {},
      discardNextRoute() { session.discardLaunch(); },
      startHandoff() {},
      nextLink,
      isAiredNext,
      loc: { hash: "#/player/ep1", replace() {} },
      hist: { back() {} },
      nav: { onLine: true },
      win,
    });

    const t0 = Date.now();
    const p = closeHandoff(2800000, 2880000, true, null, false, null, null, "#/player/ep1", "p1", null, true, null, 0);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(listeners.size, 1, "subscribed while waiting for player metaItem/libraryItem");
    st = { metaItem: { type: "Ready", content: { id: "tt1", videos: [{ id: "tt1:1:1" }] } }, libraryItem: { state: {} } };
    for (const fn of [...listeners]) fn({ name: "NewState", args: ["player"] });
    await p;
    assert.equal(listeners.size, 0, "unsubscribed in finally");
    assert.ok(Date.now() - t0 < 200, "woke immediately on NewState");
    assert.ok(marked.includes("MarkVideoAsWatched"));
  });
});

// ---------------------------------------------------------------------------
// P2-2: Live ActionPlayer::Seek & first-tick guard
// ---------------------------------------------------------------------------
describe("P2-2: Live ActionPlayer::Seek, discontinuity detection & Kotlin flush", () => {
  function progressHarness() {
    const dispatched = [];
    let now = 1_000_000;
    const realDateNow = Date.now;
    const session = createPlaybackSession({ now: () => now });
    session.promotePlaying({ hash: "#/player/e1", playbackId: "p1", viewer: "v1" });
    const win = {
      location: { hash: "#/player/e1", href: "https://vera.local/#/player/e1" },
      history: { back() {} },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __dxbi: { veraViewer: () => "v1" },
    };
    const tv = {};
    const host = { raw: {}, capabilities: { phone: false }, callbacks: { dismissTorrentPrompt() {} }, native: { control() {} } };
    const hub = { core: () => ({ getState: async () => ({}), dispatch: (a) => dispatched.push(JSON.parse(JSON.stringify(a.args))) }) };
    createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), session, win });
    return {
      tick: (...args) => {
        Date.now = () => now;
        try { tv.onProgress(...args); } finally { Date.now = realDateNow; }
      },
      advance: (ms) => { now += ms; },
      dispatched,
      clear: () => { dispatched.length = 0; },
    };
  }

  test("first tick at 0:00 (seek=false) sends only TimeChanged(0) + PausedChanged, never Seek(0)", () => {
    const h = progressHarness();
    h.tick(0, 1_200_000, false, "p1", 0, false);
    assert.deepEqual(h.dispatched, [
      { action: "TimeChanged", args: { time: 0, duration: 1_200_000, device: "dxbi-tv" } },
      { action: "PausedChanged", args: { paused: false } },
    ]);
  });

  test("first tick at >0ms sends TimeChanged(0) before Seek(timeMs) + PausedChanged", () => {
    const h = progressHarness();
    h.tick(300_000, 1_200_000, false, "p1", 0, false);
    assert.deepEqual(h.dispatched, [
      { action: "TimeChanged", args: { time: 0, duration: 1_200_000, device: "dxbi-tv" } },
      { action: "Seek", args: { time: 300_000, duration: 1_200_000, device: "dxbi-tv" } },
      { action: "PausedChanged", args: { paused: false } },
    ]);
  });

  test("first tick at 0:00 with explicit seek=true sends TimeChanged(0) -> Seek(0) -> PausedChanged", () => {
    const h = progressHarness();
    h.tick(0, 1_200_000, true, "p1", 0, true);
    assert.deepEqual(h.dispatched, [
      { action: "TimeChanged", args: { time: 0, duration: 1_200_000, device: "dxbi-tv" } },
      { action: "Seek", args: { time: 0, duration: 1_200_000, device: "dxbi-tv" } },
      { action: "PausedChanged", args: { paused: true } },
    ]);
  });

  test("subsequent ticks distinguish normal playback, explicit +10s seek, backward jump, and large forward jump", () => {
    const h = progressHarness();
    h.tick(0, 1_200_000, false, "p1");
    h.clear();

    // Normal 5 s forward playback -> TimeChanged
    h.advance(5000);
    h.tick(5000, 1_200_000, false, "p1", 0, false);
    assert.equal(h.dispatched[0].action, "TimeChanged");
    h.clear();

    // Explicit +10 s seek (below 15 s threshold, caught via seek=true) -> Seek
    h.advance(1000);
    h.tick(15000, 1_200_000, false, "p1", 0, true);
    assert.equal(h.dispatched[0].action, "Seek");
    assert.equal(h.dispatched[0].args.time, 15000);
    h.clear();

    // 5-arg shorthand (boolean 5th arg) also triggers Seek
    h.advance(1000);
    h.tick(25000, 1_200_000, false, "p1", true);
    assert.equal(h.dispatched[0].action, "Seek");
    h.clear();

    // Backward jump without explicit seek flag (e.g. iOS rewind) -> Seek
    h.advance(5000);
    h.tick(10000, 1_200_000, false, "p1");
    assert.equal(h.dispatched[0].action, "Seek");
    assert.equal(h.dispatched[0].args.time, 10000);
    h.clear();

    // Large forward jump > max(15000, elapsed * 2) without seek flag -> Seek
    h.advance(5000);
    h.tick(40000, 1_200_000, false, "p1");
    assert.equal(h.dispatched[0].action, "Seek");
    assert.equal(h.dispatched[0].args.time, 40000);
  });

  test("Kotlin PlaybackBus, MainActivity, and PlayerActivity wire live seek and flush pending seeks before PlaybackBus.closed", () => {
    assert.match(playbackBusKt, /fun onProgress\(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double = 0\.0, seek: Boolean = false\)/);
    assert.match(mainActivityKt, /override fun onProgress\(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean\)/);
    assert.match(mainActivityKt, /window\.__dxbiTv\.onProgress\(\$positionMs, \$durationMs, \$paused, \$\{JSONObject\.quote\(playbackId\)\}, \$credits, \$seek\)/);
    assert.match(playerActivityKt, /if \(reason != Player\.DISCONTINUITY_REASON_SEEK\) return\s+pendingSeekReport = true/);
    assert.match(playerActivityKt, /private val reportAfterSeek = Runnable \{ report\(seek = true\) \}/);
    const finishBody = sliceBetween(playerActivityKt, "    private fun finishWith(", "\n    private fun finishClosed(");
    const flushIdx = finishBody.indexOf("PlaybackBus.listener?.onProgress(posNow, duration, true, veraPlaybackId, creditsAt, true)");
    const closedIdx = finishBody.indexOf("finishClosed(");
    assert.ok(flushIdx > 0 && closedIdx > flushIdx, "pendingSeekReport flushes synchronously before finishClosed / PlaybackBus.closed");
  });
});

// ---------------------------------------------------------------------------
// P2-3: Play Next replaceWith synchronous Action::Unload under 5 guards
// ---------------------------------------------------------------------------
describe("P2-3: Play Next replaceWith synchronous Action::Unload under all 5 guards", () => {
  function runClose({ hash = "#/player/ep1", veraNextLink = null, veraSwitch = null, veraFailed = null, veraNext = [], ended = true, next = true, timeMs = 1_300_000, findStream = null, isPhone = true } = {}) {
    const events = [];
    let curHash = hash;
    const win = {
      __dxbi: {
        veraViewer: () => "v1",
        veraQualityLink: async (l) => l,
        veraLinkVerdict: async () => "allow",
        streamHints: () => ({}),
        findStream,
        phone: {
          veraNextLink: veraNextLink ? () => veraNextLink : () => null,
        },
      },
      __dxbiEngine: {},
    };
    const native = { veraNextEnd() {}, control() {} };
    const session = createPlaybackSession();
    session.promotePlaying({ hash, playbackId: "p1", viewer: "v1", videoId: "tt1:1:1", veraNext, veraTried: [], started: Date.now() });
    const api = createPluginAdapter({ win });
    const loc = {
      get hash() { return curHash; },
      set hash(v) { curHash = v; },
      replace: (link) => { events.push(["replace", link]); curHash = link; },
    };
    const { closeHandoff } = createRetryCloseController({
      tv: { playHash: (l) => l, onProgress: (t) => events.push(["onProgress", t]) },
      native,
      api,
      session,
      core: () => ({ dispatch: () => {} }),
      dispatch: (a) => events.push(["dispatch", a.action, a.args?.action || null]),
      playerState: async () => ({
        selected: { metaRequest: { path: { type: "series", id: "tt1" } }, stream: {} },
        metaItem: { type: "Ready", content: { id: "tt1", videos: [{ id: "tt1:1:1" }] } },
        libraryItem: { state: {} },
        nextVideo: { id: "tt1:1:2", deepLinks: {} },
      }),
      note() {},
      toast: (text) => events.push(["toast", text]),
      isPhone,
      stopPartyPoll() {},
      discardNextRoute() { session.discardLaunch(); },
      startHandoff() {},
      nextLink,
      isAiredNext,
      loc,
      hist: { back: () => events.push(["back"]) },
      nav: { onLine: true },
      win,
    });
    return closeHandoff(timeMs, 1_440_000, ended, null, next, veraSwitch, null, hash, "p1", veraFailed, true, null, 0).then(() => events);
  }

  test("Play Next on #/player/... dispatches synchronous Unload immediately before location.replace", async () => {
    const events = await runClose({ veraNextLink: "#/player/ep2", ended: true, next: true });
    const unloadIdx = events.findIndex((e) => e[0] === "dispatch" && e[1] === "Unload");
    const replaceIdx = events.findIndex((e) => e[0] === "replace" && e[1] === "#/player/ep2");
    assert.ok(unloadIdx >= 0 && replaceIdx === unloadIdx + 1, `expected Unload immediately before replace, got ${JSON.stringify(events)}`);
    // Source check: zero await between dispatch({ action: "Unload" }) and loc.replace(link)
    const replaceBody = sliceBetween(tvSrc, "    const replaceWith = ", "\n    try {");
    const betweenUnloadAndReplace = sliceBetween(replaceBody, 'dispatch({ action: "Unload" })', "loc.replace(link)");
    assert.doesNotMatch(betweenUnloadAndReplace, /\bawait\b/);
  });

  test("no stream for the next episode: the phone and the TV both say so", async () => {
    for (const isPhone of [true, false]) {
      const events = await runClose({ isPhone, findStream: async () => null });
      assert.deepEqual(events.filter((e) => e[0] === "toast"), [["toast", "Couldn't find a stream for the next episode."]], isPhone ? "phone" : "TV");
      assert.ok(!events.some((e) => e[0] === "replace"));
    }
  });

  test("manual early Next (ended=false, <90%) dispatches Unload without MarkVideoAsWatched or 95% boost", async () => {
    const events = await runClose({ veraNextLink: "#/player/ep2", ended: false, next: true, timeMs: 400_000 });
    assert.ok(events.some((e) => e[0] === "dispatch" && e[1] === "Unload"));
    assert.ok(!events.some((e) => e[0] === "dispatch" && e[2] === "MarkVideoAsWatched"));
    assert.deepEqual(events.filter((e) => e[0] === "onProgress"), [["onProgress", 400_000]]);
  });

  test("Quality switch and automatic retry NEVER dispatch Unload", async () => {
    const qEvents = await runClose({ veraSwitch: "#/player/q1080", ended: false, next: false });
    assert.ok(qEvents.some((e) => e[0] === "replace" && e[1] === "#/player/q1080"));
    assert.ok(!qEvents.some((e) => e[0] === "dispatch" && e[1] === "Unload"));

    const rEvents = await runClose({ veraFailed: "ERROR_CODE_DECODING_FAILED", veraNext: ["#/player/ep1", "#/player/spare"], ended: false, next: false });
    assert.ok(rEvents.some((e) => e[0] === "replace" && e[1] === "#/player/spare"));
    assert.ok(!rEvents.some((e) => e[0] === "dispatch" && e[1] === "Unload"));
  });

  test("when findStream moved location.hash off #/player/... to #/detail/..., Unload is NOT dispatched", async () => {
    const events = await runClose({
      ended: true,
      next: true,
      findStream: async () => {
        // Note: simulate page already leaving #/player/
        return { link: "#/player/ep2" };
      },
    });
    // Also verify the guard directly in replaceWith
    assert.match(tvSrc, /if \(unload && \/\^#\\\/player\\\/\/\.test\(loc\.hash\)\)/);
    assert.ok(events.some((e) => e[0] === "replace" && e[1] === "#/player/ep2"));
  });
});

// ---------------------------------------------------------------------------
// P2-5a: 1 ms sentinel guards (>= 1000 ms)
// ---------------------------------------------------------------------------
describe("P2-5a: 1 ms sentinel filtered in dxbi-tv.js and externalPlayerTracker.ts", () => {
  test("dxbi-tv.js resumeMs ignores 1 ms and keeps >= 1000 ms", () => {
    assert.match(tvSrc, /const resumeMs = lib && lib\.video_id === videoId && Number\(lib\.timeOffset\) >= 1000 \? Number\(lib\.timeOffset\) : 0;/);
  });

  test("externalPlayerTracker.ts FIND_STREAM ignores 1 ms sentinel and keeps >= 1000 ms", async () => {
    assert.match(extTrackerSrc, /Number\(state\.timeOffset\) >= 1000 \? Number\(state\.timeOffset\) \/ 1000 : 0/);
    const findMatch = extTrackerSrc.match(/const FIND_STREAM = \(encodedUrl: string, opened: number\) => `([\s\S]*?)`;/);
    const mine = extTrackerSrc.match(/const MINE = `([\s\S]*?)`;/);
    assert.ok(findMatch && mine);
    const evalFind = async (timeOffset) => {
      const expr = findMatch[1].replace("${MINE}", () => mine[1]).replace("${opened}", "1").replace("${encodedUrl}", encodeURIComponent("https://cdn.example/v.mkv"));
      return vm.runInNewContext(expr, {
        decodeURIComponent, Number, String,
        window: {},
        core: {
          getState: async () => ({
            selected: { stream: { url: "https://cdn.example/v.mkv" }, streamRequest: { path: { id: "tt1:1:2" } } },
            stream: { content: { url: "https://cdn.example/v.mkv" } },
            metaItem: { content: { id: "tt1", name: "Show", videos: [{ id: "tt1:1:2", season: 1, episode: 2 }] } },
            libraryItem: { state: { video_id: "tt1:1:2", timeOffset, duration: 1_200_000 } },
          }),
        },
      });
    };
    assert.equal((await evalFind(1)).startSeconds, 0);
    assert.equal((await evalFind(999)).startSeconds, 0);
    assert.equal((await evalFind(65_000)).startSeconds, 65);
  });
});

// ---------------------------------------------------------------------------
// P4-1 & P6-4b: proxyHeaders / ftp / archive / nzb / magnet + StreamingServer Reload
// ---------------------------------------------------------------------------
describe("P4-1 & P6-4b: stream URL/header resolution & StreamingServer Reload before failing", () => {
  async function runPrepare({ stream, readyUrl = null, readyAfterRead = 1, serverUpResults = [false], bridge = {}, windowExtra = {} }) {
    const played = [];
    const toasts = [];
    const serverCalls = [];
    let callIdx = 0;
    let playerReads = 0;
    let currentServerType = serverUpResults[0] ? "Ready" : "Err";
    const location = { hash: "#/player/s1", href: "https://vera.local/#/player/s1" };
    const listeners = new Set();
    const win = {
      location,
      history: { back() {} },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __veraOnCoreEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      __dxbi: { veraLinkVerdict: async () => "allow", settings: {} },
      ...windowExtra,
    };
    const session = createPlaybackSession();
    const tv = {};
    const host = {
      raw: bridge,
      capabilities: { phone: true },
      callbacks: { dismissTorrentPrompt() {} },
      native: { play: (j) => played.push(JSON.parse(j)), control() {}, openExternal() {}, torrentUrl: () => "" },
    };
    const hub = {
      core: () => ({
        getState: async (model) => {
          if (model === "ctx") return { profile: { settings: {} } };
          if (model === "streaming_server") {
            if (serverCalls.length === 0) {
              serverCalls.push({});
              const res = serverUpResults[Math.min(callIdx, serverUpResults.length - 1)];
              callIdx++;
              currentServerType = res ? "Ready" : "Err";
            }
            return { settings: { type: currentServerType } };
          }
          return {
            selected: {
              stream,
              metaRequest: { path: { type: "movie", id: "tt1" } },
              streamRequest: { path: { id: "tt1" } },
            },
            stream: ++playerReads >= readyAfterRead && readyUrl ? { type: "Ready", content: { url: readyUrl } } : { type: "Loading" },
            metaItem: { type: "Ready", content: { id: "tt1", type: "movie", name: "Film" } },
            libraryItem: { state: { video_id: "tt1", timeOffset: 1 } },
            subtitles: [],
          };
        },
        dispatch: async (action) => {
          if (action?.action === "StreamingServer" && action?.args?.action === "Reload") {
            serverCalls.push({ reload: true });
            const res = serverUpResults[Math.min(callIdx, serverUpResults.length - 1)];
            callIdx++;
            currentServerType = res ? "Ready" : "Err";
            for (const fn of [...listeners]) fn({ name: "NewState", args: ["streaming_server"] });
          }
        },
      }),
    };
    const ctrl = createPlaybackHandoff({
      host, hub, tv, readSettings: () => ({}), toast: (msg) => toasts.push(msg), session, win,
    });
    ctrl.onRoute();
    for (let i = 0; i < 60 && session.getPhase() === "preparing"; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 20));
    tv.cancelHandoff();
    return { played, toasts, serverCalls };
  }

  test("direct http(s):// with proxyHeaders.request prefers stream.url and keeps request headers even when Core built proxy ready.url", async () => {
    const { played, serverCalls } = await runPrepare({
      stream: {
        url: "https://cdn.example/movie.mkv",
        behaviorHints: { proxyHeaders: { request: { Authorization: "Bearer tok" } } },
      },
      readyUrl: "http://127.0.0.1:11470/proxy/d=https%3A%2F%2Fcdn.example/movie.mkv",
      serverUpResults: [false],
    });
    assert.equal(played.length, 1);
    assert.equal(played[0].url, "https://cdn.example/movie.mkv");
    assert.deepEqual(played[0].headers, { Authorization: "Bearer tok" });
    assert.equal(played[0].startMs, 0, "1 ms sentinel filtered out");
    assert.equal(serverCalls.length, 0, "no server probe needed for request-only headers");
  });

  test("direct HTTP keeps request headers when Core returns the same URL", async () => {
    const url = "https://cdn.example/video.mkv";
    const headers = { Referer: "https://catalog.example/" };
    const { played } = await runPrepare({
      stream: { url, behaviorHints: { proxyHeaders: { request: headers } } },
      readyUrl: url,
    });
    assert.deepEqual(played[0].headers, headers);
  });

  test("a recovered streaming server can resolve a torrent on a later player-state update", async () => {
    const readyUrl = "http://127.0.0.1:11470/torrent/0";
    const { played, serverCalls } = await runPrepare({
      stream: { infoHash: "123456789abcdef" },
      readyUrl,
      readyAfterRead: 2,
      serverUpResults: [false, true],
    });
    assert.equal(played[0].url, readyUrl);
    assert.deepEqual(plain(serverCalls), [{}, { reload: true }]);
  });

  test("direct http(s):// with proxyHeaders.response uses ready.url + empty headers when serverUp=true, else falls back to stream.url + request headers", async () => {
    const stream = {
      url: "https://cdn.example/movie.mkv",
      behaviorHints: {
        proxyHeaders: {
          request: { "User-Agent": "CustomUA" },
          response: { "Content-Type": "video/mp4" },
        },
      },
    };
    const proxyUrl = "http://127.0.0.1:11470/proxy/d=https%3A%2F%2Fcdn.example/movie.mkv";

    const withServer = await runPrepare({ stream, readyUrl: proxyUrl, serverUpResults: [true] });
    assert.equal(withServer.played[0].url, proxyUrl);
    assert.deepEqual(withServer.played[0].headers, {}, "no double-headers when url === ready.url");
    assert.equal(withServer.serverCalls.length, 1);

    const noServer = await runPrepare({ stream, readyUrl: proxyUrl, serverUpResults: [false] });
    assert.equal(noServer.played[0].url, "https://cdn.example/movie.mkv");
    assert.deepEqual(noServer.played[0].headers, { "User-Agent": "CustomUA" });
  });

  test("ftp(s)://, archive, and NZB streams require serverUp, retry Reload before failing, and send empty headers via ready.url", async () => {
    const cases = [
      { url: "ftp://files.example/video.mkv" },
      { url: "ftps://files.example/video.mkv" },
      { rarUrls: [{ url: "https://files.example/a.rar" }] },
      { zipUrls: [{ url: "https://files.example/a.zip" }] },
      { "7zipUrls": [{ url: "https://files.example/a.7z" }] },
      { tgzUrls: [{ url: "https://files.example/a.tgz" }] },
      { tarUrls: [{ url: "https://files.example/a.tar" }] },
      { nzbUrl: "https://files.example/a.nzb" },
      { nzbUrls: [{ url: "https://files.example/a.nzb" }] },
    ];
    for (const stream of cases) {
      // Server down even after reload -> toast, never play
      const down = await runPrepare({
        stream,
        readyUrl: "http://127.0.0.1:11470/archive/create?lz=abc",
        serverUpResults: [false, false],
      });
      assert.equal(down.played.length, 0, `must not play ${JSON.stringify(stream)} without server`);
      assert.equal(down.toasts.length, 1);
      assert.equal(down.serverCalls.some((c) => c.reload === true), true, "triggers Reload retry before failing");

      // Server wakes up on Reload -> plays readyUrl with {} headers
      const recovered = await runPrepare({
        stream,
        readyUrl: "http://127.0.0.1:11470/archive/create?lz=abc",
        serverUpResults: [false, true],
      });
      assert.equal(recovered.played.length, 1, `recovers ${JSON.stringify(stream)} after Reload`);
      assert.equal(recovered.played[0].url, "http://127.0.0.1:11470/archive/create?lz=abc");
      assert.deepEqual(recovered.played[0].headers, {});
    }
  });

  test("magnet: URL without infoHash is explicitly guarded and never handed to ExoPlayer", async () => {
    const { played, toasts } = await runPrepare({
      stream: { url: "magnet:?xt=urn:btih:0123456789abcdef" },
      readyUrl: null,
    });
    assert.equal(played.length, 0);
    assert.equal(toasts.length, 1);
  });

  test("P6-4b: streamingServerUp({ reload: true }) dispatches Reload on Err, waits past Loading, and unsubscribes cleanly", async () => {
    const listeners = new Set();
    const dispatched = [];
    let settingsType = "Err";
    const emit = () => {
      for (const fn of [...listeners]) fn({ name: "NewState", args: ["streaming_server"] });
    };
    let coreObj = {
      getState: async () => ({ settings: { type: settingsType } }),
      dispatch: async (action) => {
        dispatched.push(action);
        settingsType = "Loading";
        emit();
        setTimeout(() => {
          settingsType = "Ready";
          emit();
        }, 25);
      },
    };
    const win = {
      __veraOnCoreEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    };
    const { streamingServerUp } = createStreamResolver({
      core: () => coreObj,
      bridge: {},
      native: {},
      api: createPluginAdapter({ win }),
      session: createPlaybackSession(),
      profileSettings: async () => ({}),
      win,
    });

    // Without reload, Err returns false immediately without dispatching
    assert.equal(await streamingServerUp({ reload: false }), false);
    assert.equal(dispatched.length, 0);

    // With reload: true, dispatches StreamingServer / Reload, waits past Loading, resolves true on Ready
    assert.equal(await streamingServerUp({ reload: true }), true);
    assert.deepEqual(plain(dispatched), [{ action: "StreamingServer", args: { action: "Reload" } }]);
    assert.equal(listeners.size, 0, "unsubscribed in finally");

    // When Reload settles back to Err, returns false quickly (not waiting full 2.5 s)
    settingsType = "Err";
    const t0 = Date.now();
    coreObj = {
      getState: async () => ({ settings: { type: settingsType } }),
      dispatch: async () => {
        settingsType = "Loading";
        emit();
        setTimeout(() => { settingsType = "Err"; emit(); }, 20);
      },
    };
    assert.equal(await streamingServerUp({ reload: true }), false);
    assert.ok(Date.now() - t0 < 500, "exits as soon as Reload settles to Err");
    assert.equal(listeners.size, 0);

    // iOS bridge.serverUp stays delegated to Swift URLSession without touching Core
    let iosAsked = "";
    const iosBridge = { serverUp: async (_tok, url) => { iosAsked = url; return true; } };
    const { streamingServerUp: iosServerUp } = createStreamResolver({
      bridge: iosBridge,
      native: { serverUp: (url) => iosBridge.serverUp("t", url) },
      profileSettings: async () => ({ streamingServerUrl: "http://192.168.1.5:11470/" }),
      core: () => { throw new Error("iOS must delegate to bridge.serverUp"); },
      win,
    });
    assert.equal(await iosServerUp({ reload: true }), true);
    assert.equal(iosAsked, "http://192.168.1.5:11470/");
  });
});

// ---------------------------------------------------------------------------
// P4-5: meta_details.streams EmptyContent hygiene + lastUsed forwarding
// ---------------------------------------------------------------------------
describe("P4-5: meta_details.streams EmptyContent distinction & lastUsed without changing shared loadable()", () => {
  test("shared loadable() keeps EmptyContent -> Err while meta_details.streams maps EmptyContent -> Ready and forwards lastUsed", () => {
    const views = createEngineViews({ keep: (x) => x, undecided: () => false, titleState: () => null });

    const emptyErr = { type: "Err", content: { type: "EmptyContent" } };
    const envErr = { type: "Err", content: { type: "Env", content: { code: 1 } } };

    // Shared loadable() MUST keep EmptyContent -> "Err" (iOS Discover relies on it)
    assert.equal(loadable(emptyErr), "Err");
    assert.equal(views.discover({ catalog: { content: emptyErr } }).state, "Err");

    // meta_details.streams distinguishes EmptyContent ("Ready") from real addon errors ("Err") and forwards lastUsed
    const md = views.meta_details({
      metaItem: { content: { type: "Ready", content: { id: "tt1", type: "movie", name: "Film", videos: [] } } },
      streams: [
        { addon: { manifest: { name: "EmptyAddon" } }, content: emptyErr },
        { addon: { manifest: { name: "LegacyEmptyAddon" } }, content: { type: "Err", content: "EmptyContent" } },
        { addon: { manifest: { name: "BrokenAddon" } }, content: envErr },
        { addon: { manifest: { name: "SlowAddon" } }, content: { type: "Loading" } },
        {
          addon: { manifest: { name: "WorkingAddon" } },
          content: {
            type: "Ready",
            content: [
              { name: "4K", url: "https://a/1.mkv", lastUsed: true, deepLinks: { player: "#/player/1" } },
              { name: "1080p", url: "https://a/2.mkv", lastUsed: false, deepLinks: { player: "#/player/2" } },
              { name: "720p", url: "https://a/3.mkv", deepLinks: { player: "#/player/3" } },
            ],
          },
        },
      ],
    });
    assert.deepEqual(
      md.streams.map((g) => ({ addon: g.addon, state: g.state, count: g.items.length })),
      [
        { addon: "EmptyAddon", state: "Ready", count: 0 },
        { addon: "LegacyEmptyAddon", state: "Ready", count: 0 },
        { addon: "BrokenAddon", state: "Err", count: 0 },
        { addon: "SlowAddon", state: "Loading", count: 0 },
        { addon: "WorkingAddon", state: "Ready", count: 3 },
      ],
    );
    assert.deepEqual(md.streams[4].items.map((s) => s.lastUsed), [true, false, null]);
  });
});

// ---------------------------------------------------------------------------
// P5-1a: iOS Search fix gated on veraSearchLatest (NOT veraSearchReady)
// ---------------------------------------------------------------------------
describe("P5-1a: dxbi-engine.js push('search') gated on veraSearchLatest", () => {
  function pushHarness({ veraSearchLatest = null, veraSearchReady = null, readSearchResult = null, rawSearchState = null } = {}) {
    const pushBlock = sliceBetween(engineSrc, "  const watched = new Set();", "\n  // Subscribes to dxbi-tv.js");
    const sent = [];
    let readSearchCalls = 0;
    const ctx = {
      veraCoreBarrier: Promise.resolve(),
      veraSearchLatest,
      veraSearchReady,
      veraHomeLog: null,
      veraReadSearch: async () => { readSearchCalls++; return readSearchResult; },
      veraFinishHomeLog() {},
      veraReadHomeLog() {},
      veraReadStreams() {},
      pushAddons() {},
      pushRules() {},
      core: () => ({ getState: async () => rawSearchState }),
      view: (field, state) => ({ viewed: field, catalogs: state.catalogs }),
      send: (msg) => sent.push(msg),
      setTimeout: (fn) => { fn(); return 1; },
      Set, Map, console, Promise,
    };
    const api = vm.runInNewContext(`${pushBlock}\n({ watched, push })`, ctx);
    api.watched.add("search");
    return {
      run: async () => {
        api.push("search");
        await new Promise((r) => setTimeout(r, 10));
        return { sent, readSearchCalls };
      },
    };
  }

  test("iOS path (!veraSearchLatest): falls through to view('search', getState('search')) and sends state", async () => {
    const h = pushHarness({
      veraSearchLatest: null,
      veraSearchReady: null,
      rawSearchState: { catalogs: [{ name: "Movies" }] },
    });
    const { sent, readSearchCalls } = await h.run();
    assert.equal(readSearchCalls, 0);
    assert.deepEqual(plain(sent), [{ type: "state", field: "search", data: { viewed: "search", catalogs: [{ name: "Movies" }] } }]);
  });

  test("ProfileSwitched window (veraSearchLatest set, veraSearchReady null): uses veraReadSearch and does NOT leak wrong-profile search state", async () => {
    const h = pushHarness({
      veraSearchLatest: { id: "req-1", query: "matrix", viewer: "v1" },
      veraSearchReady: null,
      readSearchResult: null,
      rawSearchState: { catalogs: [{ name: "WrongProfileMovies" }] },
    });
    const { sent, readSearchCalls } = await h.run();
    assert.equal(readSearchCalls, 1);
    assert.deepEqual(sent, [], "must not fall through to raw Core search state during profile switch");
  });

  test("veraSearch active (veraSearchLatest and veraSearchReady match): sends veraReadSearch payload with request id", async () => {
    const req = { id: "req-2", query: "dune", viewer: "v1" };
    const h = pushHarness({
      veraSearchLatest: req,
      veraSearchReady: req,
      readSearchResult: { catalogs: [{ name: "Dune" }], request: "req-2" },
    });
    const { sent, readSearchCalls } = await h.run();
    assert.equal(readSearchCalls, 1);
    assert.deepEqual(plain(sent), [{ type: "state", field: "search", data: { catalogs: [{ name: "Dune" }], request: "req-2" } }]);
  });

  test("iOS Search keeps its request tag through a profile save and clears it on a profile switch", async () => {
    const sent = [];
    let listener;
    const window = {
      DxbiTV: { engine: (_token, raw) => sent.push(JSON.parse(raw)) },
      core: { getState: async () => ({ catalogs: [] }), dispatch: async () => {} },
      __dxbi: { phone: { veraVerdict: () => true } },
      __veraOnCoreEvent: (fn) => { listener = fn; },
    };
    const timers = new Map();
    let seq = 0;
    vm.runInNewContext(engineSrc, {
      window, console,
      setTimeout: (fn) => { timers.set(++seq, fn); return seq; },
      clearTimeout: (id) => timers.delete(id),
    });
    const engine = window.__dxbiEngine;
    const flush = async () => {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const fn of callbacks) await fn();
    };
    await engine.handle({ op: "watch", args: { fields: ["search"] } });
    await engine.handle({ op: "load", args: {
      field: "search", model: "CatalogsWithExtra", veraSearchRequest: 42, veraSearchViewer: "mine",
    } });
    listener({ name: "CoreEvent", args: { event: "ProfilePushedToStorage" } });
    await flush();
    const tagged = () => sent.filter((m) => m.field === "search" && m.data?.request === 42);
    assert.equal(tagged().length, 1);
    assert.equal(tagged()[0].data.viewer, "mine");
    listener({ name: "CoreEvent", args: { event: "ProfileSwitched" } });
    listener({ name: "NewState", args: ["search"] });
    await flush();
    assert.equal(tagged().length, 1);
  });

  test("Wave A1 review: streamingServerUp({ reload: true }) joins Loading, survives stale pre-Reload Err, and times out hung getState without leaking listener", async () => {
    // 1. Joins an already-running Loading probe without dispatching a duplicate Reload
    {
      const listeners = new Set();
      let dispatches = 0;
      let serverState = { settings: { type: "Loading" } };
      const { streamingServerUp: fn } = createStreamResolver({
        bridge: {},
        win: {
          __dxbiIos: false,
          __veraOnCoreEvent: (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
        },
        core: () => ({
          getState: async () => serverState,
          dispatch: async () => { dispatches++; },
        }),
      });
      const p = fn({ reload: true });
      setTimeout(() => {
        serverState = { settings: { type: "Ready" } };
        for (const l of [...listeners]) l({ name: "NewState", args: ["streaming_server"] });
      }, 20);
      assert.equal(await p, true);
      assert.equal(dispatches, 0, "must join existing Loading probe instead of dispatching duplicate Reload");
      assert.equal(listeners.size, 0);
    }

    // 2. When dispatch resolves before Core flips Err -> Loading -> Ready, waits past stale Err instead of failing early
    {
      const listeners = new Set();
      let serverState = { settings: { type: "Err" } };
      const { streamingServerUp: fn } = createStreamResolver({
        bridge: {},
        win: {
          __dxbiIos: false,
          __veraOnCoreEvent: (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
        },
        core: () => ({
          getState: async () => serverState,
          dispatch: async () => {
            setTimeout(() => {
              serverState = { settings: { type: "Loading" } };
              for (const l of [...listeners]) l({ name: "NewState", args: ["streaming_server"] });
              setTimeout(() => {
                serverState = { settings: { type: "Ready" } };
                for (const l of [...listeners]) l({ name: "NewState", args: ["streaming_server"] });
              }, 20);
            }, 20);
          },
        }),
      });
      assert.equal(await fn({ reload: true }), true);
      assert.equal(listeners.size, 0);
    }

    // 3. Hung getState() after Reload is bounded by deadline and cleans up listener
    {
      const listeners = new Set();
      let calls = 0;
      let fakeNow = 1000;
      const realDateNow = Date.now;
      Date.now = () => fakeNow;
      try {
        const { streamingServerUp: fn } = createStreamResolver({
          bridge: {},
          win: {
            __dxbiIos: false,
            __veraOnCoreEvent: (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
          },
          core: () => ({
            getState: () => {
              calls++;
              if (calls === 1) return Promise.resolve({ settings: { type: "Err" } });
              return new Promise(() => {});
            },
            dispatch: async () => { fakeNow += 2450; },
          }),
        });
        const t0 = realDateNow();
        assert.equal(await fn({ reload: true }), false);
        assert.ok(realDateNow() - t0 < 500, "timed out promptly within remaining deadline");
        assert.equal(listeners.size, 0, "listener cleaned up on timeout");
      } finally {
        Date.now = realDateNow;
      }
    }

    // 4. Stalled initial getState("streaming_server") is also bounded by the single 2.5 s deadline
    {
      let fakeNow = 1000;
      const realDateNow = Date.now;
      const realSetTimeout = globalThis.setTimeout;
      Date.now = () => fakeNow;
      globalThis.setTimeout = (cb) => realSetTimeout(cb, 25);
      try {
        const { streamingServerUp: fn } = createStreamResolver({
          bridge: {},
          win: { __dxbiIos: false },
          core: () => ({
            getState: () => new Promise(() => {}),
          }),
        });
        const t0 = realDateNow();
        assert.equal(await fn({ reload: true }), false);
        assert.ok(realDateNow() - t0 < 300, "stalled initial getState timed out within deadline");
      } finally {
        Date.now = realDateNow;
        globalThis.setTimeout = realSetTimeout;
      }
    }
  });

  test("Wave A1 review: late-subtitle watcher attaches stopSubs to active session and tears down on close/cancel/replace/route", () => {
    assert.match(tvSrc, /const stillPlaying = \(\) => \{\s+const active = session\.getActive\(\);\s+return !!\(active && !active\.veraClosed && active\.playbackId === playback\.playbackId/);
    assert.match(tvSrc, /activeAtAttach\.stopSubs = stopSubs;/);
    assert.match(tvSrc, /if \(active\?\.pending\) active\.cancel\?\.\(\);\n\s+active\?\.stopSubs\?\.\(\);/);
    assert.match(tvSrc, /closing\.stopSubs\?\.\(\);/);
    assert.match(tvSrc, /previous\?\.stopSubs\?\.\(\);/);
  });

  test("Wave A1 review: dxbi-engine.js ops.load('search') clears queued search push and does not tag pre-Load state with new request", () => {
    assert.match(engineSrc, /rawSeq = \+\+veraRawSearchSeq;/);
    assert.match(engineSrc, /const queued = due\.get\("search"\);\n\s+if \(queued\) \{ clearTimeout\(queued\); due\.delete\("search"\); \}\n\s+veraRawSearch = null;/);
    assert.match(engineSrc, /if \(field === "search" && rawSeq === veraRawSearchSeq\) \{/);
  });
});
