// Behavior tests for the Chromecast JS bridge upgrade:
// 1. playback-session.js: veraCastAuto across armLaunch -> consumeLaunch, reset & no leak
// 2. playback.js / payload.js / retry-close.js: Next, autoplay, Quality, spare retry carrying
//    target: "Cast" + veraCastAuto: true ONLY when the close record carries veraTarget: "Cast"
// 3. Phone play after a Cast stays on the phone
// 4. Shared pure predicate (isCastableStream / hasCustomRequestHeaders) on both object shapes
// 5. streams-bridge.js: castable flag on every option, castPick under veraPick.withCasting,
//    link check & castable-only spares, counted as automatic (not manual)
// 6. up-next.js: Cast target picks castable-only next stream & re-checks/re-searches phone-prepared picks
// 7. plugin-api.js: Quality rows flagged with castable (not filtered), Cast stand-ins/retries/spares castable-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createStreamPicker, veraSoundOf } from "../../picker/core.js";
import { adultCtx, readyMeta } from "../adult-globals.mjs";

const plugin = readFileSync(new URL("../../../dxbi.plugin.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const TR = "https://addon.test/manifest.json";

function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing block: ${start} .. ${end}`);
  return source.slice(from, to);
}

function packStream(st, { type = "series", metaId = "tt1", videoId = "tt1:1:2" } = {}) {
  const enc = encodeURIComponent(deflateSync(JSON.stringify(st)).toString("base64"));
  return `#/player/${enc}/${encodeURIComponent(TR)}/${encodeURIComponent(TR)}/${type}/${encodeURIComponent(metaId)}/${encodeURIComponent(videoId)}`;
}

// Load the real synced predicate from dxbi.plugin.js (originating in vera/playback/up-next.js).
function tryPredicateSrc() {
  const start = "  function hasCustomRequestHeaders(";
  const end = "  // Vera: the next episode by Vera's rules";
  const from = plugin.indexOf(start);
  const to = from >= 0 ? plugin.indexOf(end, from + start.length) : -1;
  return from >= 0 && to > from ? plugin.slice(from, to) : "";
}

function loadPredicate() {
  const src = tryPredicateSrc();
  assert.ok(src, "shared predicate hasCustomRequestHeaders / isCastableStream missing from dxbi.plugin.js");
  return vm.runInNewContext(`${src}\n({ hasCustomRequestHeaders, isCastableStream })`, { Object, String, Array });
}

function tryLoadPredicate() {
  const src = tryPredicateSrc();
  return src ? vm.runInNewContext(`${src}\n({ hasCustomRequestHeaders, isCastableStream })`, { Object, String, Array }) : null;
}

// ---------------------------------------------------------------------------
// 1. playback-session.js: veraCastAuto lifecycle
// ---------------------------------------------------------------------------
describe("playback-session.js: veraCastAuto armLaunch / consumeLaunch / reset", () => {
  test("veraCastAuto survives armLaunch -> consumeLaunch and does not leak to the next launch", () => {
    const session = createPlaybackSession();
    const armed = session.armLaunch({
      hash: "#/player/ep2",
      nextToken: 41,
      target: "Cast",
      veraCastAuto: true,
      viewer: "v1",
    });
    assert.equal(armed.armed, true);
    assert.equal(session.peekLaunch().veraCastAuto, true);

    const consumed = session.consumeLaunch("#/player/ep2", "v1");
    assert.equal(consumed.matched, true);
    assert.equal(consumed.target, "Cast");
    assert.equal(consumed.veraCastAuto, true);
    assert.equal(session.peekLaunch(), null);

    // Unarmed follow-up launch must not inherit veraCastAuto or target
    const nextUnarmed = session.consumeLaunch("#/player/ep3", "v1");
    assert.equal(nextUnarmed.matched, false);
    assert.equal(nextUnarmed.target, undefined);
    assert.equal(nextUnarmed.veraCastAuto, undefined);

    // Subsequent phone launch must not inherit veraCastAuto
    session.armLaunch({ hash: "#/player/phone1", nextToken: 42, target: "Player", viewer: "v1" });
    const phone = session.consumeLaunch("#/player/phone1", "v1");
    assert.equal(phone.matched, true);
    assert.equal(phone.target, "Player");
    assert.equal(phone.veraCastAuto, undefined);
  });

  test("veraCastAuto resets on hash mismatch, discardLaunch, cancel, and supersede like target", () => {
    const session = createPlaybackSession();
    session.armLaunch({ hash: "#/player/a", nextToken: 10, target: "Cast", veraCastAuto: true, viewer: "v1" });
    const miss = session.consumeLaunch("#/player/other", "v1");
    assert.equal(miss.matched, false);
    assert.equal(miss.target, undefined);
    assert.equal(miss.veraCastAuto, undefined);
    assert.equal(miss.discarded.veraCastAuto, true);

    session.armLaunch({ hash: "#/player/b", nextToken: 11, target: "Cast", veraCastAuto: true, viewer: "v1" });
    session.discardLaunch();
    assert.equal(session.consumeLaunch("#/player/b", "v1").veraCastAuto, undefined);

    session.armLaunch({ hash: "#/player/c", nextToken: 12, target: "Cast", veraCastAuto: true, viewer: "v1" });
    session.cancel();
    assert.equal(session.consumeLaunch("#/player/c", "v1").veraCastAuto, undefined);

    session.armLaunch({ hash: "#/player/d", nextToken: 13, target: "Cast", veraCastAuto: true, viewer: "v1" });
    session.supersede("#/player/d", 13);
    assert.equal(session.consumeLaunch("#/player/d", "v1").veraCastAuto, undefined);
  });
});

// ---------------------------------------------------------------------------
// 2 & 3. End-to-end bridge handoff: close veraTarget: "Cast" vs absent + phone after cast
// ---------------------------------------------------------------------------
function makeBridgeHarness({ dx = {}, streamsByHash = {} } = {}) {
  const played = [];
  const replaced = [];
  const toasts = [];
  const endedTokens = [];
  const dispatched = [];
  let pendingClose = null;
  let activeJson = "";
  let backCalls = 0;

  const location = {
    hash: "#/detail/series/tt1/tt1:1:1",
    href: "https://vera.local/#/detail/series/tt1/tt1:1:1",
    replace: (link) => {
      replaced.push(link);
      location.hash = link;
    },
  };
  const win = {
    location,
    history: { back() { backCalls++; } },
    navigator: { onLine: true },
    document: { querySelectorAll: () => [] },
    addEventListener() {},
    __dxbi: {
      veraViewer: () => "v1",
      veraPlayNote() {},
      veraPlayed: () => ({ manual: false, videoId: "tt1:1:1" }),
      veraRetried() {},
      veraLinkVerdict: async () => "allow",
      veraQualityLink: async (link) => link,
      ...(tryLoadPredicate() ? { veraIsCastableStream: tryLoadPredicate().isCastableStream } : {}),
      phone: {
        viewers: () => ({ accent: "#E50914" }),
        veraNextPeek: () => null,
        veraNextPeekAsync: async () => null,
        veraNextCommit: (r) => r?.hash || null,
      },
      ...dx,
    },
    __dxbiEngine: {
      veraRepush() {},
      afterPlaying() {},
    },
  };
  const native = {
    activePlayback: () => activeJson,
    takePendingClose: () => {
      const r = pendingClose;
      pendingClose = null;
      return r;
    },
    play: (json) => {
      activeJson = json;
      played.push(JSON.parse(json));
    },
    control() {},
    veraNextEnd: (tok) => endedTokens.push(tok),
    veraOfferOtherApp() {},
  };
  const session = createPlaybackSession();
  const tv = {};
  const host = { raw: {}, capabilities: { phone: true }, callbacks: { dismissTorrentPrompt() {} }, native };
  const hub = {
    core: () => ({
      getState: async (model) => {
        if (model === "ctx") return { profile: { settings: {} } };
        const info = streamsByHash[location.hash];
        if (!info) return {};
        return {
          selected: {
            stream: info.st,
            metaRequest: { base: TR, path: { type: "series", id: "tt1" } },
            streamRequest: { path: { id: info.videoId || "tt1:1:1" } },
          },
          metaItem: { type: "Ready", content: { id: "tt1", type: "series", name: "Show", videos: [{ id: info.videoId || "tt1:1:1", season: 1, episode: 1 }] } },
          libraryItem: { state: {} },
          subtitles: [],
          nextVideo: info.nextVideo || null,
        };
      },
      dispatch: (action) => dispatched.push(action),
    }),
  };

  const ctrl = createPlaybackHandoff({
    host, hub, tv, readSettings: () => ({}), toast: (t) => toasts.push(t), session, win,
  });

  const settle = async () => {
    for (let i = 0; i < 60 && (session.getPhase() === "preparing" || session.getPhase() === "closing_saving" || session.getPhase() === "closing_resolving" || session.getPhase() === "finding_next"); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 15));
  };

  const launch = async (hash, { token = 0, target, opts = {} } = {}) => {
    tv.playRoute(hash, token, target, false, opts);
    ctrl.onRoute();
    await settle();
    return played.at(-1);
  };

  const closeCurrent = async (fields) => {
    const active = session.getActive();
    assert.ok(active, "expected active playback before close");
    pendingClose = JSON.stringify({
      hash: active.hash,
      playbackId: active.playbackId,
      durationMs: 2_400_000,
      timeMs: 300_000,
      ended: false,
      next: false,
      ...fields,
    });
    tv.playerClosed();
    await settle();
    // If replaceWith navigated to a new #/player/... route, simulate the browser hashchange firing onRoute
    if (session.peekLaunch() && /^#\/player\//.test(location.hash)) {
      ctrl.onRoute();
      await settle();
    }
  };

  const cleanup = () => {
    tv.cancelHandoff();
  };

  const harness = { ctrl, tv, session, win, location, played, replaced, toasts, endedTokens, dispatched, launch, closeCurrent, settle, cleanup, setPendingClose: (c) => { pendingClose = JSON.stringify(c); }, setActiveJson: (j) => { activeJson = j; }, backCalls: () => backCalls };
  activeHarnesses.push(harness);
  return harness;
}

const activeHarnesses = [];
afterEach(() => {
  while (activeHarnesses.length) activeHarnesses.pop().cleanup();
});

