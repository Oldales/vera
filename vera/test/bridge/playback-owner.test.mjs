// A playback belongs to who started it: its place and "watched" never go to the next profile, and a hand-over the app
// turns down leaves the page with what still plays (PlaybackProgressSpec.lean, vera/bridge/playback.js, retry-close.js).
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { spareStart } from "../../bridge/playback-session.js";
import { createTvShell } from "../../bridge/tv-shell.js";
import { endPlaybacks, pagePlayback, wait } from "../page-playback.mjs";

const HOUR = 3600000;

afterEach(endPlaybacks);

describe("the place and \"watched\" stay with the viewer who was watching", () => {
  test("Stremio on the next profile before Vera is: the place isn't written there", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a");
    h.tv.onProgress(600000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p1"), [600000]);
    h.switchCore("p2");
    h.tv.onProgress(660000, HOUR, false, a.playbackId);
    await h.settle();
    h.tv.onProgress(720000, HOUR, true, a.playbackId, 0, true);
    assert.deepEqual(h.core.writes.filter((w) => w.profile === "p2"), []);
    // (the switch didn't go through: Stremio is back on their profile, and so is their place)
    h.switchCore("p1");
    h.tv.onProgress(780000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p1"), [600000, 780000]);
  });

  test("closed at that moment, at the end or by hand: nothing is written or marked on the next profile", async () => {
    for (const fields of [{ timeMs: HOUR, ended: true }, { timeMs: 3500000 }, { timeMs: 900000 }, { timeMs: 0, veraAtZero: true }]) {
      const h = pagePlayback();
      const a = await h.play("#/player/a");
      h.switchCore("p2");
      await h.close(a, fields);
      assert.deepEqual(h.core.writes.filter((w) => w.profile === "p2"), [], JSON.stringify(fields));
      assert.equal(h.session.getActive(), null);
      assert.equal(h.location.hash, "#/dxbi", "the page left the player");
    }
  });

  test("switched while the close waits for Stremio's details: not marked watched on the next profile", async () => {
    for (const type of ["movie", "series"]) {
      const h = pagePlayback({ type });
      const a = await h.play("#/player/a");
      h.tv.onProgress(600000, HOUR, false, a.playbackId);
      let release;
      const held = new Promise((r) => { release = r; });
      h.core.hold = (model) => (model === "player" ? held : null);
      const closed = h.close(a, { timeMs: HOUR, ended: true });
      await wait(10);
      h.switchCore("p2");
      release();
      await closed;
      assert.deepEqual(h.core.writes.filter((w) => w.profile === "p2"), [], type);
      assert.ok(!h.names("p1").includes("MarkVideoAsWatched") && !h.names("p1").includes("LibraryItemMarkAsWatched"));
      assert.equal(h.session.getActive(), null, "the closed playback is let go of");
      assert.equal(h.location.hash, "#/dxbi");
    }
  });

  test("a late answer about the profile before the switch doesn't bring it back", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a");
    const late = [];
    // (each read of the core's profiles answers with what was selected as it was asked)
    const real = h.win.core.getState;
    h.win.core.getState = async (model) => {
      const answer = await real(model);
      if (model === "ctx") await new Promise((r) => late.push(r));
      return answer;
    };
    h.tell({ name: "NewState", args: ["ctx"] });
    await wait(5);
    h.switchCore("p2");
    await wait(5);
    for (const go of late.reverse()) go();
    await wait(5);
    h.tv.onProgress(660000, HOUR, false, a.playbackId);
    assert.deepEqual(h.core.writes.filter((w) => w.profile === "p2"), []);
  });

  test("a context notification holds progress until the selected profile is read", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a");
    h.switchCore("p2", { say: false });
    h.tell({ name: "NewState", args: ["ctx"] });
    h.tv.onProgress(123000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p2"), []);
  });

  test("an unanswered context read holds a close briefly and still saves the last known viewer's place", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a");
    h.core.hold = (model) => model === "ctx" ? new Promise(() => {}) : null;
    h.tell({ name: "NewState", args: ["ctx"] });
    await h.close(a, { timeMs: 550000 });
    assert.deepEqual(h.times("p1"), []);
    await h.settle(800);
    assert.deepEqual(h.times("p1"), [550000]);
    assert.equal(h.location.hash, "#/dxbi");
  });

  test("a stale snapshot cannot replace a switch event, even when confirmation never arrives", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a");
    const read = h.win.core.getState;
    const stale = await read("ctx");
    h.win.core.getState = (model) => model === "ctx" ? stale : read(model);
    h.switchCore("p2");
    await h.settle();
    h.tv.onProgress(234000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p2"), []);
    h.page.viewer = "v2";
    const b = await h.play("#/player/b");
    h.tv.onProgress(345000, HOUR, false, b.playbackId);
    assert.deepEqual(h.times("p2"), [345000]);
  });

  test("the same viewer all along: written and marked as before", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a");
    h.tv.onProgress(600000, HOUR, false, a.playbackId);
    await h.close(a, { timeMs: HOUR, ended: true });
    assert.ok(h.times("p1").includes(HOUR));
    assert.ok(h.names("p1").includes("Ended") && h.names("p1").includes("LibraryItemMarkAsWatched"));
  });

  test("no Stremio profiles, or a page that isn't told of them: as before", async () => {
    for (const options of [{ profiles: {} }, { events: false }, { dx: { veraViewerProfile: undefined } }]) {
      const h = pagePlayback(options);
      const a = await h.play("#/player/a");
      h.tv.onProgress(600000, HOUR, false, a.playbackId);
      assert.equal(h.core.writes.filter((w) => w.action.args?.args?.time === 600000).length, 1, JSON.stringify(options));
    }
  });
});

