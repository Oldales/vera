// Direct unit & integration tests for vera/bridge/playback-session.js,
// vera/bridge/plugin-adapter.js, and createPlaybackHandoff's session/adapter seams.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PLUGIN_PLAYBACK_API } from "../../bridge/contract.js";
import { createEngineRpc } from "../../bridge/engine-rpc.js";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import {
  VERA_OFFER_ELSEWHERE,
  classifyCloseOutcome,
  classifyFailure,
  createPlaybackSession,
  isDecoderFailure,
  isGoneLinkError,
  isResumeLinkError,
  matchesNextDetail,
  parseDetailRoute,
  shouldCheckContinueWatching,
  veraDetailRouteForPlayer,
  veraFinished,
  veraRouteVideoId,
} from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";

describe("vera/bridge/playback-session.js: launch arm/consume/supersede/cancel state machine", () => {
  test("armLaunch, consumeLaunch, duplicate/active/calledOff guards, and canReplaySaved", () => {
    let clock = 1_000_000;
    const session = createPlaybackSession({ now: () => clock });
    assert.equal(session.canReplaySaved("#/detail/movie/tt1"), true);
    assert.equal(session.canReplaySaved("#/player/a"), false);

    // Arm a Restart launch
    const armed = session.armLaunch({
      hash: "#/player/ep1",
      nextToken: 101,
      target: "Player",
      savedReplay: false,
      viewer: "v1",
      fromStart: true,
    });
    assert.equal(armed.armed, true);
    assert.equal(session.canReplaySaved("#/detail/movie/tt1"), false, "armed launch blocks saved replay");

    // Duplicate token for same hash is a no-op
    assert.deepEqual(
      session.armLaunch({ hash: "#/player/ep1", nextToken: 101, viewer: "v1" }),
      { armed: false, reason: "duplicate", replaced: null },
    );

    // Consuming a different hash discards the old armed launch and returns it
    const mismatch = session.consumeLaunch("#/player/other", "v1");
    assert.equal(mismatch.matched, false);
    assert.equal(mismatch.discarded.nextToken, 101);
    assert.equal(mismatch.startZero, false);
    assert.equal(session.peekLaunch(), null);

    // Re-arm and consume matching hash
    session.armLaunch({ hash: "#/player/ep1", nextToken: 102, target: "Cast", savedReplay: true, viewer: "v1", fromStart: true });
    const consumed = session.consumeLaunch("#/player/ep1", "v2");
    assert.equal(consumed.matched, true);
    assert.equal(consumed.nextToken, 102);
    assert.equal(consumed.target, "Cast");
    assert.equal(consumed.savedReplay, true);
    assert.equal(consumed.viewer, "v1", "launch viewer wins over fallback viewer");
    assert.equal(consumed.startZero, true);
    assert.equal(consumed.resume, null);

    // Active handoff with matching token blocks duplicate armLaunch
    session.setActive({ hash: "#/player/ep1", requestToken: 102, veraClosed: false });
    assert.equal(session.canReplaySaved("#/board"), false);
    assert.deepEqual(
      session.armLaunch({ hash: "#/player/ep1", nextToken: 102, viewer: "v1" }),
      { armed: false, reason: "active", replaced: null },
    );

    // Supersede marks token called-off and blocks re-arming with that token
    session.setActive(null);
    session.armLaunch({ hash: "#/player/ep2", nextToken: 200, viewer: "v1", fromStart: true });
    session.setSwitched({ hash: "#/player/ep2", ms: 5000, viewer: "v1" });
    const sup = session.supersede("#/player/ep2", 200);
    assert.equal(sup.pendingMatch, true);
    assert.equal(sup.clearedLaunch.hash, "#/player/ep2");
    assert.equal(session.isCalledOff(200), true);
    assert.equal(session.isCalledOff(0), false);
    assert.equal(session.getSwitched(), null);
    assert.deepEqual(
      session.armLaunch({ hash: "#/player/ep2", nextToken: 200, viewer: "v1" }),
      { armed: false, reason: "calledOff", replaced: null },
    );

    // Cancelled tokens set is bounded at 16 entries (LRU eviction)
    for (let t = 300; t < 320; t++) session.markCalledOff(t);
    assert.equal(session.isCalledOff(200), false, "oldest cancelled token evicted");
    assert.equal(session.isCalledOff(319), true, "newest cancelled token kept");
  });

  test("restart-at-zero carry across spare retry, TTL expiry, viewer/episode isolation, and M5 Resume guard", () => {
    let clock = 5_000_000;
    const session = createPlaybackSession({ now: () => clock, spareZeroTtlMs: 30000 });

    // Direct Restart request starts at 0:00
    assert.equal(session.shouldStartAtZero({ pending: { startZero: true, viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), true);
    // Resume NEVER starts at 0:00 even if startZero flag is set
    assert.equal(session.shouldStartAtZero({ pending: { startZero: true, resume: { link: "#/player/b" }, viewer: "v1" }, videoId: "tt1:1:2", viewer: "v1" }), false);

    // Only closes with veraFromZero arm startZeroFor
    assert.equal(session.carryStartZeroOnSpare({ veraFromZero: false, videoId: "tt1:1:2", viewer: "v1" }), false);
    assert.equal(session.carryStartZeroOnSpare({ veraFromZero: true, videoId: "tt1:1:2", viewer: "v1" }), true);

    // Wrong episode, wrong viewer, or Resume do NOT consume or trigger spare 0:00
    assert.equal(session.shouldStartAtZero({ pending: {}, videoId: "tt1:1:3", viewer: "v1" }), false);
    assert.equal(session.shouldStartAtZero({ pending: {}, videoId: "tt1:1:2", viewer: "v2" }), false);
    assert.equal(session.shouldStartAtZero({ pending: { resume: { link: "#/player/b" } }, videoId: "tt1:1:2", viewer: "v1" }), false);
    assert.ok(session.getStartZeroFor(), "non-matching checks preserve spare flag");

    // Matching episode + viewer consumes it ONCE
    assert.equal(session.shouldStartAtZero({ pending: {}, videoId: "tt1:1:2", viewer: "v1" }), true);
    assert.equal(session.getStartZeroFor(), null);
    assert.equal(session.shouldStartAtZero({ pending: {}, videoId: "tt1:1:2", viewer: "v1" }), false);

    // Stale spare flag past TTL does not trigger
    session.carryStartZeroOnSpare({ veraFromZero: true, videoId: "tt1:1:2", viewer: "v1" });
    clock += 30001;
    assert.equal(session.shouldStartAtZero({ pending: {}, videoId: "tt1:1:2", viewer: "v1" }), false);

    // cancel() and clearResume() clear startZeroFor and armed fromStart/resume
    session.carryStartZeroOnSpare({ veraFromZero: true, videoId: "tt1:1:2", viewer: "v1" });
    session.cancel();
    assert.equal(session.getStartZeroFor(), null);

    session.armLaunch({ hash: "#/player/r", nextToken: 5, viewer: "v1", fromStart: true });
    session.carryStartZeroOnSpare({ veraFromZero: true, videoId: "tt1:1:2", viewer: "v1" });
    session.clearResume();
    assert.equal(session.getStartZeroFor(), null);
    assert.equal(session.consumeLaunch("#/player/r", "v1").startZero, false);
  });

  test("direct resume ownership checks link, viewer, and nextToken on consumeLaunch and takePendingResume", () => {
    const session = createPlaybackSession();
    const resume = { link: "#/player/saved", type: "series", id: "tt1", videoId: "tt1:2:3", nextToken: 42, viewer: "B" };

    // Mismatched viewer rejects resume
    session.armLaunch({ hash: "#/player/saved", nextToken: 42, viewer: "A", resume });
    assert.equal(session.consumeLaunch("#/player/saved", "A").resume, null);

    // Matching link, viewer, and token delivers resume and suppresses startZero
    session.armLaunch({ hash: "#/player/saved", nextToken: 42, viewer: "B", fromStart: true, resume });
    const ok = session.consumeLaunch("#/player/saved", "B");
    assert.deepEqual(ok.resume, resume);
    assert.equal(ok.startZero, false);

    // takePendingResume consumes once for matching hash
    session.armLaunch({ hash: "#/player/saved", nextToken: 42, viewer: "B", resume });
    assert.equal(session.takePendingResume("#/player/other"), null);
    assert.deepEqual(session.takePendingResume("#/player/saved"), resume);
    assert.equal(session.takePendingResume("#/player/saved"), null);
  });
});

describe("vera/bridge/playback-session.js: failure classification, close outcomes, finished & route helpers", () => {
  test("classifyFailure distinguishes link errors, gone links, decoder failures, and mobile vs TV external offers", () => {
    const decMobile = classifyFailure({ code: "ERROR_CODE_DECODER_INIT_FAILED", message: "decoder failed", isPhone: true, resumed: false });
    assert.equal(decMobile.isDecoderFailure, true);
    assert.equal(decMobile.isResumeLinkError, false);
    assert.equal(decMobile.isGoneLinkError, false);
    assert.equal(decMobile.offerOtherApp, true);

    const decTv = classifyFailure({ code: "ERROR_CODE_DECODER_INIT_FAILED", message: "decoder failed", isPhone: false, resumed: false });
    assert.equal(decTv.isDecoderFailure, true);
    assert.equal(decTv.offerOtherApp, false, "TV never offers external app");

    const decResumed = classifyFailure({ code: "ERROR_CODE_DECODER_INIT_FAILED", message: "decoder failed", isPhone: true, resumed: true });
    assert.equal(decResumed.offerOtherApp, false, "direct resume falls back to title page instead of external app");

    const gone403 = classifyFailure({ code: "ERROR_CODE_IO_BAD_HTTP_STATUS", message: "HTTP 403 Forbidden", isPhone: true, resumed: true });
    assert.equal(gone403.isResumeLinkError, true);
    assert.equal(gone403.isGoneLinkError, true);
    assert.equal(gone403.isTransientLinkError, false);
    assert.equal(gone403.offerOtherApp, false);

    const timeout = classifyFailure({ code: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT", message: "connection timed out", isPhone: true, resumed: true });
    assert.equal(timeout.isResumeLinkError, true);
    assert.equal(timeout.isGoneLinkError, false);
    assert.equal(timeout.isTransientLinkError, true);

    assert.equal(isResumeLinkError("ERROR_CODE_DECODING_FAILED", "network"), false);
    assert.equal(isGoneLinkError(null, "410 Gone"), true);
    assert.equal(isDecoderFailure(null, "ParserException: malformed container format", true), false);
    assert.equal(isDecoderFailure(null, "the file format isn't supported", true), true);
    assert.equal(VERA_OFFER_ELSEWHERE.has("ERROR_CODE_DECODER_INIT_FAILED"), true);
  });

  test("classifyCloseOutcome handles late drops vs early drops vs gone links vs decoder failures", () => {
    const lateDrop = classifyCloseOutcome({
      error: "the connection failed",
      veraFailed: "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED",
      veraResumed: {},
      veraRendered: true,
      playedMs: 60000,
    });
    assert.equal(lateDrop.lateDrop, true);
    assert.equal(lateDrop.played10, true);
    assert.equal(lateDrop.closeFailed, false);

    const earlyDrop = classifyCloseOutcome({
      error: "the connection failed",
      veraFailed: "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED",
      veraResumed: {},
      veraRendered: true,
      playedMs: 5000,
    });
    assert.equal(earlyDrop.lateDrop, false);
    assert.equal(earlyDrop.closeFailed, true);
    assert.equal(earlyDrop.closeTransient, true);

    const lateGone = classifyCloseOutcome({
      error: "HTTP 404 Not Found",
      veraFailed: "ERROR_CODE_IO_BAD_HTTP_STATUS",
      veraResumed: {},
      veraRendered: true,
      playedMs: 60000,
    });
    assert.equal(lateGone.lateDrop, false);
    assert.equal(lateGone.closeFailed, true);
    assert.equal(lateGone.closeTransient, false);
  });

  test("veraFinished, shouldCheckContinueWatching, and route parsing helpers", () => {
    const dur = 2_880_000;
    assert.equal(veraFinished(2_452_000, dur, false, null, [2460, 0]), true);
    assert.equal(veraFinished(2_445_000, dur, false, null, [2460, 0]), false);
    assert.equal(veraFinished(dur * 0.9, dur, false, null, [0, 0]), true);
    assert.equal(veraFinished(dur, dur, true, "err", [2460, 0]), false);

    const check = shouldCheckContinueWatching({
      isPhone: true,
      closing: { veraTitle: "tt1", veraLogTitle: "tt1:1:2", viewer: "v1", veraLogAccount: "a1", veraPlayedMs: 65000 },
      timeMs: 300_000,
      durationMs: dur,
      ended: false,
      error: null,
      next: false,
      currentViewer: "v1",
      logEnabled: true,
    });
    assert.deepEqual(check, { id: "tt1", title: "tt1:1:2", owner: { viewer: "v1", account: "a1" } });
    assert.equal(shouldCheckContinueWatching({
      isPhone: true,
      closing: { veraTitle: "tt1", viewer: "v1", veraPlayedMs: 65000 },
      timeMs: 300_000,
      durationMs: dur,
      ended: false,
      error: null,
      next: false,
      currentViewer: "v2",
      logEnabled: true,
    }), null);

    assert.equal(veraRouteVideoId("#/player/enc/a/b/series/tt1/tt1%3A1%3A2?x=1"), "tt1:1:2");
    assert.equal(veraRouteVideoId("#/player/enc/a/b/movie/tt7"), "tt7");
    assert.equal(veraDetailRouteForPlayer("#/player/enc/a/b/series/tt1/tt1%3A1%3A2"), "#/detail/series/tt1/tt1%3A1%3A2");
    assert.equal(veraDetailRouteForPlayer("#/player/enc/a/b/movie/tt7/tt7"), "#/detail/movie/tt7");
    assert.equal(matchesNextDetail("#/detail/series/tt1/tt1%3A1%3A2", { type: "series", metaId: "tt1", videoId: "tt1:1:2" }), true);
    assert.deepEqual(parseDetailRoute("#/detail/series/tt1/tt1%3A1%3A2"), { type: "series", id: "tt1", videoId: "tt1:1:2" });
  });
});

describe("vera/bridge/plugin-adapter.js & createPlaybackHandoff integration", () => {
  test("createPluginAdapter exposes every PLUGIN_PLAYBACK_API group and degrades safely when window.__dxbi is absent", () => {
    const empty = createPluginAdapter({ win: {} });
    assert.deepEqual(Object.keys(empty).sort(), Object.keys(PLUGIN_PLAYBACK_API).sort());
    assert.equal(empty.viewer.current(), "");
    assert.equal(empty.viewer.resumeAccountStrict(), null);
    assert.deepEqual(empty.streams.choices("tt1", "#/player/a"), []);
    assert.deepEqual(empty.streams.order("tt1"), []);
    assert.equal(empty.nextUp.delay(), "10");
    assert.equal(empty.party.isGuest(), false);
    assert.equal(empty.engine.present(), false);
    // The watch diary's input, frozen before anything uses it (stats plan, Track W)
    for (const name of ["diaryStart", "diaryProgress", "diaryClose"]) {
      assert.ok(PLUGIN_PLAYBACK_API.diagnostics.includes(name), name);
      assert.equal(empty.diagnostics[name]({ playbackId: "p1" }), undefined, `${name} without the plugin`);
    }
    assert.ok(PLUGIN_PLAYBACK_API.streams.includes("veraAdultMarkedOf"));

    const calls = [];
    const win = {
      __veraSaved: { "#/player/a": { link: "#/player/b", title: "S1 E2" } },
      veraLog: { account: () => "acct-1", enabled: () => true, attemptId: () => "att-1", add: (...a) => calls.push(["log", ...a]) },
      __dxbi: {
        settings: { autoSkip: "intro", veraSkipCredits: true },
        veraViewer: () => "v1",
        veraResumeGeneration: () => 3,
        veraResumeAccount: () => "acct-1",
        veraResumePlaying: (...a) => calls.push(["resumePlaying", ...a]),
        veraPlayed: (...a) => { calls.push(["played", ...a]); return { manual: false }; },
        veraUpNext: () => "15",
        partyInfo: () => ({ host: false, code: "ABC", people: ["Host"] }),
        diaryStart: (...a) => calls.push(["diaryStart", ...a]),
        diaryProgress: (...a) => calls.push(["diaryProgress", ...a]),
        diaryClose: (...a) => calls.push(["diaryClose", ...a]),
        phone: {
          viewers: () => ({ accent: "#E50914" }),
          veraNextLink: () => "#/player/next",
          veraCalledOff: (...a) => calls.push(["calledOff", ...a]),
        },
      },
      __dxbiEngine: {
        veraRepush: (f) => calls.push(["repush", f]),
        veraResumeFailed: (info) => calls.push(["resumeFailed", info]),
      },
    };
    const adapter = createPluginAdapter({ win });
    assert.equal(adapter.viewer.current(), "v1");
    assert.equal(adapter.viewer.resumeGeneration(), 3);
    assert.equal(adapter.viewer.resumeAccountStrict(), "acct-1");
    assert.equal(adapter.viewer.phoneAccent(), "#E50914");
    assert.equal(adapter.nextUp.delay(), "15");
    assert.equal(adapter.nextUp.link(true), "#/player/next");
    assert.deepEqual(adapter.nextUp.savedNext("#/player/a"), { link: "#/player/b", title: "S1 E2" });
    assert.equal(adapter.party.isGuest(), true);
    assert.equal(adapter.party.isHost(), false);
    assert.equal(adapter.engine.present(), true);
    adapter.resume.playing("tt1", "#/player/a", { playbackId: "p1" });
    adapter.streams.played(true, false);
    adapter.viewer.calledOff("#/player/a", 7);
    adapter.engine.repush(["continue_watching_preview"]);
    assert.deepEqual(calls.map((c) => c[0]), ["resumePlaying", "played", "calledOff", "repush"]);
    adapter.diagnostics.diaryStart({ playbackId: "p1" });
    adapter.diagnostics.diaryProgress({ playbackId: "p1", playedMs: 1000 });
    adapter.diagnostics.diaryClose({ playbackId: "p1", ended: true });
    assert.deepEqual(calls.slice(4), [
      ["diaryStart", { playbackId: "p1" }],
      ["diaryProgress", { playbackId: "p1", playedMs: 1000 }],
      ["diaryClose", { playbackId: "p1", ended: true }],
    ]);
  });

  test("createPlaybackHandoff drives Restart -> spare 0:00 and direct Resume without any window.__vera* globals", async () => {
    const played = [];
    const fallbacks = [];
    let pendingClose = "";
    const location = {
      hash: "#/detail/series/tt1",
      href: "https://vera.local/#/detail/series/tt1",
      replace(h) { this.hash = h; },
    };
    const win = {
      location,
      history: { back() { location.hash = "#/detail/series/tt1"; } },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __dxbi: {
        settings: { autoSkip: "off" },
        veraViewer: () => "v1",
        veraResumeGeneration: () => 1,
        veraResumeAccount: () => "acct-1",
        veraResumePlaying() {},
        veraPlayed: () => ({ manual: false, videoId: "tt1:1:2" }),
        veraQuickPlayNext: async () => {
          location.hash = "#/player/spare";
          return "1080p Spare";
        },
        phone: { viewers: () => ({ accent: "#fff" }) },
      },
      __dxbiEngine: {
        veraResumeFailed: (info) => fallbacks.push(info),
      },
    };
    const tv = {};
    const host = {
      raw: {},
      capabilities: { phone: true },
      callbacks: { dismissTorrentPrompt() {} },
      native: {
        play: (raw) => played.push(JSON.parse(raw)),
        takePendingClose: () => { const r = pendingClose; pendingClose = ""; return r; },
        activePlayback: () => "",
        veraResumeFallback: (tok, info) => fallbacks.push({ tok, info }),
        veraNextEnd() {},
        control() {},
      },
    };
    const state = {
      selected: {
        stream: { url: "https://cdn.example/video.mkv", name: "1080p" },
        metaRequest: { path: { type: "series", id: "tt1" } },
        streamRequest: { path: { id: "tt1:1:2" } },
      },
      stream: { type: "Ready", content: { url: "https://cdn.example/video.mkv" } },
      metaItem: { type: "Ready", content: { id: "tt1", type: "series", name: "Show", videos: [{ id: "tt1:1:2", season: 1, episode: 2 }] } },
      libraryItem: { state: { video_id: "tt1:1:2", timeOffset: 600_000 } },
      subtitles: [],
    };
    const hub = {
      core: () => ({
        getState: async (model) => (model === "player" ? state : { profile: { settings: {} } }),
        dispatch() {},
      }),
    };

    const handoffCtrl = createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), win });
    try {
      // 1. Restart from 0:00 via playRoute(..., { fromStart: true })
      tv.playRoute("#/player/first", 0, undefined, undefined, { fromStart: true });
      handoffCtrl.onRoute();
      for (let i = 0; i < 40 && played.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(played.length, 1);
      assert.equal(played[0].startMs, 0, "Restart starts at 0:00");
      assert.equal("__veraStartZero" in win, false);
      assert.equal("__veraStartZeroFor" in win, false);
      assert.equal("__veraResume" in win, false);

      // 2. First stream fails -> closeHandoff carries startZero on spare -> spare starts at 0:00 too
      pendingClose = JSON.stringify({
        hash: "#/player/first",
        playbackId: played[0].playbackId,
        timeMs: 0,
        durationMs: 0,
        ended: false,
        error: "network failed",
        next: false,
      });
      tv.playerClosed();
      for (let i = 0; i < 80 && location.hash !== "#/player/spare"; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(location.hash, "#/player/spare");
      handoffCtrl.onRoute();
      for (let i = 0; i < 40 && played.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(played.length, 2);
      assert.equal(played[1].startMs, 0, "Restart's spare starts at 0:00 too");

      // 3. Direct resume via playRoute(..., { resume }) starts at saved position (600_000 ms), never 0:00
      const resume = { link: "#/player/resumed", type: "series", id: "tt1", videoId: "tt1:1:2", nextToken: 77, viewer: "v1", accountGen: 1 };
      tv.playRoute("#/player/resumed", 77, undefined, undefined, { fromStart: false, resume });
      handoffCtrl.onRoute();
      for (let i = 0; i < 40 && played.length < 3; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(played.length, 3);
      assert.equal(played[2].startMs, 600_000, "direct resume keeps saved position");
      assert.equal("__veraResume" in win, false);

      // 4. Tokenless cancelNext(0) while handoff A is active clears both a queued launch for hash B AND switchedAt for hash A
      tv.playRoute("#/player/queued-b", 0, undefined, undefined, { fromStart: true });
      tv.cancelNext(0);
      location.hash = "#/player/queued-b";
      handoffCtrl.onRoute();
      for (let i = 0; i < 40 && played.length < 4; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(played.length, 4);
      assert.equal(played[3].startMs, 600_000, "cancelNext(0) cleared queued fromStart launch for hash B");
      const sess = createPlaybackSession();
      sess.armLaunch({ hash: "#/player/h-a", switched: { hash: "#/player/h-a", pos: 123, viewer: "v1" } });
      sess.consumeLaunch("#/player/h-a", "v1");
      sess.armLaunch({ hash: "#/player/h-b", nextToken: 9 });
      const sup = sess.supersede("#/player/h-a", 0);
      assert.equal(sup.pendingMatch, true, "tokenless supersede clears queued launch for hash B");
      assert.equal(sess.consumeSwitched("#/player/h-a", "v1"), null, "tokenless supersede also clears switchedAt for active hash A");
    } finally {
      tv.cancelHandoff();
    }
  });

  // Android closed Vera while another app (or Vera's own player) played: as the page starts again the app parks it at
  // #/dxbi once the core is there, often after the plugin has already put it back at the player's address
  for (const core of ["after the plugin", "before the plugin"]) test(`a place kept over a restart reaches Stremio, the core ready ${core}`, async () => {
    const entries = ["#/dxbi"], sent = [], dispatched = [];
    let handoff = null;
    const location = {
      get hash() { return entries.at(-1); },
      set hash(h) { if (h !== entries.at(-1)) { entries.push(h); queueMicrotask(() => handoff.onRoute()); } },
      get href() { return "https://vera.local/" + this.hash; },
      replace(h) { entries[entries.length - 1] = h; },
    };
    const win = {
      location,
      history: { back() { if (entries.length > 1) entries.pop(); queueMicrotask(() => handoff.onRoute()); } },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __dxbi: { settings: {}, veraViewer: () => "v1", veraResumeGeneration: () => 1, veraPlayed: () => null, phone: {} },
    };
    const close = { hash: "#/player/ep", playbackId: "p1", viewer: "v1", videoId: "tt1:1:2", timeMs: 600_000, durationMs: 3_600_000, ended: false, error: null, next: false };
    let kept = JSON.stringify(close);
    let loaded = false, ready;
    const coreReady = new Promise((r) => { ready = r; });
    const selected = { stream: { url: "https://cdn.example/a.mkv" }, metaRequest: { path: { type: "series", id: "tt1" } }, streamRequest: { path: { id: "tt1:1:2" } } };
    const tv = {};
    const hub = { core: () => win.core || {}, coreReady };
    const startCore = () => {
      win.core = {
        getState: async (model) => (model === "player" ? (loaded && location.hash === close.hash ? { selected } : { selected: null }) : { profile: { settings: {} } }),
        dispatch: (a) => dispatched.push(a),
      };
      ready();
    };
    win.__veraBridge = { tv, coreReady };
    handoff = createPlaybackHandoff({
      host: { raw: {}, capabilities: { phone: true }, callbacks: { dismissTorrentPrompt() {} }, native: { play() {}, activePlayback: () => "", takePendingClose: () => { const c = kept; kept = ""; return c; }, control() {}, veraNextEnd() {} } },
      hub, tv, readSettings: () => ({}), win,
    });
    const engine = createEngineRpc({ win, send: (m) => sent.push(m), hub, setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; } });
    const park = async () => { await engine.handle({ id: 7, op: "go", args: { hash: "#/dxbi" } }); assert.equal(sent.find((m) => m.id === 7)?.ok, true); };
    if (core === "before the plugin") { startCore(); await park(); }
    const picked = handoff.resumePlayback();
    if (core === "after the plugin") { await new Promise((r) => setTimeout(r, 300)); startCore(); await park(); }
    assert.equal(location.hash, close.hash, "still at the player's address");
    loaded = true;
    await picked;
    for (let i = 0; i < 100 && tv.holdsPage(); i++) await new Promise((r) => setTimeout(r, 20));
    const times = dispatched.filter((a) => a.action === "Player").map((a) => a.args).filter((a) => a.args?.time === 600_000);
    assert.ok(times.length > 0, "its place was told: " + JSON.stringify(dispatched));
    assert.equal(location.hash, "#/dxbi", "and the page is parked again");
    await engine.handle({ id: 8, op: "go", args: { hash: "#/dxbi" } });
    assert.equal(tv.holdsPage(), false);
  });
});