describe("bridge close veraTarget: 'Cast' -> Next, autoplay, Quality, spare retry, and phone-after-cast", () => {
  const stEp1 = { name: "1080p", url: "https://cdn.test/ep1.mkv" };
  const stEp2 = { name: "1080p", url: "https://cdn.test/ep2.mkv" };
  const stQ720 = { name: "720p", url: "https://cdn.test/ep1-720.mkv" };
  const stSpare = { name: "1080p spare", url: "https://cdn.test/ep1-spare.mkv" };
  const stPhone = { name: "phone", url: "https://cdn.test/phone.mkv" };

  const hEp1 = packStream(stEp1, { videoId: "tt1:1:1" });
  const hEp2 = packStream(stEp2, { videoId: "tt1:1:2" });
  const hQ720 = packStream(stQ720, { videoId: "tt1:1:1" });
  const hSpare = packStream(stSpare, { videoId: "tt1:1:1" });
  const hPhone = packStream(stPhone, { videoId: "tt1:1:3" });

  const streamsByHash = {
    [hEp1]: { st: stEp1, videoId: "tt1:1:1" },
    [hEp2]: { st: stEp2, videoId: "tt1:1:2" },
    [hQ720]: { st: stQ720, videoId: "tt1:1:1" },
    [hSpare]: { st: stSpare, videoId: "tt1:1:1" },
    [hPhone]: { st: stPhone, videoId: "tt1:1:3" },
  };

  test("Next, autoplay, Quality switch, and spare retry (both retry loop and scoped quickPlayNext) go to Cast with veraCastAuto: true when close carries veraTarget: 'Cast'", async () => {
    const nextPeekCalls = [];
    const qualityCalls = [];
    const quickSpareCalls = [];

    // 1. Manual Next (ended: false, next: true, veraTarget: "Cast") even if initial launch was on Phone (Phone -> Cast handoff)
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          phone: {
            viewers: () => ({ accent: "#E50914" }),
            veraNextPeek: (_pid, opts) => { nextPeekCalls.push(opts); return { hash: hEp2 }; },
            veraNextCommit: (r) => r.hash,
          },
        },
      });
      const first = await h.launch(hEp1, { target: "Player" });
      assert.equal(first.veraTarget, "Player");
      assert.equal("veraCastAuto" in first, false);

      await h.closeCurrent({ ended: false, next: true, nextToken: 101, veraTarget: "Cast" });
      const second = h.played.at(-1);
      assert.equal(h.played.length, 2);
      assert.equal(second.hash, hEp2);
      assert.equal(second.veraTarget, "Cast");
      assert.equal(second.veraCastAuto, true);
      assert.equal(nextPeekCalls.at(-1)?.target, "Cast");
      h.cleanup();
    }

    // (what the phone says when a video moves, and that a TV needs a next episode even when it's downloaded)
    {
      const ticks = [];
      const h = makeBridgeHarness({
        streamsByHash,
        dx: { phone: { viewers: () => ({ accent: "#E50914" }), veraNextTick: (ms) => ticks.push(ms) } },
      });
      h.win.__veraSaved = { [hEp1]: { link: hEp2, title: "S1 E2" } };
      const { playbackId } = await h.launch(hEp1, { target: "Player" });
      h.tv.onProgress(1000, 2_400_000, false, playbackId, 0, false);
      assert.deepEqual(ticks, [], "the phone plays the download");
      h.tv.playbackMoved("another", "Cast");
      assert.equal(h.tv.activeTarget(), "Player");
      h.tv.playbackMoved(playbackId, "Cast");
      assert.equal(h.tv.activeTarget(), "Cast");
      h.tv.onProgress(2000, 2_400_000, false, playbackId, 0, false);
      assert.deepEqual(ticks, [2000]);
      h.tv.playbackMoved(playbackId, "");
      assert.equal(h.tv.activeTarget(), "");
      h.tv.onProgress(3000, 2_400_000, false, playbackId, 0, false);
      assert.deepEqual(ticks, [2000]);
      h.cleanup();
    }

    // (Vera was closed while the TV played on: its new page takes the cast as its own, and writes its place again)
    {
      const before = makeBridgeHarness({ streamsByHash });
      const playback = await before.launch(hEp1, { target: "Cast" });
      before.cleanup();
      const places = (h) => h.dispatched.filter((a) => a.args?.action === "Seek").map((a) => a.args.args.time);

      const h = makeBridgeHarness({ streamsByHash });
      h.location.hash = "#/dxbi";
      h.tv.restoreCastPlayback();
      await h.settle();
      assert.equal(h.location.hash, "#/dxbi", "nothing to take up");
      h.setActiveJson(JSON.stringify(playback));
      h.tv.restoreCastPlayback();
      await h.settle();
      assert.equal(h.tv.activeTarget(), "Cast");
      h.tv.onProgress(600_000, 2_400_000, false, playback.playbackId, 0, false);
      assert.deepEqual(places(h), [600_000]);
      h.cleanup();

      // (its last place, when the TV has ended it by then: written once, and nothing plays after it)
      for (const [viewer, written] of [["v1", [900_000]], ["v2", []]]) {
        const late = makeBridgeHarness({ streamsByHash });
        late.location.hash = "#/dxbi";
        late.setPendingClose({ ...playback, viewer, timeMs: 900_000, durationMs: 2_400_000, ended: false, next: false, error: null, veraSwitch: null });
        late.tv.restoreCastPlayback();
        late.tv.playerClosed();
        await late.settle();
        await late.settle();
        assert.deepEqual(places(late), written, viewer);
        assert.equal(late.session.getActive(), null);
        assert.equal(late.played.length, 0);
        late.cleanup();
      }
    }

    // 2. Autoplay Next (ended: true, next: true, veraTarget: "Cast")
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          phone: {
            viewers: () => ({ accent: "#E50914" }),
            veraNextPeek: () => ({ hash: hEp2 }),
            veraNextCommit: (r) => r.hash,
          },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ timeMs: 2_390_000, ended: true, next: true, nextToken: 102, veraTarget: "Cast" });
      const second = h.played.at(-1);
      assert.equal(h.played.length, 2);
      assert.equal(second.hash, hEp2);
      assert.equal(second.veraTarget, "Cast");
      assert.equal(second.veraCastAuto, true);
      h.cleanup();
    }

    // 3. Quality switch (veraSwitch, veraTarget: "Cast")
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          veraQualityLink: async (link, opts) => { qualityCalls.push({ link, opts }); return link; },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ veraSwitch: hQ720, nextToken: 103, veraTarget: "Cast" });
      const second = h.played.at(-1);
      assert.equal(h.played.length, 2);
      assert.equal(second.hash, hQ720);
      assert.equal(second.veraTarget, "Cast");
      assert.equal(second.veraCastAuto, true);
      assert.equal(qualityCalls.at(-1)?.opts?.target, "Cast");
      h.cleanup();
    }

    // 4a. Automatic retry via veraRetryStream (veraFailed + veraNext, veraTarget: "Cast")
    {
      const retryCalls = [];
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          veraStreamOrder: () => [hEp1, hSpare],
          veraQualityLink: async (link, opts) => { retryCalls.push({ link, opts }); return link; },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ error: "Cast load failed", veraFailed: "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", nextToken: 104, veraTarget: "Cast" });
      const second = h.played.at(-1);
      assert.equal(h.played.length, 2);
      assert.equal(second.hash, hSpare);
      assert.equal(second.veraTarget, "Cast");
      assert.equal(second.veraCastAuto, true);
      assert.deepEqual(retryCalls.at(-1)?.opts, { exact: true, target: "Cast" });
      h.cleanup();
    }

    // 4b. Automatic spare retry via scoped veraQuickPlayNext (error without veraFailed, nextToken + veraTarget: "Cast")
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          veraQuickPlayNext: async (_vid, _hash, opts) => {
            quickSpareCalls.push(opts);
            assert.equal(opts.replaceWith(hSpare), true);
            return "1080p spare";
          },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ error: "Media load failed", nextToken: 105, veraTarget: "Cast" });
      const second = h.played.at(-1);
      assert.equal(h.played.length, 2);
      assert.equal(second.hash, hSpare);
      assert.equal(second.veraTarget, "Cast");
      assert.equal(second.veraCastAuto, true);
      assert.equal(quickSpareCalls.at(-1)?.target, "Cast");
      h.cleanup();
    }

    // 5. WebView-restart recovery (resumePlayback with pendingClose carrying veraTarget: "Cast")
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          phone: {
            viewers: () => ({ accent: "#E50914" }),
            veraNextPeek: () => ({ hash: hEp2 }),
            veraNextCommit: (r) => r.hash,
          },
        },
      });
      h.setActiveJson("");
      h.setPendingClose({
        hash: hEp1,
        playbackId: "pb-restart",
        viewer: "v1",
        videoId: "tt1:1:1",
        timeMs: 2_390_000,
        durationMs: 2_400_000,
        ended: true,
        next: true,
        nextToken: 106,
        veraTarget: "Cast",
      });
      await h.ctrl.resumePlayback();
      await h.settle();
      if (h.session.peekLaunch() && /^#\/player\//.test(h.location.hash)) {
        h.ctrl.onRoute();
        await h.settle();
      }
      const resumedNext = h.played.at(-1);
      assert.equal(h.played.length, 1);
      assert.equal(resumedNext.hash, hEp2);
      assert.equal(resumedNext.veraTarget, "Cast");
      assert.equal(resumedNext.veraCastAuto, true);
      h.cleanup();
    }
  });

  test("without veraTarget on close, Next / autoplay / Quality / spare retry NEVER go to Cast even if the first launch had veraTarget: 'Cast'", async () => {
    // 1. Manual Next (first launch was Cast, then Cast -> Phone handoff, Phone closes with no veraTarget)
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          phone: {
            viewers: () => ({ accent: "#E50914" }),
            veraNextPeek: () => ({ hash: hEp2 }),
            veraNextCommit: (r) => r.hash,
          },
        },
      });
      const first = await h.launch(hEp1, { target: "Cast" });
      assert.equal(first.veraTarget, "Cast");
      await h.closeCurrent({ ended: false, next: true, nextToken: 201 });
      const second = h.played.at(-1);
      assert.equal(h.played.length, 2);
      assert.equal(second.hash, hEp2);
      assert.equal("veraTarget" in second, false, "must not inherit Cast target from first launch");
      assert.equal("veraCastAuto" in second, false);
      h.cleanup();
    }

    // 2. Autoplay Next without veraTarget
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          phone: {
            viewers: () => ({ accent: "#E50914" }),
            veraNextPeek: () => ({ hash: hEp2 }),
            veraNextCommit: (r) => r.hash,
          },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ timeMs: 2_390_000, ended: true, next: true, nextToken: 202 });
      const second = h.played.at(-1);
      assert.equal("veraTarget" in second, false);
      assert.equal("veraCastAuto" in second, false);
      h.cleanup();
    }

    // 3. Quality switch without veraTarget
    {
      const qOpts = [];
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          veraQualityLink: async (link, opts) => { qOpts.push(opts); return link; },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ veraSwitch: hQ720, nextToken: 203 });
      const second = h.played.at(-1);
      assert.equal(second.hash, hQ720);
      assert.equal("veraTarget" in second, false);
      assert.equal("veraCastAuto" in second, false);
      assert.equal(qOpts[0], undefined, "qualityLink receives no target option without veraTarget on close");
      h.cleanup();
    }

    // 4. Spare retry (both veraRetryStream and scoped quickPlayNext) without veraTarget
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          veraStreamOrder: () => [hEp1, hSpare],
          veraQualityLink: async (link) => link,
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ error: "decoder error", veraFailed: "ERROR_CODE_DECODING_FAILED", nextToken: 204 });
      const second = h.played.at(-1);
      assert.equal(second.hash, hSpare);
      assert.equal("veraTarget" in second, false);
      assert.equal("veraCastAuto" in second, false);
      h.cleanup();
    }
    {
      const h = makeBridgeHarness({
        streamsByHash,
        dx: {
          veraQuickPlayNext: async (_vid, _hash, opts) => {
            assert.equal(opts.target, undefined);
            opts.replaceWith(hSpare);
            return "1080p spare";
          },
        },
      });
      await h.launch(hEp1, { target: "Cast" });
      await h.closeCurrent({ error: "io error", nextToken: 205 });
      const second = h.played.at(-1);
      assert.equal(second.hash, hSpare);
      assert.equal("veraTarget" in second, false);
      assert.equal("veraCastAuto" in second, false);
      h.cleanup();
    }
  });

  test("the last tick of a closing cast still says Cast, so the next episode prepared for the TV is kept", async () => {
    const targets = [];
    let h = null;
    h = makeBridgeHarness({ streamsByHash, dx: { phone: {
      viewers: () => ({ accent: "#E50914" }),
      veraNextTick: () => targets.push(h.tv.activeTarget()),
      veraNextPeek: () => null,
      veraNextPeekAsync: async () => null,
      veraNextCommit: (r) => r?.hash || null,
    } } });
    const cast = await h.launch(hEp1, { token: 1, target: "Cast" });
    assert.equal(cast.veraTarget, "Cast");
    await h.closeCurrent({ timeMs: 2_300_000 });
    assert.ok(targets.length > 0, "the close reports where it stopped");
    assert.ok(targets.every((t) => t === "Cast"), `ticks were for: ${targets.join(", ")}`);
  });

  test("a phone play after a cast (and after a Cast auto-next) stays on the phone with no veraCastAuto", async () => {
    const h = makeBridgeHarness({
      streamsByHash,
      dx: {
        phone: {
          viewers: () => ({ accent: "#E50914" }),
          veraNextPeek: () => ({ hash: hEp2 }),
          veraNextCommit: (r) => r.hash,
        },
      },
    });
    // Cast launch #1 -> auto Next launch #2 on Cast -> close Cast -> phone launch #3
    const cast1 = await h.launch(hEp1, { target: "Cast" });
    assert.equal(cast1.veraTarget, "Cast");
    assert.equal("veraCastAuto" in cast1, false);

    await h.closeCurrent({ ended: true, next: true, nextToken: 301, veraTarget: "Cast" });
    const cast2 = h.played.at(-1);
    assert.equal(cast2.veraTarget, "Cast");
    assert.equal(cast2.veraCastAuto, true);

    await h.closeCurrent({ ended: false, next: false, veraTarget: "Cast" });

    const phone3 = await h.launch(hPhone, { target: "Player" });
    assert.equal(phone3.hash, hPhone);
    assert.equal(phone3.veraTarget, "Player");
    assert.equal("veraCastAuto" in phone3, false, "veraCastAuto must never leak into a later phone play");
    h.cleanup();
  });

  test("the slow way to the next episode picks for the TV as well (findAnother)", async () => {
    const { veraPick, veraStreamRules } = createStreamPicker({
      settings: { veraMaxRate: "0", veraHdrScreen: "auto" },
      win: { matchMedia: () => ({ matches: true }), __dxbiTv: { deviceInfo: () => ({ phone: true, veraDecoders: { dv: true, hevc4k10: false, av1: true, vc1: true, mpeg2: true } }) } },
    });
    const of = (name, res, codec) => ({ st: { name, url: `https://cdn.test/${name}.mkv`, deepLinks: { player: `#/player/${name}` } }, addon: "A", torrent: false, hint: { filename: `Show.S01E02.${res}p.${name}.mkv` },
      d: { res, codec, instant: true, source: "WEB", rate: 10, size: 4e9, langs: ["English"], sound: "plain", veraTraits: [] } });
    const items = [of("av1", 2160, "AV1"), of("hevc", 2160, "HEVC"), of("avc", 1080, "H.264")];
    const src = between(plugin, "    async function findAnother(", "    // ---------------------------------------------------------------------------\n    // UI");
    const findAnother = vm.runInNewContext(`${src}\nfindAnother`, {
      core: () => ({ getState: async () => ({}) }), veraAdultTitleLookup: async () => null, veraDesiredLangs: () => ["English"], veraPick, veraStreamRules, IN_TV: true,
      settings: { quickPlayQuality: "2160", quickPlayFallback: "best" }, veraStreamMatchesVideo: () => true,
      veraStreamPicker: { warmTitleIdentityIfNeeded: async () => {}, warmFilmYearIfNeeded: async () => {}, prepareStreams: () => items },
    });
    for (const hints of [{}, { heard: "English" }]) {
      const media = { type: "series", metaId: "tt1", videoId: "tt1:1:2", hints };
      assert.equal((await findAnother([], null, { id: "tt1" }, media, true)).st.name, "hevc");
      assert.equal((await findAnother([], null, { id: "tt1" }, media)).st.name, "av1", "on the phone, as ever");
    }
    assert.equal(veraPick.casting, false);
    assert.match(plugin, /findAnother\(withHints, s, veraMeta, media, target === "Cast"\)/);
  });

  test("Cast Next fallback rejects non-castable findStream / Stremio nextLink and accepts castable fallback with veraCastAuto: true", async () => {
    const nonCastableEp2 = packStream(
      { name: "ep2-hdr", url: "https://cdn.test/ep2-hdr.mkv", behaviorHints: { proxyHeaders: { request: { Referer: "https://ref.test/" } } } },
      { videoId: "tt1:1:2" },
    );
    const findOptsSeen = [];
    const hReject = makeBridgeHarness({
      streamsByHash: {
        [hEp1]: { st: stEp1, videoId: "tt1:1:1", nextVideo: { id: "tt1:1:2", season: 1, episode: 2, deepLinks: { player: nonCastableEp2 } } },
      },
      dx: {
        findStream: async (_media, _still, opts) => {
          findOptsSeen.push(opts);
          return { link: nonCastableEp2 };
        },
      },
    });
    await hReject.launch(hEp1, { target: "Cast" });
    await hReject.closeCurrent({ ended: true, next: true, nextToken: 401, veraTarget: "Cast" });
    assert.equal(findOptsSeen[0]?.target, "Cast");
    assert.equal(hReject.played.length, 1, "non-castable findStream and Stremio fallback links must not launch to Cast");
    hReject.cleanup();

    const hAccept = makeBridgeHarness({
      streamsByHash: {
        [hEp1]: { st: stEp1, videoId: "tt1:1:1", nextVideo: { id: "tt1:1:2", season: 1, episode: 2, deepLinks: { player: hEp2 } } },
        [hEp2]: { st: stEp2, videoId: "tt1:1:2" },
      },
    });
    await hAccept.launch(hEp1, { target: "Cast" });
    await hAccept.closeCurrent({ ended: true, next: true, nextToken: 402, veraTarget: "Cast" });
    assert.equal(hAccept.played.length, 2);
    assert.equal(hAccept.played[1].hash, hEp2);
    assert.equal(hAccept.played[1].veraTarget, "Cast");
    assert.equal(hAccept.played[1].veraCastAuto, true);
    hAccept.cleanup();
  });
});