describe("a hand-over that's turned down leaves the page with what still plays", () => {
  // What the iPhone app runs on the page when it turns [playback] down (WatchProgress.swift, jsRejectHandoff)
  const turnDown = (h, playback) => {
    h.tv.playbackMoved(playback.playbackId, "__veraReject");
    assert.equal(h.tv.activeTarget(), "__veraReject", "the page still has it");
    h.tv.playbackMoved(playback.playbackId, "");
    if (h.location.hash === playback.hash) h.location.replace("#/dxbi");
    h.native.pendingClose = JSON.stringify({ timeMs: 0, durationMs: 0, ended: false, next: false, error: null, hash: playback.hash, playbackId: playback.playbackId, viewer: "v1" });
    h.tv.playerClosed();
  };

  test("the video that plays on keeps its place and how it ends", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a", 1);
    h.tv.onProgress(600000, HOUR, false, a.playbackId);
    h.native.accept = false;
    const b = await h.play("#/player/b", 2);
    assert.equal(h.location.hash, "#/player/b");
    turnDown(h, b);
    await h.settle(400);
    assert.equal(h.location.hash, "#/player/a", "the page is back at the video that plays");
    assert.equal(h.native.played.length, 2, "and doesn't start it again");
    assert.deepEqual(h.native.controls, [], "nor close it");
    h.tv.onProgress(660000, HOUR, false, a.playbackId);
    assert.ok(h.times("p1").includes(660000));
    await h.close(a, { timeMs: 700000 });
    await h.settle(100);
    assert.ok(h.times("p1").includes(700000));
    assert.equal(h.location.hash, "#/dxbi");
    assert.equal(h.native.played.length, 2, "closing it doesn't start it again either");
  });

  test("two refused handoffs keep the earlier video that still plays natively", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a", 1);
    h.native.accept = false;
    await h.play("#/player/b", 2);
    const c = await h.play("#/player/c", 3);
    // Swift's rejection of B sees C owns the page. Only C's cleanup reaches playerClosed.
    turnDown(h, c);
    await h.settle(400);
    assert.equal(h.location.hash, a.hash);
    assert.equal(h.native.played.length, 3);
    h.tv.onProgress(400000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p1"), [400000]);
  });

  test("turned down because someone else is watching now: the page stays off the player", async () => {
    const h = pagePlayback();
    await h.play("#/player/a", 1);
    h.native.accept = false;
    const b = await h.play("#/player/b", 2);
    h.switchCore("p2", { vera: "v2" });
    turnDown(h, b);
    await h.settle(100);
    assert.equal(h.location.hash, "#/dxbi");
    assert.equal(h.native.played.length, 2);
    assert.deepEqual(h.core.writes.filter((w) => w.profile === "p2"), []);
  });

  test("called off while the first one plays: it plays on, and its close leaves the player", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a", 1);
    h.native.accept = false;
    const b = await h.play("#/player/b", 2);
    h.tv.cancelNext(2);
    await h.settle(400);
    assert.equal(h.location.hash, "#/player/a");
    assert.deepEqual(h.native.controls.filter((c) => c.cmd === "close").map((c) => c.playbackId), [b.playbackId], "only the one called off is closed");
    h.tv.onProgress(660000, HOUR, false, a.playbackId);
    assert.ok(h.times("p1").includes(660000));
    await h.close(a, { timeMs: 700000 });
    assert.equal(h.location.hash, "#/dxbi");
    assert.equal(h.native.played.length, 2);
  });

  test("a stream that can't be played over one that plays: the first one plays on", async () => {
    for (const stream of [{ url: "magnet:?xt=1" }, { infoHash: "0".repeat(40) }]) {
      const h = pagePlayback();
      const a = await h.play("#/player/a", 1);
      const real = h.win.core.getState;
      h.win.core.getState = async (model) => {
        const state = await real(model);
        if (model === "player" && h.location.hash === "#/player/b") {
          state.selected.stream = stream;
          state.stream = { type: "Err" };
        }
        return state;
      };
      h.tv.playRoute("#/player/b", 2);
      await h.settle(600);
      assert.ok(h.toasts.some((t) => /streaming server/.test(t)));
      assert.equal(h.location.hash, "#/player/a");
      assert.equal(h.native.played.length, 1);
      assert.deepEqual(h.native.controls.filter((c) => c.cmd === "close"), []);
      h.tv.onProgress(660000, HOUR, false, a.playbackId);
      assert.ok(h.times("p1").includes(660000));
    }
  });

  test("no place is written until Stremio has the first video again", async () => {
    const h = pagePlayback();
    const a = await h.play("#/player/a", 1);
    h.native.accept = false;
    const b = await h.play("#/player/b", 2);
    const real = h.win.core.getState;
    let still = true;
    h.win.core.getState = async (model) => {
      const state = await real(model);
      if (model === "player" && still && state.selected) state.selected.streamRequest.path.id = "tt99999902";
      return state;
    };
    turnDown(h, b);
    await h.settle(300);
    h.tv.onProgress(660000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p1"), [], "Stremio still has the other title");
    still = false;
    await h.settle(400);
    h.tv.onProgress(670000, HOUR, false, a.playbackId);
    assert.deepEqual(h.times("p1"), [670000]);
  });

  test("a video that took another's place closes to the page before both", async () => {
    const h = pagePlayback();
    await h.play("#/player/a", 1);
    const b = await h.play("#/player/b", 2);
    h.tv.playerShown(b.playbackId);
    await h.close(b, { timeMs: 700000 });
    assert.equal(h.location.hash, "#/dxbi");
    assert.equal(h.native.played.length, 2, "the first one isn't started again");
  });

  test("the web TV remote skips an old player entry after a party look-up", async () => {
    const h = pagePlayback({ phone: false });
    const a = await h.play("#/player/a");
    h.tv.holdPartyRoute({ type: "series", metaId: "tt99999902", videoId: "tt99999902:1:2" });
    h.location.hash = "#/detail/series/tt99999902/tt99999902%3A1%3A2";
    await h.settle();
    await h.close(a);
    const doc = { querySelector: () => null, querySelectorAll: () => [] };
    const shell = createTvShell({ tv: h.tv, win: h.win, doc });
    assert.equal(shell.back(), true);
    await h.settle(300);
    assert.equal(h.location.hash, "#/dxbi");
    assert.equal(h.native.played.length, 1);
  });

  test("nothing else plays: the page stays where the app put it", async () => {
    const h = pagePlayback();
    h.native.accept = false;
    const b = await h.play("#/player/b", 2);
    turnDown(h, b);
    await h.settle(100);
    assert.equal(h.location.hash, "#/dxbi");
    assert.equal(h.session.getActive(), null);
  });
});