// ---------------------------------------------------------------------------
// 4. Shared pure predicate on both object shapes incl. empty headers
// ---------------------------------------------------------------------------
describe("isCastableStream / hasCustomRequestHeaders shared predicate", () => {
  test("raw stream (st) shape matches CastMediaSpec.refusalReason and payload.js headers", () => {
    const { hasCustomRequestHeaders, isCastableStream } = loadPredicate();
    assert.equal(isCastableStream({ url: "https://cdn.test/movie.mkv" }), true);
    assert.equal(isCastableStream({ url: "http://cdn.test/movie.mp4", infoHash: "abc123" }), true, "debrid URL with infoHash is castable");
    assert.equal(isCastableStream({ infoHash: "abc123" }), false, "torrent without URL");
    assert.equal(isCastableStream({ torrent: true, url: "http://127.0.0.1:11470/file.mkv" }), false, "torrent flag true");
    assert.equal(isCastableStream({ infoHash: "abc123", url: "magnet:?xt=urn:btih:abc123" }), false, "magnet URL");
    assert.equal(isCastableStream({ url: "ftp://cdn.test/movie.mkv" }), false, "a TV only opens http and https");
    assert.equal(isCastableStream({ url: "" }), false, "empty URL");
    assert.equal(isCastableStream({ url: "   " }), false, "whitespace URL");
    assert.equal(isCastableStream({ externalUrl: "https://example.test/watch" }), false, "externalUrl only");
    assert.equal(isCastableStream(null), false);
    assert.equal(isCastableStream(undefined), false);
    assert.equal(isCastableStream({}), false);

    // Custom request headers (both behaviorHints.proxyHeaders.request and payload-style headers)
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: { Referer: "https://site.test/" } } } }), false);
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", headers: { Authorization: "Bearer secret" } }), false);
    assert.equal(hasCustomRequestHeaders({ url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: { "X-Key": "1" } } } }), true);

    // Empty / blank / response-only headers remain castable
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: {} } } }), true);
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: { Referer: "", Cookie: null, Auth: undefined, "   ": "val" } } } }), true);
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", headers: {} }), true);
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", headers: { Referer: "" } }), true);
    assert.equal(isCastableStream({ url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { response: { "Content-Type": "video/mp4" } } } }), true);
  });

  test("stream-list item ({ torrent, st }) shape checks torrent on item and url/headers on item.st", () => {
    const { isCastableStream } = loadPredicate();
    const mkItem = (torrent, st) => ({ torrent, st, d: { res: 1080 } });
    assert.equal(isCastableStream(mkItem(false, { url: "https://cdn.test/a.mkv" })), true);
    assert.equal(isCastableStream(mkItem(true, { url: "http://127.0.0.1:11470/a.mkv" })), false);
    assert.equal(isCastableStream(mkItem(true, { infoHash: "abc" })), false);
    assert.equal(isCastableStream(mkItem(false, { torrent: true, url: "https://cdn.test/a.mkv" })), false);
    assert.equal(isCastableStream(mkItem(false, { url: "" })), false);
    assert.equal(isCastableStream(mkItem(false, { url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: { Referer: "https://x.test/" } } } })), false);
    assert.equal(isCastableStream(mkItem(false, { url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: {} } } })), true);
    assert.equal(isCastableStream(mkItem(false, { url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: { Referer: "" } } } })), true);
    assert.equal(isCastableStream(mkItem(false, { url: "https://cdn.test/a.mkv", headers: { Cookie: "sid=1" } })), false);
    assert.equal(isCastableStream(mkItem(false, { url: "https://cdn.test/a.mkv", headers: {} })), true);
  });
});