describe("a stream that fails", () => {
  const FORMAT = "ERROR_CODE_DECODER_INIT_FAILED";
  // Vera's kept spare for the same video, as the plugin starts it
  const withSpare = (options = {}) => {
    const asked = [];
    const h = pagePlayback({
      ...options,
      dx: {
        veraPlayed: () => ({ manual: false, videoId: "tt99999901" }),
        veraQuickPlayNext: async (videoId, hash, opts = {}) => {
          asked.push(opts);
          if (options.pickMs) await wait(options.pickMs);
          if (opts.current && !opts.current()) return "";
          h.location.hash = "#/player/a2";
          return "1080p";
        },
        ...options.dx,
      },
    });
    return { h, asked };
  };

  test("offline, the spare is kept: no other stream would play either", async () => {
    for (const phone of [true, false]) {
      const { h, asked } = withSpare({ phone, onLine: false });
      const a = await h.play("#/player/a");
      await h.close(a, { timeMs: 60000, error: "no connection" });
      await h.settle(600);
      assert.equal(asked.length, 0);
      assert.equal(h.native.played.length, 1);
      assert.match(h.toasts.at(-1), /couldn't play: no connection/);
    }
  });

  test("offline, neither the covered spare nor ranked retry probes or launches", async () => {
    for (const ranked of [false, true]) {
      const checks = [];
      const h = pagePlayback({ onLine: false, dx: {
        veraQuickPlayNext: (_, __, opts) => { checks.push("covered"); return opts.replaceWith("#/player/a2") ? "1080p" : ""; },
        veraStreamOrder: () => ranked ? ["#/player/a", "#/player/a2"] : [],
        veraLinkVerdict: async () => { checks.push("ranked"); return "allow"; },
      } });
      const a = await h.play("#/player/a");
      await h.close(a, { error: "no connection", nextToken: 5, ...(ranked ? { veraFailed: "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED" } : {}) });
      assert.deepEqual(checks, []);
      assert.equal(h.native.played.length, 1);
    }
  });

  test("the connection goes while Vera waits: the same", async () => {
    const { h, asked } = withSpare();
    const a = await h.play("#/player/a");
    await h.close(a, { timeMs: 60000, error: "no connection" });
    h.win.navigator.onLine = false;
    await h.settle(600);
    assert.equal(asked.length, 0);
  });

  test("not for the next viewer, on the phone too", async () => {
    for (const vera of ["v2", ""]) {
      const { h, asked } = withSpare();
      const a = await h.play("#/player/a");
      await h.close(a, { timeMs: 60000, error: "it broke" });
      h.switchCore("p2", { vera });
      await h.settle(600);
      assert.equal(asked.length, 0);
      assert.equal(h.native.played.length, 1);
    }
  });

  test("nor when they switch while the spare is being checked", async () => {
    const { h, asked } = withSpare({ pickMs: 200 });
    const a = await h.play("#/player/a");
    await h.close(a, { timeMs: 60000, error: "it broke" });
    await h.settle(550);
    assert.equal(asked.length, 1);
    h.switchCore("p2", { vera: "v2" });
    await h.settle(300);
    assert.equal(h.native.played.length, 1);
    assert.equal(h.toasts.length, 0, "and the next viewer isn't told of it");
  });

  test("the spare goes on where the first stream stopped", async () => {
    for (const { restart, timeMs, libraryMs = 0, wanted } of [
      { timeMs: 900000, wanted: 900000 },
      { timeMs: 0, libraryMs: 300000, wanted: 300000 },
      { restart: true, timeMs: 0, libraryMs: 300000, wanted: 0 },
      { restart: true, timeMs: 600000, libraryMs: 300000, wanted: 600000 },
    ]) {
      const { h } = withSpare({ libraryMs });
      h.tv.playRoute("#/player/a", 0, undefined, undefined, { fromStart: !!restart });
      await h.settle(60);
      const a = h.native.played[0];
      await h.close(a, { timeMs, error: "it broke" });
      await h.settle(700);
      assert.equal(h.native.played.length, 2);
      assert.equal(h.native.played[1].startMs, wanted, JSON.stringify({ restart, timeMs }));
    }
  });

  test("so does the one that takes its place under the cover, and the next in Vera's order", async () => {
    const { h } = withSpare({
      dx: {
        veraQuickPlayNext: async (videoId, hash, opts) => (opts.replaceWith("#/player/a2") ? "1080p" : ""),
      },
    });
    const a = await h.play("#/player/a");
    await h.close(a, { timeMs: 900000, error: "it broke", nextToken: 5 });
    await h.settle(100);
    assert.equal(h.native.played[1].startMs, 900000);

    const order = pagePlayback({ dx: { veraLinkVerdict: async () => "allow", veraStreamOrder: () => ["#/player/a", "#/player/a2"], veraPlayed: () => ({ manual: false }) } });
    const first = await order.play("#/player/a");
    order.session.getActive().startMs = 300000;
    await order.close(first, { timeMs: 0, error: "its format", veraFailed: FORMAT });
    await order.settle(100);
    assert.equal(order.native.played[1].startMs, 300000);
  });

  test("a covered spare and its ranked retry both keep Restart at zero", async () => {
    const h = pagePlayback({ libraryMs: 300000, dx: {
      veraQuickPlayNext: (_, __, opts) => opts.replaceWith("#/player/a2") ? "1080p" : "",
      veraStreamOrder: () => ["#/player/a2", "#/player/a3"],
      veraLinkVerdict: async () => "allow",
    } });
    h.tv.playRoute("#/player/a", 0, undefined, undefined, { fromStart: true });
    await h.settle();
    await h.close(h.native.played[0], { error: "network", nextToken: 5 });
    await h.close(h.native.played[1], { error: "its format", veraFailed: FORMAT, nextToken: 6 });
    assert.deepEqual(h.native.played.map((p) => p.startMs), [0, 0, 0]);
  });

  test("where a spare starts (PlaybackProgressSpec spareStart)", () => {
    assert.equal(spareStart({ startMs: 5000 }, 9000), 9000);
    assert.equal(spareStart({ veraFromZero: true, startMs: 0 }, 9000), 9000);
    assert.equal(spareStart({ veraFromZero: true }, 0), 0);
    assert.equal(spareStart({ startMs: 5000 }, 0), 5000);
    assert.equal(spareStart({}, 0), -1);
  });

  // A stream this device can't play, with others of Vera's order left
  const failsHere = async ({ manual, list = true, phone = true }) => {
    const reopened = [];
    const h = pagePlayback({
      phone: phone || list,
      engine: list ? { veraPickFailed: (id) => reopened.push(id) } : {},
      dx: {
        veraLinkVerdict: async () => "allow",
        veraStreamOrder: () => ["#/player/a", "#/player/a2", "#/player/a3"],
        veraPlayed: () => ({ manual, videoId: "tt99999901" }),
      },
    });
    const a = await h.play("#/player/a");
    await h.close(a, { timeMs: 0, error: "its format", veraFailed: FORMAT });
    await h.settle(700);
    return { h, reopened };
  };

  test("one the viewer tapped isn't replaced: the app's list opens again", async () => {
    const { h, reopened } = await failsHere({ manual: true });
    assert.equal(h.native.played.length, 1);
    assert.deepEqual(reopened, ["tt99999901"]);
    assert.match(h.toasts.at(-1), /Pick another one/);
    assert.equal(h.native.offered.length, 1, "another app may play it");
    assert.equal(h.location.hash, "#/dxbi");
  });

  test("a tapped stream is still manual after Android restores its page", async () => {
    const order = () => ["#/player/a", "#/player/a2"];
    const first = pagePlayback({ dx: { veraStreamOrder: order } });
    first.tv.playRoute("#/player/a", 1, undefined, undefined, { manual: true });
    await first.settle();
    const a = first.native.played[0];
    const reopened = [];
    const h = pagePlayback({ dx: { veraStreamOrder: order, veraLinkVerdict: async () => "allow", veraPlayed: () => null },
      engine: { veraPickFailed: (id) => reopened.push(id) } });
    h.native.active = JSON.stringify(a);
    await h.ctrl.resumePlayback();
    await h.close(a, { error: "its format", veraFailed: FORMAT });
    assert.deepEqual(h.native.played, []);
    assert.deepEqual(reopened, [a.videoId]);
  });

  test("Vera's own pick goes on to the next stream, as before", async () => {
    const { h, reopened } = await failsHere({ manual: false });
    assert.equal(h.native.played.length, 2);
    assert.equal(h.native.played[1].hash, "#/player/a2");
    assert.deepEqual(reopened, []);
  });

  test("an app with no list to open again goes on too, as before (the older TV page)", async () => {
    const { h } = await failsHere({ manual: true, list: false, phone: false });
    assert.equal(h.native.played.length, 2);
  });
});

describe("18+ switched off while the player gets ready", () => {
  // The link was allowed as it was asked for; [verdict]: what a check says now
  const getsReady = async ({ on = true, after = false, verdict = "deny" }) => {
    const setting = { on };
    const checks = [];
    const h = pagePlayback({ dx: { veraAdultOn: () => setting.on, veraLinkVerdict: async (link) => { checks.push(link); return verdict; } } });
    h.core.hold = async (model) => { if (model === "player") await wait(20); };
    h.tv.playRoute("#/player/a", 3);
    await wait(5);
    setting.on = after;
    await h.settle(150);
    return { h, checks };
  };

  test("the stream is checked again, and one not allowed now doesn't start", async () => {
    for (const [verdict, words] of [["deny", /isn't available on this profile/], ["unavailable", /Couldn't check that title/]]) {
      const { h, checks } = await getsReady({ verdict });
      assert.deepEqual(checks, ["#/player/a"]);
      assert.equal(h.native.played.length, 0);
      assert.match(h.toasts.at(-1), words);
      assert.equal(h.location.hash, "#/dxbi");
      assert.deepEqual(h.native.ended, [3], "its cover goes too");
    }
  });

  test("allowed all the same, or no change: it starts", async () => {
    assert.equal((await getsReady({ verdict: "allow" })).h.native.played.length, 1);
    for (const same of [true, false]) {
      const { h, checks } = await getsReady({ on: same, after: same });
      assert.equal(h.native.played.length, 1);
      assert.deepEqual(checks, []);
    }
  });
});