// ---------------------------------------------------------------------------
// 5. vera/phone/streams-bridge.js: castable flag, castPick, link check, castable-only spares, auto vs manual
// ---------------------------------------------------------------------------
describe("vera/phone/streams-bridge.js: castable flag, castPick, link check, and castable-only spares", () => {
  const META = { id: "tt1", type: "movie", name: "Arrival", releaseInfo: "2016" };

  function makeStreamItem(file, { res = 1080, torrent = false, url = `https://cdn.test/${file}`, requestHeaders = null, d = {} } = {}) {
    const st = {
      name: "Addon",
      description: file,
      ...(url !== null ? { url } : {}),
      ...(torrent ? { infoHash: "a".repeat(40) } : {}),
      behaviorHints: {
        filename: file,
        ...(requestHeaders !== null ? { proxyHeaders: { request: requestHeaders } } : {}),
      },
    };
    st.deepLinks = { player: packStream(st, { type: "movie", metaId: META.id, videoId: META.id }) };
    return {
      st,
      addon: "Addon",
      torrent,
      hint: { filename: file, ...(torrent ? { infoHash: "a".repeat(40) } : {}) },
      d: {
        res,
        instant: true,
        pending: false,
        clip: false,
        source: "WEB",
        hdr: false,
        dv: false,
        lesser: false,
        rate: 8,
        rateEst: false,
        size: 4e9,
        seeds: 50,
        langs: ["English"],
        provider: "RD",
        codec: "H.264",
        veraTraits: [],
        sound: veraSoundOf(file),
        ...d,
      },
    };
  }

  function makeStreamsBridgeHarness(items, { probeResult = (list) => list[0], settings = {} } = {}) {
    const picker = createStreamPicker({
      settings: { veraMaxRate: "0", veraHdrScreen: "auto", veraStreamHide: "", veraStreamPrefer: "" },
      win: { matchMedia: () => ({ matches: true }) },
    });
    const probedLists = [];
    const loggedPlays = [];
    const lastPlayedCalls = [];
    const origLogPlay = picker.veraPick.logPlay.bind(picker.veraPick);
    picker.veraPick.logPlay = (...args) => {
      loggedPlays.push({ where: args[0], id: args[1], how: args[2], item: args[3], casting: picker.veraPick.casting });
      return origLogPlay(...args);
    };

    const quickPlay = {
      spares: [],
      memory: () => null,
      label: (d) => `${d.res}p`,
      play() {},
    };
    const state = {
      selected: { metaPath: { type: "movie", id: META.id }, streamPath: { id: META.id } },
      metaItem: { content: { type: "Ready", content: META } },
      streams: [],
    };
    const streamsSrc = between(plugin, '/* VERA:BEGIN vera/phone/streams-bridge.js */', '/* VERA:END vera/phone/streams-bridge.js */');
    const predSrc = tryPredicateSrc();

    const ctx = {
      ...adultCtx(),
      IN_TV: false,
      settings: { quickPlay: false, quickPlayQuality: "2160", quickPlayFallback: "best", ...settings },
      window: { __dxbi: { veraViewer: () => "v1" }, __dxbiTv: { playCalledOff: () => false } },
      location: { hash: `#/detail/movie/${META.id}` },
      core: () => ({
        getState: async (field) => {
          if (field === "meta_details") return state;
          if (field === "streaming_server") return { settings: { type: "Ready" } };
          return {};
        },
      }),
      isUsableStream: picker.isUsableStream,
      veraPick: picker.veraPick,
      veraStreamRules: picker.veraStreamRules,
      veraStreamPicker: {
        captureOrigin: () => ({}),
        prepareStreams: () => items,
        selectStreams: (params) => picker.selectPlaybackStreams(params),
        probeAhead() {},
        probeFirst: async (list, opts) => {
          probedLists.push([...list]);
          const chosen = await probeResult(list, opts);
          if (opts?.bad) {
            for (const x of list) {
              if (x === chosen) break;
              opts.bad.add(x);
            }
          }
          return chosen;
        },
      },
      veraLast: {
        pending: null,
        prev: null,
        isFailedRoute: () => false,
        playing(ps, item, manual) { lastPlayedCalls.push({ item, manual }); },
      },
      quickPlay,
      log() {},
      Map, Set, Array, Object, String, Number, Promise,
    };

    const api = vm.runInNewContext(
      `${predSrc}\nlet phoneStreams = null;\nconst phone = ({ ${streamsSrc}\nlibraryStreams: async () => [] });\n({ phone, getPhoneStreams: () => phoneStreams })`,
      ctx,
    );
    return { ...api, state, quickPlay, probedLists, loggedPlays, lastPlayedCalls, picker };
  }

  test("flags castable on every StreamOption, computes castPick under veraPick.withCasting, and keeps link check + castable-only spares as automatic pick", async () => {
    const customHdr4k = makeStreamItem("Arrival.2016.2160p.WEB-DL.AAC2.0-HDRREQ.mkv", { res: 2160, requestHeaders: { Referer: "https://host.test/" } });
    const torrent4k = makeStreamItem("Arrival.2016.2160p.WEB-DL.AAC2.0-TORR.mkv", { res: 2160, torrent: true, url: null });
    const dts1080 = makeStreamItem("Arrival.2016.1080p.BluRay.DTS-HD.MA-DTS.mkv", { res: 1080 });
    const aac1080 = makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC2.0-GOOD.mkv", { res: 1080, requestHeaders: {} });
    const spare1080 = makeStreamItem("Arrival.2016.1080p.WEB-DL.DDP5.1-SPARE.mkv", { res: 1080 });
    const items = [customHdr4k, torrent4k, dts1080, aac1080, spare1080];

    const h = makeStreamsBridgeHarness(items);
    const res = await h.phone.streams("meta_details", { casting: true });

    // Every option carries accurate castable boolean
    assert.deepEqual(Array.from(res.items, (x) => x.castable), [false, false, true, true, true]);
    // castPick skips custom headers & torrent, and uses veraPick.withCasting (AAC beats DDP and DTS)
    assert.equal(res.castPick, 3, "castPick picks castable 1080p AAC stream");
    assert.equal(res.items[res.castPick].play, aac1080.st.deepLinks.player);
    assert.equal(h.getPhoneStreams().veraCastPick, aac1080);

    // Playing castPick (veraManual = false) runs link check on castPick + castable-only spares and counts as automatic
    const playedLink = await h.phone.play(res.castPick, false, { play: aac1080.st.deepLinks.player, answer: res.answer }, 0, false);
    assert.equal(playedLink, aac1080.st.deepLinks.player);
    assert.equal(h.probedLists.length, 1, "castPick runs link check");
    const { isCastableStream } = loadPredicate();
    assert.equal(h.probedLists[0][0], aac1080);
    assert.ok(h.probedLists[0].every((x) => isCastableStream(x)), "every probe candidate for castPick is castable");
    assert.ok(!h.probedLists[0].includes(customHdr4k) && !h.probedLists[0].includes(torrent4k));
    assert.ok(h.quickPlay.spares.length >= 1 && h.quickPlay.spares.every((x) => isCastableStream(x)), "spares are castable only");
    assert.equal(h.lastPlayedCalls.at(-1).manual, false, "castPick counts as automatic, not manual");
    assert.equal(h.loggedPlays.at(-1).how, "best", "problem log records castPick as automatic pick, not manual");
    assert.equal(h.picker.veraPick.casting, false, "withCasting is never left enabled");
  });

  test("the stand-in of a cast is one the TV shows, not another copy of that quality in AV1", async () => {
    const hevc = makeStreamItem("Arrival.2016.2160p.WEB-DL.HEVC.AAC.mkv", { res: 2160, d: { codec: "HEVC" } });
    const av1 = makeStreamItem("Arrival.2016.2160p.WEB-DL.AV1.AAC.mkv", { res: 2160, d: { codec: "AV1" } });
    const avc = makeStreamItem("Arrival.2016.1080p.WEB-DL.H.264.AAC.mkv", { res: 1080 });
    const hevc2 = makeStreamItem("Arrival.2016.2160p.WEBRip.HEVC.AAC-TWO.mkv", { res: 2160, d: { codec: "HEVC", webRip: true } });
    const standIn = async (items) => {
      const h = makeStreamsBridgeHarness(items);
      const res = await h.phone.streams("meta_details", { casting: true });
      assert.equal(res.items[res.castPick].play, hevc.st.deepLinks.player);
      await h.phone.play(res.castPick, false, { play: hevc.st.deepLinks.player, answer: res.answer }, 0, false, "Cast");
      return Array.from(h.quickPlay.spares);
    };
    assert.deepEqual(await standIn([av1, hevc, avc]), [avc]);
    assert.deepEqual(await standIn([av1, hevc, avc, hevc2]), [hevc2], "the same quality first, when the TV shows it");
    assert.deepEqual(await standIn([av1, hevc]), [av1], "nothing else is left");
  });

  test("a library file is cast when its link can be: that's known only once it's picked", async () => {
    const linkOf = (stream) => {
      const ctx = {
        ...adultCtx(),
        metadataSource: { addons: [{ transportUrl: "https://lib.test/manifest.json", manifest: { name: "Store" } }], url: () => "https://lib.test/stream/other/f.json" },
        fetch: async () => ({ ok: true, json: async () => ({ streams: [{ name: "file", ...stream }] }) }),
        AbortSignal, downloads: { encode: async () => "enc" }, isCastableStream: loadPredicate().isCastableStream,
      };
      const src = between(plugin, "      async libraryLink(file, state, veraTarget) {", "      // Vera: Resume after a finished episode is the next one");
      const state = { selected: { metaPath: { type: "movie", id: META.id }, streamPath: { id: META.id } }, metaItem: { content: { type: "Ready", content: META } } };
      const file = { addon: "Store", library: { type: "other", metaId: "pack1", fileId: "pack1:f" } };
      return (target) => vm.runInNewContext(`({ ${src} })`, ctx).libraryLink(file, state, target);
    };
    const plain = linkOf({ url: "https://cdn.test/arrival.mkv" });
    assert.match(await plain("Cast"), /^#\/player\/enc\//);
    for (const stream of [{ infoHash: "a".repeat(40) }, { url: "https://cdn.test/a.mkv", behaviorHints: { proxyHeaders: { request: { Referer: "https://host.test/" } } } }]) {
      const link = linkOf(stream);
      assert.match((await link("Cast")).message, /The TV can't play this file/);
      assert.match(await link("Player"), /^#\/player\/enc\//, "the phone plays it");
    }
    assert.match(between(plugin, "      async play(index, veraManual, veraWant, nextToken) {", "      // Vera: a Play called off"), /this\.libraryLink\(file, phoneStreams\.state, veraPlayTarget\)/);
  });

  test("when castPick's link probe fails, it falls back to a castable spare and still counts as automatic fallback", async () => {
    const customHdr = makeStreamItem("Arrival.2016.2160p.WEB-DL.AAC-REQ.mkv", { res: 2160, requestHeaders: { Authorization: "Bearer x" } });
    const deadCast = makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC-DEAD.mkv", { res: 1080 });
    const liveSpare = makeStreamItem("Arrival.2016.1080p.WEB-DL.DDP5.1-LIVE.mkv", { res: 1080 });
    const items = [customHdr, deadCast, liveSpare];

    const h = makeStreamsBridgeHarness(items, {
      probeResult: (list) => list.find((x) => x === liveSpare) || null,
    });
    const res = await h.phone.streams("meta_details", { casting: true });
    assert.equal(res.castPick, 1);

    const playedLink = await h.phone.play(res.castPick, false, { play: deadCast.st.deepLinks.player, answer: res.answer }, 0, false);
    assert.equal(playedLink, liveSpare.st.deepLinks.player);
    assert.equal(h.lastPlayedCalls.at(-1).manual, false);
    assert.equal(h.loggedPlays.at(-1).how, "fallback");
  });

  // castQualityPick in PickerSpec.lean
  describe("the qualities Play offers for the TV", () => {
    const uhd = () => makeStreamItem("Arrival.2016.2160p.WEB-DL.AAC2.0-UHD.mkv", { res: 2160 });
    const uhdTwo = () => makeStreamItem("Arrival.2016.2160p.WEB-DL.DDP5.1-UHD2.mkv", { res: 2160 });
    const fhd = (d) => makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC2.0-FHD.mkv", { res: 1080, d });
    const fhdTwo = () => makeStreamItem("Arrival.2016.1080p.WEB-DL.DDP5.1-FHD2.mkv", { res: 1080 });
    const hd = (d) => makeStreamItem("Arrival.2016.720p.WEB-DL.AAC2.0-HD.mkv", { res: 720, d });
    const of = (res) => Array.from(res.castQualities);
    const tap = (h, res, i) => h.phone.play(i, false, { play: res.items[i].play, answer: res.answer }, 0, false, "Cast");

    test("the best one the TV can play in each, Vera's own pick among them", async () => {
      const torrent = makeStreamItem("Arrival.2016.720p.WEB-DL.AAC2.0-TORR.mkv", { res: 720, torrent: true, url: null });
      const h = makeStreamsBridgeHarness([fhdTwo(), fhd(), uhdTwo(), uhd(), torrent]);
      const res = await h.phone.streams("meta_details", { casting: true });
      assert.equal(res.castPick, 3);
      assert.deepEqual(of(res), [3, 1], "4K, then 1080p; nothing in 720p, where there's only a torrent");
      assert.deepEqual(of(await makeStreamsBridgeHarness([uhd(), fhd()]).phone.streams("meta_details", { casting: false })), []);
      assert.deepEqual(of(await makeStreamsBridgeHarness([torrent]).phone.streams("meta_details", { casting: true })), []);
    });

    test("one that costs the language, or a wait for the service, isn't offered", async () => {
      const h = makeStreamsBridgeHarness([uhd(), fhd({ langs: ["Russian"] }), hd({ instant: false })]);
      assert.deepEqual(of(await h.phone.streams("meta_details", { casting: true })), [0]);
      const none = makeStreamsBridgeHarness([uhd(), fhd({ langs: ["English"] }), hd()]);
      assert.deepEqual(of(await none.phone.streams("meta_details", { casting: true })), [0, 1, 2]);
    });

    test("a quality over the viewer's Maximum quality can still be asked for", async () => {
      const h = makeStreamsBridgeHarness([uhd(), fhd()], { settings: { quickPlayQuality: "1080" } });
      const res = await h.phone.streams("meta_details", { casting: true });
      assert.equal(res.castPick, 1);
      assert.deepEqual(of(res), [0, 1]);
    });

    test("a tapped one is Vera's pick: its link is checked, and the stand-in is of that quality first", async () => {
      const [a, b, c, d] = [uhd(), fhd(), fhdTwo(), hd()];
      const h = makeStreamsBridgeHarness([a, b, c, d]);
      const res = await h.phone.streams("meta_details", { casting: true });
      assert.equal(await tap(h, res, 1), b.st.deepLinks.player);
      assert.deepEqual(h.probedLists[0].map((x) => x.d.res), [1080, 1080, 720], "never one above it");
      assert.deepEqual(Array.from(h.quickPlay.spares), [c]);
      assert.equal(h.lastPlayedCalls.at(-1).manual, false);
      assert.equal(h.loggedPlays.at(-1).how, "best");
      assert.deepEqual({ ...h.quickPlay.veraCastQuality }, { metaId: META.id, res: 1080 });
    });

    // castStandIns in PickerSpec.lean
    test("a stand-in is never above the quality tapped, Vera's own pick or not", async () => {
      const tried = async (items, i, settings) => {
        const h = makeStreamsBridgeHarness(items, settings);
        const res = await h.phone.streams("meta_details", { casting: true });
        await tap(h, res, i);
        return [res.castPick, ...h.probedLists[0].map((x) => items.indexOf(x))];
      };
      // (4K isn't Vera's pick: not ready, in another language, or over the limit)
      const wait = makeStreamItem("Arrival.2016.2160p.WEB-DL.AAC2.0-WAIT.mkv", { res: 2160, d: { instant: false } });
      const russian = makeStreamItem("Arrival.2016.2160p.WEB-DL.AAC2.0-RUS.mkv", { res: 2160, d: { langs: ["Russian"] } });
      assert.deepEqual(await tried([wait, fhd(), hd()], 1), [1, 1, 2]);
      assert.deepEqual(await tried([russian, fhd()], 1), [1, 1]);
      assert.deepEqual(await tried([uhd(), fhd(), hd()], 1, { settings: { quickPlayQuality: "1080" } }), [1, 1, 2]);
      // (the same quality first, a lesser copy too; not one that costs the language or a wait)
      const second = (d) => makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC2.0-SECOND.mkv", { res: 1080, d });
      assert.deepEqual(await tried([uhd(), fhd(), second({ lesser: true }), hd()], 1), [0, 1, 2, 3]);
      assert.deepEqual(await tried([uhd(), fhd(), second({ langs: ["Russian"] }), hd()], 1), [0, 1, 3, 2]);
      assert.deepEqual(await tried([uhd(), fhd(), second({ instant: false }), hd()], 1), [0, 1, 3, 2]);
    });

    test("an answer that lets Play start early doesn't say every addon answered", async () => {
      const h = makeStreamsBridgeHarness([uhd()]);
      h.state.streams.push({ content: { type: "Loading" } });
      const res = await h.phone.streams("meta_details", { casting: true });
      assert.deepEqual([res.settled, res.allIn], [true, false]);
      h.state.streams.length = 0;
      assert.equal((await h.phone.streams("meta_details", { casting: true })).allIn, true);
    });

    test("it's still Vera's pick when more streams came in since it was shown", async () => {
      const items = [uhd(), fhdTwo()];
      const h = makeStreamsBridgeHarness(items);
      const shown = await h.phone.streams("meta_details", { casting: true });
      items.push(fhd());
      assert.deepEqual(of(await h.phone.streams("meta_details", { casting: true })), [0, 2]);
      await tap(h, shown, 1);
      assert.equal(h.probedLists.length, 1);
      assert.equal(h.loggedPlays.at(-1).how, "best");
    });

    test("a stream from the list, or a Play on the phone, asks for no quality", async () => {
      const h = makeStreamsBridgeHarness([uhd(), fhd()]);
      const res = await h.phone.streams("meta_details", { casting: true });
      await tap(h, res, 0);
      assert.equal(h.quickPlay.veraCastQuality.res, 2160, "Vera's own pick was a tap on its quality too");
      await h.phone.play(1, true, { play: res.items[1].play, answer: res.answer }, 0, false, "Cast");
      assert.equal(h.quickPlay.veraCastQuality, null);
      await tap(h, res, 1);
      await h.phone.play(0, false, { play: res.items[0].play, answer: res.answer }, 0, false, "Player");
      assert.equal(h.quickPlay.veraCastQuality, null);
    });
  });

  test("castPick is -1 when not casting or when no castable stream exists, while castable flags are still set", async () => {
    const torrent = makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC-TORR.mkv", { res: 1080, torrent: true, url: null });
    const direct = makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC-DIR.mkv", { res: 1080 });

    const notCasting = makeStreamsBridgeHarness([torrent, direct]);
    const resOff = await notCasting.phone.streams("meta_details", { casting: false });
    assert.equal(resOff.castPick, -1);
    assert.deepEqual(Array.from(resOff.items, (x) => x.castable), [false, true]);

    const onlyUncastable = makeStreamsBridgeHarness([torrent]);
    const resNone = await onlyUncastable.phone.streams("meta_details", { casting: true });
    assert.equal(resNone.castPick, -1);
    assert.deepEqual(Array.from(resNone.items, (x) => x.castable), [false]);
  });

  test("Play on phone (target 'Player') while Cast is connected still keeps non-castable spares, while adult-safety still denies blocked titles", async () => {
    const direct = makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC-DIR.mkv", { res: 1080 });
    const torrentSpare = makeStreamItem("Arrival.2016.1080p.WEB-DL.AAC-TOR.mkv", { res: 1080, torrent: true, url: null });
    const h = makeStreamsBridgeHarness([direct, torrentSpare]);
    const res = await h.phone.streams("meta_details", { casting: true });
    assert.equal(res.castPick, 0);

    await h.phone.play(0, false, { play: direct.st.deepLinks.player, answer: res.answer }, 0, false, "Player");
    assert.equal(h.quickPlay.spares.length, 1, "explicit Player target allows torrent spare on phone");
    assert.equal(h.quickPlay.spares[0], torrentSpare);

    // Adult-marked castable stream is still denied when 18+ is off
    const adultStream = makeStreamItem("Arrival.2016.XXX.1080p.WEB-DL.AAC.mkv", { res: 1080 });
    const hAdult = makeStreamsBridgeHarness([adultStream]);
    const resAdult = await hAdult.phone.streams("meta_details", { casting: true });
    const denied = await hAdult.phone.play(0, false, { play: adultStream.st.deepLinks.player, answer: resAdult.answer }, 0, false, "Cast");
    assert.equal(denied?.veraDenied, "deny");
  });
});

// ---------------------------------------------------------------------------
// 6. vera/playback/up-next.js: Cast target filtering & re-checking phone-prepared next stream
// ---------------------------------------------------------------------------
describe("vera/playback/up-next.js: Cast target requires castable stream and re-checks phone-prepared pick", () => {
  const CURRENT_HASH = "#/player/cur/streams/meta/series/tt1/tt1:1:1";
  const NEXT_ID = "tt1:1:2";
  const ADDON = { transportUrl: "https://streams.test", manifest: { name: "Streams" } };

  function makeUpNextEnv(addonStreams) {
    const picker = createStreamPicker({
      settings: { veraMaxRate: "0", veraHdrScreen: "auto", veraStreamHide: "", veraStreamPrefer: "" },
      win: { matchMedia: () => ({ matches: true }) },
    });
    let fetchCount = 0;
    const player = {
      selected: {
        metaRequest: { base: "https://meta.test", path: { type: "series", id: "tt1" } },
        streamRequest: { path: { id: "tt1:1:1" } },
        stream: { name: "Current", url: "https://cdn.test/ep1.mkv", behaviorHints: { filename: "Show.S01E01.1080p.WEB.mkv" } },
      },
      nextVideo: { id: NEXT_ID, season: 1, episode: 2 },
      metaItem: { type: "Ready", content: { id: "tt1", type: "series", name: "Show", videos: [{ id: "tt1:1:1", season: 1, episode: 1 }, { id: NEXT_ID, season: 1, episode: 2 }] } },
    };
    const quickPlay = { spares: [], memory: () => null, label: (d) => `${d.res}p` };
    const tracks = [];
    const upNextSrc = between(plugin, "  const veraTvList =", '  if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop") veraNext.install();');

    const ctx = {
      ...adultCtx(),
      __VERA_TARGET__: "mobile",
      IN_TV: false,
      phoneStreams: null,
      location: { hash: CURRENT_HASH },
      settings: { quickPlay: true, upNext: "10", quickPlayQuality: "2160", quickPlayFallback: "best", skipButtons: false, preloadNext: false },
      viewers: { current: () => ({ id: "v1", veraAutoplay: "on" }) },
      quickPlay,
      log() {},
      currentRoute: () => "player",
      watchParty: { streamHints: (st) => ({ filename: st?.behaviorHints?.filename || "", infoHash: st?.infoHash || "", bingeGroup: "" }) },
      veraSameFile: () => false,
      isUsableStream: picker.isUsableStream,
      veraPick: picker.veraPick,
      veraLast: { track: (...a) => tracks.push(a), failedRouteOf: () => null, hasTransientRoute: () => false, isFailedRoute: () => false },
      veraStreamPicker: {
        prepareStreams: ({ rawEntries }) => (rawEntries || []).map(({ st, addon }) => ({
          st,
          addon: addon?.manifest?.name || "Streams",
          transportUrl: addon?.transportUrl || ADDON.transportUrl,
          torrent: !!st.infoHash && !st.url,
          hint: { filename: st.behaviorHints?.filename || "", infoHash: st.infoHash || "" },
          d: {
            res: /2160p/.test(st.name || "") ? 2160 : 1080,
            instant: true,
            pending: false,
            clip: false,
            source: "WEB",
            hdr: false,
            dv: false,
            lesser: false,
            rate: 8,
            rateEst: false,
            size: 3e9,
            seeds: 40,
            langs: ["English"],
            provider: "RD",
            codec: "H.264",
            veraTraits: [],
            sound: veraSoundOf(`${st.name || ""} ${st.behaviorHints?.filename || ""}`),
          },
        })),
        buildProbeCandidates: (eligible, pickedItem, opts) => [pickedItem, ...picker.veraPick.spares(eligible, pickedItem, opts)],
        probeFirst: async (list) => list[0] || null,
      },
      describeStream: (name) => ({ res: /2160p/.test(name) ? 2160 : 1080, langs: ["English"], provider: "RD" }),
      core: () => ({
        getState: async (key) => {
          if (key === "player") return player;
          if (key === "ctx") return { profile: { addons: [ADDON] } };
          if (key === "streaming_server") return { settings: { type: "Ready" } };
          return null;
        },
      }),
      addonServes: () => true,
      AbortSignal,
      fetch: async () => {
        fetchCount++;
        return { ok: true, json: async () => ({ streams: addonStreams }) };
      },
      window: { core: { encodeStream: async (st) => encodeURIComponent(st.name) } },
      Date, Math, Number, String, Array, Object, Set, Map, Promise, setTimeout, clearTimeout,
    };

    const api = vm.runInNewContext(`${upNextSrc}\n({ veraNextApp, veraNext, isCastableStream: typeof isCastableStream === "function" ? isCastableStream : null })`, ctx);
    return { ...api, ctx, quickPlay, getFetchCount: () => fetchCount };
  }

  test("with target 'Cast', prepares only a castable next stream under casting rules and castable-only spares", async () => {
    const streams = [
      { name: "2160p-torrent", infoHash: "b".repeat(40), behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv" } },
      { name: "2160p-headers", url: "https://cdn.test/2160.mkv", behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv", proxyHeaders: { request: { Referer: "https://ref.test/" } } } },
      { name: "1080p-dts", url: "https://cdn.test/1080-dts.mkv", behaviorHints: { filename: "Show.S01E02.1080p.BluRay.DTS.mkv" } },
      { name: "1080p-aac", url: "https://cdn.test/1080-aac.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.AAC.mkv" } },
      { name: "1080p-ddp", url: "https://cdn.test/1080-ddp.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.DDP5.1.mkv" } },
    ];
    const env = makeUpNextEnv(streams);
    const candidate = await env.veraNextApp.peekAsync(4000, { playbackId: "pb1", force: true, target: "Cast" });
    assert.ok(candidate, "found castable next episode");
    assert.equal(candidate.item.st.name, "1080p-aac", "skips torrent/headers and prefers AAC over DTS/DDP");
    assert.equal(env.isCastableStream(candidate.item), true);
    assert.ok(candidate.spares.every((s) => env.isCastableStream(s)), "next episode spares are castable only");
  });

  test("a non-castable next stream prepared earlier on the phone is rejected on peek and re-searched for Cast", async () => {
    const streams = [
      { name: "2160p-headers", url: "https://cdn.test/2160.mkv", behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv", proxyHeaders: { request: { Authorization: "Bearer secret" } } } },
      { name: "1080p-castable", url: "https://cdn.test/1080.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.AAC.mkv" } },
    ];
    const env = makeUpNextEnv(streams);

    // Step 1: Prepare on phone (no Cast target) -> picks the higher-resolution custom-header 2160p stream
    const phoneReady = await env.veraNextApp.peekAsync(4000, { playbackId: "pb-handoff", force: true });
    assert.ok(phoneReady);
    assert.equal(phoneReady.item.st.name, "2160p-headers");
    assert.equal(env.getFetchCount(), 1);

    // Step 2: Phone -> Cast handoff happened; Cast closes with Next -> peek with target: "Cast" rejects the prepared pick
    const rechecked = env.veraNextApp.peek("pb-handoff", { force: true, target: "Cast" });
    assert.equal(rechecked, null, "non-castable phone-prepared pick must be rejected for Cast");

    // Step 3: peekAsync with target: "Cast" searches addons again and picks the castable 1080p stream
    const castReady = await env.veraNextApp.peekAsync(4000, { playbackId: "pb-handoff", force: true, target: "Cast" });
    assert.ok(castReady);
    assert.equal(env.getFetchCount(), 2, "must re-search addons when phone-prepared pick is not castable");
    assert.equal(castReady.item.st.name, "1080p-castable");
    assert.equal(env.isCastableStream(castReady.item), true);
  });

  test("a castable next stream prepared earlier on the phone is kept for Cast, while non-castable spares are stripped", async () => {
    const streams = [
      { name: "2160p-castable", url: "https://cdn.test/2160.mkv", behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv" } },
      { name: "1080p-headers-spare", url: "https://cdn.test/1080-hdr.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.AAC.mkv", proxyHeaders: { request: { Referer: "https://x.test/" } } } },
      { name: "1080p-castable-spare", url: "https://cdn.test/1080-ok.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.DDP5.1.mkv" } },
    ];
    const env = makeUpNextEnv(streams);
    const phoneReady = await env.veraNextApp.peekAsync(4000, { playbackId: "pb-ok", force: true });
    assert.equal(phoneReady.item.st.name, "2160p-castable");
    assert.equal(env.getFetchCount(), 1);

    const castPeek = env.veraNextApp.peek("pb-ok", { force: true, target: "Cast" });
    assert.ok(castPeek, "castable phone-prepared pick is reused without re-searching");
    assert.equal(castPeek.item.st.name, "2160p-castable");
    assert.ok(castPeek.spares.every((s) => env.isCastableStream(s)), "non-castable spares stripped on Cast peek");
    assert.equal(env.getFetchCount(), 1);
  });

  test("a next stream picked for a TV isn't the phone's once the video is back there", async () => {
    const env = makeUpNextEnv([
      { name: "2160p-headers", url: "https://cdn.test/2160.mkv", behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv", proxyHeaders: { request: { Referer: "https://x.test/" } } } },
      { name: "1080p-castable", url: "https://cdn.test/1080.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.AAC.mkv" } },
    ]);
    const forTv = await env.veraNextApp.peekAsync(4000, { playbackId: "pb-back", force: true, target: "Cast" });
    assert.equal(forTv.item.st.name, "1080p-castable");
    assert.equal(env.veraNextApp.peek("pb-back", { force: true }), null);
    const forPhone = await env.veraNextApp.peekAsync(4000, { playbackId: "pb-back", force: true });
    assert.equal(forPhone.item.st.name, "2160p-headers");
  });

  // castNextQuality in PickerSpec.lean
  test("the next episode on the TV keeps the quality tapped for this one, while that's what plays", async () => {
    const streams = [
      { name: "2160p-aac", url: "https://cdn.test/2160.mkv", behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv" } },
      { name: "1080p-aac", url: "https://cdn.test/1080.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.AAC.mkv" } },
    ];
    let left = null;
    const next = async (veraCastQuality, target = "Cast", list = streams) => {
      const env = makeUpNextEnv(list);
      env.quickPlay.veraCastQuality = veraCastQuality;
      const found = (await env.veraNextApp.peekAsync(4000, { playbackId: "pb-q", force: true, ...(target ? { target } : {}) })).item.st.name;
      left = env.quickPlay.veraCastQuality;
      return found;
    };
    assert.equal(await next(null), "2160p-aac");
    // (what plays now is 1080p)
    assert.equal(await next({ metaId: "tt1", res: 1080 }), "1080p-aac");
    assert.equal(left.res, 1080, "and the one after it");
    assert.equal(await next({ metaId: "tt1", res: 2160 }), "2160p-aac", "switched since: Vera's own pick");
    assert.equal(left, null, "for good");
    assert.equal(await next({ metaId: "tt2", res: 1080 }), "2160p-aac", "another title's");
    assert.equal(await next({ metaId: "tt1", res: 1080 }, null), "2160p-aac", "the phone's own");
    assert.equal(await next({ metaId: "tt1", res: 1080 }, "Cast", streams.slice(0, 1)), "2160p-aac", "only 4K there: it plays on");
  });

  test("veraNextApp.tick honors active Cast target via window.__dxbiTv.activeTarget() without extra args", async () => {
    const streams = [
      { name: "2160p-headers", url: "https://cdn.test/2160.mkv", behaviorHints: { filename: "Show.S01E02.2160p.WEB.AAC.mkv", proxyHeaders: { request: { Referer: "https://x.test/" } } } },
      { name: "1080p-castable", url: "https://cdn.test/1080.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB.AAC.mkv" } },
    ];
    const env = makeUpNextEnv(streams);
    env.ctx.window.__dxbiTv = { activeTarget: () => "Cast" };
    env.veraNextApp.tick(2_100_000, 2_400_000, "pb-tick", 0, 50);
    await env.veraNext.inflight?.promise;
    const ready = env.veraNextApp.peek("pb-tick", { force: true, target: "Cast" });
    assert.ok(ready);
    assert.equal(ready.item.st.name, "1080p-castable");
    assert.equal(ready.castOnly, true);
  });
});

// ---------------------------------------------------------------------------
// 7. vera/bridge/plugin-api.js: Quality rows flagged (all present), Cast stand-ins & spares castable-only
// ---------------------------------------------------------------------------
describe("vera/bridge/plugin-api.js: Quality rows flagged and Cast stand-ins/retries/spares castable-only", () => {
  const META = { id: "tt2543164", type: "movie", name: "Arrival", releaseInfo: "2016" };

  function mkQualityItem(file, res, { torrent = false, url = `https://cdn.test/${file}`, requestHeaders = null } = {}) {
    const st = {
      name: `Addon ${res}p`,
      description: file,
      ...(url !== null ? { url } : {}),
      ...(torrent ? { infoHash: "c".repeat(40) } : {}),
      behaviorHints: {
        filename: file,
        ...(requestHeaders !== null ? { proxyHeaders: { request: requestHeaders } } : {}),
      },
    };
    st.deepLinks = { player: packStream(st, { type: "movie", metaId: META.id, videoId: META.id }) };
    return {
      st,
      addon: "Addon",
      torrent,
      hint: { filename: file },
      d: { res, instant: true, source: "WEB", rate: 10, size: 4e9, sound: veraSoundOf(file) },
    };
  }

  function loadPluginApi(items, { probeResult = (list) => list[0], spares = [], decoders = null } = {}) {
    const picker = createStreamPicker({
      settings: { veraMaxRate: "0", veraHdrScreen: "auto", veraStreamHide: "", veraStreamPrefer: "" },
      win: { matchMedia: () => ({ matches: true }), ...(decoders ? { __dxbiTv: { deviceInfo: () => ({ phone: true, veraDecoders: decoders }) } } : {}) },
    });
    const probed = [];
    const switched = [];
    const playedSpare = [];
    const predSrc = tryPredicateSrc();
    const tvSrc = between(plugin, "    veraTvStreamChoices: (videoId, playing) =>", "    veraQuickPlayNext: async (videoId, expectedHash");
    const qpSrc = between(plugin, "    veraQuickPlayNext: async (videoId, expectedHash", "    veraStreamChoices: (videoId, playing) => {");
    const choicesSrc = between(plugin, "    veraStreamChoices: (videoId, playing) => {", "    // Vera: the episode's streams in Best match's order");
    const qualityStart = plugin.includes("    veraIsCastableStream:") ? "    veraIsCastableStream:" : "    veraQualityLink:";
    const castQualitySrc = between(plugin, qualityStart, "    } : {}),\n    saveYear");

    const qp = {
      veraSparesVideoId: META.id,
      spares: spares.slice(),
      label: (d) => `${d.res}p`,
      next(replaceWith) {
        const x = this.spares.shift();
        if (!x) return "";
        if (replaceWith && !replaceWith(x.st.deepLinks.player)) return "";
        playedSpare.push(x);
        return `${x.d.res}p`;
      },
    };
    const ctx = {
      ...adultCtx(),
      IN_TV: false,
      window: {},
      location: { hash: "#/player/x" },
      phoneStreams: {
        items,
        options: { torrents: true, limit: 2160, desiredLangs: ["English"] },
        state: { selected: { metaPath: { type: "movie", id: META.id }, streamPath: { id: META.id } }, metaItem: readyMeta(META) },
      },
      veraLink: { first: async (list) => list[0] || null },
      veraLast: { switched: (x) => switched.push(x), again() {} },
      veraPick: picker.veraPick,
      veraStreamPicker: {
        probeFirst: async (list) => {
          probed.push([...list]);
          return probeResult(list);
        },
      },
      isUsableStream: picker.isUsableStream,
      quickPlay: qp,
      String, Array, Object, Set, Map, Promise,
    };

    const api = vm.runInNewContext(`${predSrc}\n({ ${tvSrc}\n${qpSrc}\n${choicesSrc}\n${castQualitySrc} })`, ctx);
    ctx.window.__dxbi = api;
    return { api, probed, switched, qp, playedSpare };
  }

  test("veraStreamChoices flags every Quality row with castable without filtering non-castable tiers", () => {
    const tor2160 = mkQualityItem("Arrival.2016.2160p.WEB-DL.mkv", 2160, { torrent: true, url: null });
    const hdr1440 = mkQualityItem("Arrival.2016.1440p.WEB-DL.mkv", 1440, { requestHeaders: { Referer: "https://site.test/" } });
    const ok1080 = mkQualityItem("Arrival.2016.1080p.WEB-DL.mkv", 1080);
    const emptyHdr720 = mkQualityItem("Arrival.2016.720p.WEB-DL.mkv", 720, { requestHeaders: {} });

    const { api } = loadPluginApi([tor2160, hdr1440, ok1080, emptyHdr720]);
    const rows = api.veraStreamChoices(META.id, ok1080.st.deepLinks.player);
    assert.deepEqual(Array.from(rows, (r) => ({ res: r.res, castable: r.castable, current: r.current })), [
      { res: 2160, castable: false, current: false },
      { res: 1440, castable: false, current: false },
      { res: 1080, castable: true, current: true },
      { res: 720, castable: true, current: false },
    ]);
  });

  test("the cast screen's Quality rows go by the TV, the player's by this phone", () => {
    const of = (file, res, codec, more) => { const x = mkQualityItem(file, res, more); x.d.codec = codec; return x; };
    const hevc = of("Arrival.2016.2160p.WEB-DL.HEVC.AAC.mkv", 2160, "HEVC");
    const av1 = of("Arrival.2016.2160p.WEB-DL.AV1.AAC.mkv", 2160, "AV1");
    av1.d.rate = 14;
    const avc = of("Arrival.2016.1080p.WEB-DL.H.264.AAC.mkv", 1080, "H.264");
    const own = of("Arrival.2016.720p.WEB-DL.H.264.AAC.mkv", 720, "H.264", { requestHeaders: { Referer: "https://site.test/" } });
    const NEW = { dv: true, hevc4k10: true, av1: true, vc1: true, mpeg2: true }, OLD = { dv: false, hevc4k10: false, av1: false, vc1: false, mpeg2: false };
    const links = (rows) => Array.from(rows, (r) => r.link);
    for (const decoders of [NEW, OLD]) {
      const { api } = loadPluginApi([av1, hevc, avc, own], { decoders });
      assert.deepEqual(links(api.veraTvStreamChoices(META.id, avc.st.deepLinks.player)), [hevc, avc].map((x) => x.st.deepLinks.player));
      assert.equal(links(api.veraStreamChoices(META.id, avc.st.deepLinks.player)).includes(hevc.st.deepLinks.player), false, "the phone's own list is as it was");
      assert.equal(links(api.veraStreamChoices(META.id, avc.st.deepLinks.player)).includes(own.st.deepLinks.player), true);
    }
    const { api } = loadPluginApi([av1, avc], { decoders: OLD });
    assert.deepEqual(Array.from(api.veraTvStreamChoices(META.id, av1.st.deepLinks.player), (r) => [r.res, r.current]), [[2160, true], [1080, false]], "what plays keeps its row");
    const only = (codec, more = {}, file = "Arrival.2016.2160p.WEB-DL.AAC.mkv") => { const x = of(file, 2160, codec); Object.assign(x.d, more); return x; };
    for (const best of [only("AV1"), only("HEVC", { dv: true }), only("HEVC", { sound: "dts" }, "Arrival.2016.2160p.WEB-DL.HEVC.DTS.mkv")]) {
      const rows = loadPluginApi([best, avc], { decoders: OLD }).api.veraTvStreamChoices(META.id, avc.st.deepLinks.player);
      assert.deepEqual(links(rows), [best, avc].map((x) => x.st.deepLinks.player), "the only 4K there is can still be asked for");
    }
  });

  test("a Quality row is castable when any stream of that quality is, and asking for it on the TV finds that one", async () => {
    const hdr = mkQualityItem("Arrival.2016.1080p.WEB-DL.A.mkv", 1080, { requestHeaders: { Referer: "https://site.test/" } });
    const plain = mkQualityItem("Arrival.2016.1080p.WEB-DL.B.mkv", 1080);
    const { api } = loadPluginApi([hdr, plain]);
    const [row] = api.veraStreamChoices(META.id, hdr.st.deepLinks.player);
    assert.equal(row.link, hdr.st.deepLinks.player);
    assert.equal(row.castable, true);
    assert.equal(await api.veraQualityLink(row.link, { target: "Cast" }), plain.st.deepLinks.player);
  });

  test("on the TV too, another title's file is never an automatic retry while the right one exists as a torrent", async () => {
    const right = mkQualityItem("Arrival.2016.1080p.WEB-DL.mkv", 1080, { torrent: true, url: null });
    const wrong = mkQualityItem("The.Arrival.1996.1080p.WEB-DL.mkv", 1080);
    wrong.d.offTitle = true;
    const { api } = loadPluginApi([right, wrong]);
    assert.equal(await api.veraQualityLink(wrong.st.deepLinks.player, { exact: true }), null);
    assert.equal(await api.veraQualityLink(wrong.st.deepLinks.player, { exact: true, target: "Cast" }), null);
  });

  test("veraQualityLink restricts automatic stand-ins and exact retries to castable streams when target is 'Cast'", async () => {
    const dead1080 = mkQualityItem("Arrival.2016.1080p.WEB-DL.AAC-DEAD.mkv", 1080);
    const hdrStandIn = mkQualityItem("Arrival.2016.1080p.WEB-DL.AAC-HDR.mkv", 1080, { requestHeaders: { Cookie: "a=1" } });
    const torStandIn = mkQualityItem("Arrival.2016.1080p.WEB-DL.AAC-TOR.mkv", 1080, { torrent: true, url: null });
    const castStandIn = mkQualityItem("Arrival.2016.1080p.WEB-DL.AAC-OK.mkv", 1080);

    // Cast target: dead1080 fails probe -> stand-ins exclude hdrStandIn and torStandIn, picking castStandIn
    const forCast = loadPluginApi([dead1080, hdrStandIn, torStandIn, castStandIn], {
      probeResult: (list) => list.find((x) => x !== dead1080) || null,
    });
    const { isCastableStream } = loadPredicate();
    const castLink = await forCast.api.veraQualityLink(dead1080.st.deepLinks.player, { target: "Cast" });
    assert.equal(castLink, castStandIn.st.deepLinks.player);
    assert.ok(forCast.probed[0].every((x) => isCastableStream(x)), "Cast stand-in probe list contains only castable streams");
    assert.ok(!forCast.probed[0].includes(hdrStandIn) && !forCast.probed[0].includes(torStandIn));

    // Exact retry on Cast rejects non-castable items
    assert.equal(await forCast.api.veraQualityLink(hdrStandIn.st.deepLinks.player, { exact: true, target: "Cast" }), null);
    assert.equal(await forCast.api.veraQualityLink(torStandIn.st.deepLinks.player, { exact: true, target: "Cast" }), null);
    assert.equal(await forCast.api.veraQualityLink(castStandIn.st.deepLinks.player, { exact: true, target: "Cast" }), castStandIn.st.deepLinks.player);

    // Phone target (no target option): non-castable stand-ins remain available on the phone
    const forPhone = loadPluginApi([dead1080, hdrStandIn, castStandIn], {
      probeResult: (list) => list.find((x) => x !== dead1080) || null,
    });
    const phoneLink = await forPhone.api.veraQualityLink(dead1080.st.deepLinks.player);
    assert.ok(forPhone.probed[0].includes(hdrStandIn), "phone stand-ins still allow custom-header stream");
    assert.equal(phoneLink, hdrStandIn.st.deepLinks.player);

    // Unlisted link decoded directly: rejected for Cast if non-castable, allowed if castable
    const unlistedHdr = packStream({ name: "unlisted", url: "https://cdn.test/u.mkv", behaviorHints: { filename: "Arrival.2016.1080p.mkv", proxyHeaders: { request: { Referer: "https://x.test/" } } } }, { type: "movie", metaId: META.id, videoId: META.id });
    const unlistedOk = packStream({ name: "unlisted-ok", url: "https://cdn.test/ok.mkv", behaviorHints: { filename: "Arrival.2016.1080p.mkv" } }, { type: "movie", metaId: META.id, videoId: META.id });
    assert.equal(await forCast.api.veraQualityLink(unlistedHdr, { target: "Cast" }), null);
    assert.equal(await forCast.api.veraQualityLink(unlistedOk, { target: "Cast" }), unlistedOk);
  });

  test("veraQuickPlayNext filters spares to castable-only when target is 'Cast'", async () => {
    const hdrSpare = mkQualityItem("Arrival.2016.1080p.WEB-DL-HDR.mkv", 1080, { requestHeaders: { Referer: "https://x.test/" } });
    const castSpare = mkQualityItem("Arrival.2016.720p.WEB-DL-OK.mkv", 720);
    const { api, playedSpare } = loadPluginApi([], { spares: [hdrSpare, castSpare] });

    const replacedLinks = [];
    const label = await api.veraQuickPlayNext(META.id, "#/player/cur", {
      target: "Cast",
      replaceWith: (l) => { replacedLinks.push(l); return true; },
    });
    assert.equal(label, "720p");
    assert.deepEqual(replacedLinks, [castSpare.st.deepLinks.player]);
    assert.deepEqual(playedSpare, [castSpare]);
  });

  test("a video that began on the phone gets another stand-in on the TV when the phone's own is one a TV can't show", async () => {
    const of = (file, res, codec, more) => { const x = mkQualityItem(file, res, more); x.d.codec = codec; return x; };
    const one = of("Arrival.2016.2160p.WEB-DL.AV1.AAC-ONE.mkv", 2160, "AV1"), two = of("Arrival.2016.2160p.WEBRip.AV1.AAC-TWO.mkv", 2160, "AV1");
    const hevc = of("Arrival.2016.2160p.WEB-DL.HEVC.AAC.mkv", 2160, "HEVC"), avc = of("Arrival.2016.1080p.WEB-DL.H.264.AAC.mkv", 1080, "H.264");
    const own = of("Arrival.2016.2160p.WEB-DL.HEVC.AAC-OWN.mkv", 2160, "HEVC", { requestHeaders: { Referer: "https://x.test/" } });
    const decoders = { dv: true, hevc4k10: true, av1: true, vc1: true, mpeg2: true };
    const next = async (items, { playing = one, spares = [two], target = "Cast", videoId = META.id } = {}) => {
      const { api, playedSpare, qp } = loadPluginApi(items, { spares, decoders });
      qp.veraSparesVideoId = videoId;
      await api.veraQuickPlayNext(videoId, playing.st.deepLinks.player, { ...(target ? { target } : {}), replaceWith: () => true });
      return playedSpare.map((x) => x.hint.filename);
    };
    const file = (x) => [x.hint.filename];
    assert.deepEqual(await next([one, two, own, avc, hevc]), file(hevc));
    assert.deepEqual(await next([one, two, own, avc]), file(avc));
    assert.deepEqual(await next([one, two, own]), file(two), "nothing a TV shows: the one kept");
    assert.deepEqual(await next([one, two, hevc], { spares: [own] }), file(hevc), "the one kept can't be cast at all");
    assert.deepEqual(await next([one, two, hevc, avc], { spares: [avc] }), file(avc), "one a TV shows stays");
    assert.deepEqual(await next([one, two, hevc], { spares: [] }), [], "none was left: it isn't started again");
    assert.deepEqual(await next([one, two, hevc], { target: "" }), file(two), "on the phone, as ever");
    assert.deepEqual(await next([one, two, hevc], { videoId: "tt9" }), file(two), "the list is another video's");
    const low = of("Arrival.2016.1080p.WEB-DL.AV1.AAC-LOW.mkv", 1080, "AV1");
    assert.deepEqual(await next([low, two, hevc, avc], { playing: low }), file(avc), "never above what played");
    const unnamed = of("Arrival.2016.WEB-DL.AAC.mkv", 0, "");
    assert.deepEqual(await next([unnamed, two, avc], { playing: unnamed }), file(avc), "its own quality not known");
  });
});
