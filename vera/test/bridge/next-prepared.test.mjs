// The next episode, prepared while this one plays (vera/bridge/playback/next-prepared.js, NextEpisodePreloadSpec.lean):
// Play Next hands it over before Stremio's core has its page, and only after a check of its own.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { deflateSync } from "node:zlib";

import { createPlaybackSession } from "../../bridge/playback-session.js";
import { NEXT_PREPARED_MS, createNextPreparer, mayPrepareNext, playsDirectly, preparedUsable } from "../../bridge/playback/next-prepared.js";
import { endPlaybacks, pagePlayback, wait } from "../page-playback.mjs";

afterEach(endPlaybacks);

const HOUR = 3600000;
const SHOW = "tt99999910";
const videoIdOf = (n) => `${SHOW}:1:${n}`;
const meta = {
  id: SHOW, type: "series", name: "Quiet Harbour", poster: "https://art.test/p.jpg",
  videos: [1, 2, 3].map((n) => ({ id: videoIdOf(n), season: 1, episode: n, title: `Part ${n}` })),
};
const streamOf = (n, more = {}) => ({ name: "1080p", url: `https://files.test/part${n}.mkv`, ...more });
const linkOf = (n, stream = streamOf(n)) => "#/player/" + [
  deflateSync(JSON.stringify(stream)).toString("base64"), "https://addon.test/manifest.json", "https://meta.test/manifest.json",
  "series", SHOW, videoIdOf(n),
].map(encodeURIComponent).join("/");

const EP1 = linkOf(1);
const EP3 = linkOf(3);

/** The clock the page reads, moved on by [ms] each time it's called: a wait of its own then ends at its next look */
function clock(t) {
  const real = Date.now;
  let ahead = 0;
  t.mock.method(Date, "now", () => real() + ahead);
  return (ms) => { ahead += ms; };
}

/** A show's first part on screen and its second picked by Vera. [stream]: the second's own */
function show({ stream = streamOf(2), phone = true, party = null, ios = false, dx = {}, viewer } = {}) {
  const EP2 = linkOf(2, stream);
  const pick = { hash: EP2, videoId: videoIdOf(2), metaId: SHOW, type: "series", fromVideoId: videoIdOf(1), meta };
  const world = {
    EP2, pick, verdict: "allow", start: null, adultOn: false, checks: [], committed: 0, notes: [], outcomes: [],
    // (the episode Stremio's core has: the page's, unless a test holds it back)
    core: null,
  };
  const states = { [EP1]: [1, streamOf(1)], [EP2]: [2, stream], [EP3]: [3, streamOf(3)] };
  const nextApi = {
    veraNextTick() {},
    veraNextPeek: () => (world.pick && h.location.hash === EP1 ? world.pick : null),
    veraNextPeekAsync: async () => null,
    veraNextCommit: (r) => { world.committed++; return r.hash; },
  };
  const h = pagePlayback({
    phone,
    ...(viewer ? { viewer } : {}),
    type: "series",
    player: (hash) => {
      const at = states[world.core || hash];
      if (!at) return { selected: null };
      const [n, st] = at;
      return {
        selected: { stream: st, metaRequest: { path: { type: "series", id: SHOW } }, streamRequest: { path: { id: videoIdOf(n) } } },
        stream: { type: "Ready", content: { url: st.url } },
        metaItem: { type: "Ready", content: meta },
        libraryItem: { state: { video_id: videoIdOf(1), timeOffset: 600000 } },
        subtitles: [{ url: `https://subs.test/part${n}.srt`, lang: "eng" }],
      };
    },
    dx: {
      ...nextApi,
      phone: nextApi,
      partyInfo: () => party,
      veraAdultOn: () => world.adultOn,
      note: (text) => { world.notes.push(text); },
      veraPlayed: (played10, failed) => { world.outcomes.push([h.session.getActive()?.videoId, played10, failed]); return null; },
      // (the page's link check. [start]: what the start's own answers, when that is another one)
      veraLinkVerdict: async (link, opts) => {
        world.checks.push({ link, asStart: !!opts?.meta, at: h.location.hash });
        return opts?.meta && h.location.hash !== EP1 && world.start ? world.start : world.verdict;
      },
      veraStreamChoices: (videoId) => (videoId === videoIdOf(2) ? [{ link: EP2, label: "1080p", committed: world.committed }] : []),
      ...dx,
    },
  });
  if (ios) h.win.__dxbiIos = {};
  h.refused = [];
  h.native.veraNextRefused = (token, verdict) => { h.refused.push([token, verdict]); return true; };
  /** Part 1 playing, and its place told once, which is when the next one is prepared */
  world.begin = async ({ ahead = "allow" } = {}) => {
    const a = await h.play(EP1);
    world.verdict = ahead; // (what the check says while part 2 is prepared)
    assert.equal(a.url, "https://files.test/part1.mkv");
    h.tv.onProgress(3000000, HOUR, false, a.playbackId);
    await h.settle(30);
    return a;
  };
  /** Part 1 ended into part 2; the core stays with part 1 when [held] */
  world.next = async (a, { held = true, ...fields } = {}) => {
    if (held) world.core = EP1;
    await h.close(a, { timeMs: HOUR, ended: true, next: true, nextToken: 5, ...fields });
    // Closing the old player can finish before the new handoff. Wait for play, refusal or cancellation.
    for (let i = 0; i < 100 && !h.native.played[1] && !h.refused.length && !h.native.ended.length; i++) await wait(5);
    return h.native.played[1] || null;
  };
  /** The core has the page's episode again (looked for every 250 ms) */
  world.arrive = async () => {
    world.core = null;
    await h.settle(320);
  };
  return Object.assign(world, { h });
}

describe("prepared and handed over at once", () => {
  test("the native player gets it while Stremio's core still has the episode before", async () => {
    const w = show({ stream: streamOf(2, {
      behaviorHints: { proxyHeaders: { request: { Referer: "https://site.test/" } } },
      subtitles: [{ url: "https://subs.test/own2.srt", lang: "eng" }],
    }) });
    const a = await w.begin();
    const checked = w.checks.length;
    const b = await w.next(a);
    assert.ok(b, "handed over without the core");
    assert.equal(b.url, "https://files.test/part2.mkv");
    assert.deepEqual(b.headers, { Referer: "https://site.test/" });
    assert.deepEqual(b.subtitles.map((s) => s.url), ["https://subs.test/own2.srt"], "its own, none of part 1's");
    assert.deepEqual([b.title, b.subtitle, b.videoId, b.hash], ["Quiet Harbour", "S1 E2 · Part 2", videoIdOf(2), w.EP2]);
    assert.equal(b.startMs, 0);
    assert.equal(b.nextToken, 5);
    assert.deepEqual(b.qualities, [{ link: w.EP2, label: "1080p", committed: 1 }], "the menu of the episode that starts");
    assert.equal(b.veraNextPrepared, true);
    assert.ok(b.veraNextMs >= 0 && b.veraNextMs < 1000, `the page took ${b.veraNextMs} ms`);
    assert.ok(w.checks.length > checked, "checked again as it starts, whatever the preparation was told");
    assert.ok(w.checks.slice(checked).some((c) => c.asStart), "by the start's own check too");
    assert.equal(w.h.location.hash, w.EP2);
  });

  test("the watch diary hears of the episode that starts, with its own stream", async () => {
    const told = [];
    const w = show({ dx: { diaryStart: (play) => told.push(play), diaryClose: (end) => told.push(end) } });
    const a = await w.begin(), b = await w.next(a);
    assert.deepEqual(told.map((one) => one.playbackId), [a.playbackId, a.playbackId, b.playbackId]);
    assert.equal(told[1].finished, true);
    const { viewer, selected, meta: about } = told[2];
    assert.deepEqual([viewer, selected.streamRequest.path.id, selected.metaRequest.path.id, selected.stream.url, about?.id], ["v1", videoIdOf(2), SHOW, "https://files.test/part2.mkv", SHOW]);
  });

  test("the TV's too", async () => {
    const w = show({ phone: false });
    const b = await w.next(await w.begin());
    assert.equal(b?.veraNextPrepared, true);
  });

  test("not prepared yet: the usual way, timed as such", async () => {
    const w = show();
    w.pick = null;
    const a = await w.begin();
    w.pick = { hash: w.EP2, videoId: videoIdOf(2), meta };
    const b = await w.next(a, { held: false });
    assert.equal(b.url, "https://files.test/part2.mkv");
    assert.equal(b.veraNextPrepared, undefined);
    assert.ok(b.veraNextMs >= 0);
  });

  test("a play that isn't the next episode carries neither", async () => {
    const w = show();
    const a = await w.begin();
    assert.equal("veraNextMs" in a || "veraNextPrepared" in a, false);
  });
});

describe("while Stremio's core catches up", () => {
  const written = (h, from) => h.core.writes.slice(from).map((w) => [w.action.args?.action, w.action.args?.args?.time]);

  test("a place is told only once the core has this episode", async () => {
    const w = show();
    const b = await w.next(await w.begin());
    const from = w.h.core.writes.length;
    w.h.tv.onProgress(5000, HOUR, false, b.playbackId);
    await w.h.settle();
    assert.deepEqual(written(w.h, from), [], "it would have landed on part 1");
    await w.arrive();
    w.h.tv.onProgress(10000, HOUR, false, b.playbackId);
    assert.deepEqual(written(w.h, from), [["TimeChanged", 0], ["Seek", 10000], ["PausedChanged", undefined]]);
  });

  test("closed before that: its place waits for the core, and is told then", async () => {
    const w = show();
    const b = await w.next(await w.begin());
    const from = w.h.core.writes.length;
    await w.h.close(b, { timeMs: 42000 });
    assert.deepEqual(written(w.h, from), []);
    await w.arrive();
    assert.ok(written(w.h, from).some(([name, time]) => name === "Seek" && time === 42000), JSON.stringify(written(w.h, from)));
    assert.equal(w.h.session.getActive(), null, "and the page let go of it");
  });

  const stillLate = async (t, fields) => {
    const later = clock(t);
    const w = show();
    const b = await w.next(await w.begin());
    const from = w.h.core.writes.length;
    await w.h.close(b, fields);
    // (the wait for the core, then the one for a finished video's details)
    for (const ms of [16000, 5000]) {
      later(ms);
      await w.h.settle(320);
    }
    assert.deepEqual(written(w.h, from), [], "each would have landed on part 1");
    assert.equal(w.h.session.getActive(), null, "the page let go of it all the same");
    assert.notEqual(w.h.location.hash, w.EP2);
    assert.equal(w.notes.filter((n) => /closed before the page had this episode/.test(n)).length, 1, w.notes.join(" | "));
  };
  test("closed at 0:00 and the core never gets it: no Seek and no pause are told", (t) => stillLate(t, { timeMs: 0, veraAtZero: true }));
  test("played to its end and the core never gets it: no end is told, and nothing marked watched", (t) => stillLate(t, { timeMs: HOUR, ended: true }));

  test("a close waits 4 s for the core, no longer", async () => {
    const w = show();
    const b = await w.next(await w.begin());
    const from = w.h.core.writes.length;
    await w.h.close(b, { timeMs: 0, veraAtZero: true });
    assert.equal(w.h.session.getActive()?.playbackId, b.playbackId, "still waited for");
    await wait(4100);
    assert.equal(w.h.session.getActive(), null);
    assert.deepEqual(written(w.h, from), []);
  });

  for (const arrives of [true, false]) {
    test(`closed, and another video opened at once: the close is kept, and nothing of it lands on that one (the core ${arrives ? "goes on to it" : "is still late"})`, async () => {
      const w = show();
      const b = await w.next(await w.begin());
      w.outcomes.length = 0;
      const from = w.h.core.writes.length;
      w.h.tv.onProgress(30000, HOUR, false, b.playbackId);
      await w.h.close(b, { timeMs: 42000, veraRendered: true, nextToken: 9 });
      assert.deepEqual(w.outcomes, [[videoIdOf(2), false, false]], "how it went is kept as it closes");
      assert.ok(w.notes.some((n) => /player closed at 42\/3600 s/.test(n)), w.notes.join(" | "));
      if (arrives) w.core = null;
      const opened = w.h.play(EP3);
      if (!arrives) {
        await w.h.settle(400);
        assert.deepEqual(written(w.h, from), []);
        w.core = null;
      }
      const c = await opened;
      assert.equal(c?.url, "https://files.test/part3.mkv");
      await w.h.settle(320);
      assert.deepEqual(written(w.h, from), [], "42 s belongs to part 2, which the core never had");
      assert.equal(w.outcomes.length, 1, "told once");
      assert.deepEqual([w.h.session.getActive()?.playbackId, w.h.location.hash], [c.playbackId, EP3], "the other one plays on");
      assert.deepEqual(w.h.native.ended.filter((token) => token === 9), [9]);
      w.h.tv.onProgress(7000, HOUR, false, c.playbackId);
      assert.deepEqual(written(w.h, from), [["TimeChanged", 0], ["Seek", 7000], ["PausedChanged", undefined]]);
    });
  }

  test("a core that doesn't get it is said, at first and once a minute, and so is one that does after all", async (t) => {
    const warned = t.mock.method(console, "warn", () => {});
    const later = clock(t);
    const w = show();
    const b = await w.next(await w.begin());
    const from = w.h.core.writes.length;
    const said = () => w.notes.filter((n) => /place isn't being saved/.test(n));
    for (let look = 1; look <= 5; look++) {
      w.h.tv.onProgress(look * 15000, HOUR, false, b.playbackId);
      await w.h.settle(20);
      later(16000);
      await w.h.settle(300);
      assert.equal(said().length, look < 5 ? 1 : 2, `look ${look}: ${said().join(" | ")}`);
    }
    assert.match(said()[0], /still has another episode after 1 look /);
    assert.equal(warned.mock.calls.filter((c) => /place isn't being saved/.test(c.arguments[0])).length, 2);
    assert.deepEqual(written(w.h, from), []);
    w.h.tv.onProgress(90000, HOUR, false, b.playbackId);
    await w.arrive();
    assert.ok(w.notes.some((n) => /has the episode now/.test(n)));
    w.h.tv.onProgress(95000, HOUR, false, b.playbackId);
    assert.ok(written(w.h, from).some(([name, time]) => name === "Seek" && time === 95000));
  });

  test("the episode before's subtitles don't come along", async () => {
    const w = show();
    const core = [];
    w.h.win.__veraOnCoreEvent = (fn) => { core.push(fn); return () => {}; };
    const b = await w.next(await w.begin());
    const sent = () => w.h.native.controls.filter((c) => c.cmd === "subtitles" && c.playbackId === b.playbackId).flatMap((c) => c.list.map((s) => s.url));
    await wait(300);
    assert.deepEqual(sent(), []);
    w.core = null;
    for (const fn of core) fn({ name: "NewState", args: ["player"] });
    await wait(300);
    assert.deepEqual(sent(), ["https://subs.test/part2.srt"]);
  });
});

describe("the check as it starts", () => {
  for (const verdict of ["deny", "unavailable"]) {
    test(`the page's link check says ${verdict}: nothing starts`, async () => {
      const w = show();
      const a = await w.begin();
      w.verdict = verdict;
      assert.equal(await w.next(a), null);
      assert.equal(w.h.session.getActive(), null);
      assert.ok(w.h.toasts.some((t) => /next episode/.test(t)), "the viewer is told");
      assert.deepEqual(w.h.native.ended, [5], "and the cover goes");
    });

    test(`the start's own says ${verdict}: refused as any start is, prepared or not`, async () => {
      const w = show();
      const a = await w.begin();
      w.start = verdict;
      assert.equal(await w.next(a), null);
      assert.deepEqual(w.h.refused, [[5, verdict]]);
      assert.equal(w.h.session.getActive(), null);
    });

    test(`${verdict} while preparing: nothing is kept, and the usual way decides later`, async () => {
      const w = show();
      const a = await w.begin({ ahead: verdict });
      w.verdict = "allow";
      const b = await w.next(a, { held: false });
      assert.equal(b.veraNextPrepared, undefined);
    });
  }
});

describe("what ends a preparation", () => {
  test("18+ switched, either way: found and checked again the usual way", async () => {
    for (const before of [true, false]) {
      const w = show();
      w.adultOn = before;
      const a = await w.begin();
      w.adultOn = !before;
      const checked = w.checks.length;
      const b = await w.next(a, { held: false });
      assert.equal(b.veraNextPrepared, undefined, `18+ was ${before}`);
      assert.ok(w.checks.length > checked);
    }
  });

  test("18+ switched off as the start is checked: refused, not started", async () => {
    const w = show();
    w.adultOn = true;
    const a = await w.begin();
    const real = w.h.win.__dxbi.veraNextCommit;
    w.h.win.__dxbi.phone.veraNextCommit = (r) => { w.adultOn = false; w.start = "deny"; return real(r); };
    assert.equal(await w.next(a, { held: false }), null);
    assert.deepEqual(w.h.refused, [[5, "deny"]]);
  });

  test("someone else watches now: it isn't started for them", async () => {
    const w = show();
    const a = await w.begin();
    w.h.switchCore("p2", { vera: "v2" });
    assert.equal(await w.next(a), null);
    assert.deepEqual(w.h.core.writes.filter((x) => x.profile === "p2"), []);
  });

  test("closed by hand: nothing starts, now or with the next video", async () => {
    const w = show();
    const a = await w.begin();
    await w.h.close(a, { timeMs: 3000000 });
    assert.equal(w.h.native.played.length, 1);
    assert.equal(w.h.location.hash, "#/dxbi");
    w.pick = null;
    const again = await w.h.play(EP1);
    w.pick = { hash: w.EP2, videoId: videoIdOf(2), meta };
    w.core = null;
    await w.h.close(again, { timeMs: HOUR, ended: true, next: true });
    assert.equal(w.h.native.played[2].veraNextPrepared, undefined, "the first one's preparation went with it");
  });

  test("another stream picked since: that one is played, the usual way", async () => {
    const w = show();
    const a = await w.begin();
    const other = linkOf(2, streamOf(2, { url: "https://files.test/part2-other.mkv" }));
    w.pick = { ...w.pick, hash: other };
    w.h.win.core.getState = async (model) => (model === "ctx" ? { profile: { settings: {} } } : {
      selected: { stream: streamOf(2, { url: "https://files.test/part2-other.mkv" }), metaRequest: { path: { type: "series", id: SHOW } }, streamRequest: { path: { id: videoIdOf(w.h.location.hash === EP1 ? 1 : 2) } } },
      metaItem: { type: "Ready", content: meta }, libraryItem: { state: {} }, subtitles: [],
    });
    const b = await w.next(a, { held: false });
    assert.equal(b.url, "https://files.test/part2-other.mkv");
    assert.equal(b.veraNextPrepared, undefined);
  });
});

describe("who goes on the usual way", () => {
  const usual = async (options, fields) => {
    const w = show(options);
    const b = await w.next(await w.begin(), { held: false, ...fields });
    assert.equal(b?.veraNextPrepared, undefined, JSON.stringify(Object.keys(options)));
    return w;
  };
  test("a watch party's host and the iPhone app", async () => {
    await usual({ party: { host: true, code: "ABC", people: [] } });
    await usual({ ios: true });
  });
  test("a stream that needs more than an address", async () => {
    assert.equal(playsDirectly(streamOf(2)), true);
    for (const stream of [null, { infoHash: "a".repeat(40) }, { ytId: "x" }, { url: "magnet:?xt=1" }, { url: "ftp://files.test/a.mkv" },
      { externalUrl: "https://site.test" }, { url: "https://files.test/a.mkv", infoHash: "a".repeat(40) },
      { url: "https://files.test/a.mkv", behaviorHints: { proxyHeaders: { response: { "content-type": "video/mp4" } } } }]) {
      assert.equal(playsDirectly(stream), false, JSON.stringify(stream));
    }
  });
});

describe("the rules (NextEpisodePreloadSpec.lean)", () => {
  test("mayPrepare: only a yes", () => {
    for (const verdict of ["allow", "deny", "unavailable", undefined]) for (const direct of [true, false]) for (const alone of [true, false]) {
      assert.equal(mayPrepareNext({ verdict, direct, alone }), verdict === "allow" && direct && alone);
    }
  });

  test("usable: every part of it counts", () => {
    const p = { playbackId: "a1", hash: EP1, viewer: "v1", adultOn: false, at: 1000 };
    const now = { playbackId: "a1", hash: EP1, viewer: "v1", adultOn: false, own: true, clock: 2000 };
    assert.equal(preparedUsable(p, now), true);
    for (const change of [{ playbackId: "a2" }, { hash: linkOf(3) }, { viewer: "v2" }, { adultOn: true }, { own: false }, { clock: 1000 + NEXT_PREPARED_MS }]) {
      assert.equal(preparedUsable(p, { ...now, ...change }), false, JSON.stringify(change));
    }
    assert.equal(preparedUsable(null, now), false);
    assert.equal(preparedUsable({ ...p, playbackId: "" }, { ...now, playbackId: "" }), false, "a playback without a name owns nothing");
  });

  function preparer() {
    const at = { clock: 1000, viewer: "v1", own: true, party: null, verdict: "allow", asked: 0, onAsk() {} };
    const session = createPlaybackSession();
    const playing = { playbackId: "a1", hash: EP1, viewer: "v1", started: 1 };
    session.promotePlaying(playing);
    const next = createNextPreparer({
      api: {
        viewer: { current: () => at.viewer },
        streams: { adultOn: () => false, startVerdict: async () => { at.asked++; at.onAsk(); return at.verdict; } },
        party: { info: () => at.party },
        nextUp: { hasPeek: () => true, peek: () => ({ hash: linkOf(2), meta }), savedNext: () => null },
      },
      session, playHash: (link) => link, mayWrite: () => at.own, isPhone: true, win: {}, now: () => at.clock,
    });
    return { at, session, playing, next };
  }

  test("asked once for a pick; after no answer, again half a minute later", async () => {
    const { at, playing, next } = preparer();
    at.verdict = "unavailable";
    await next.look(playing);
    await next.look(playing);
    assert.equal(at.asked, 1);
    at.clock += 30000;
    at.verdict = "allow";
    await next.look(playing);
    await next.look(playing);
    assert.equal(at.asked, 2);
    assert.ok(next.take(playing, linkOf(2)));
  });

  for (const [what, begins, ends] of [
    ["a watch party", (at) => { at.party = { host: true }; }, (at) => { at.party = null; }],
    ["the core on another profile", (at) => { at.own = false; }, (at) => { at.own = true; }],
  ]) {
    test(`${what} while it was being prepared: prepared at the first look after that ends`, async () => {
      const { at, playing, next } = preparer();
      at.onAsk = () => begins(at);
      await next.look(playing);
      assert.equal(at.asked, 1);
      assert.equal(next.look(playing), null, "not while it lasts");
      ends(at);
      at.onAsk = () => {};
      await next.look(playing);
      await next.look(playing);
      assert.equal(at.asked, 2, "asked again, once");
      assert.ok(next.take(playing, linkOf(2)));
    });
  }

  test("a refusal isn't asked again for the same viewer and setting", async () => {
    const { at, playing, next } = preparer();
    at.verdict = "deny";
    await next.look(playing);
    at.clock += 600000;
    await next.look(playing);
    assert.equal(at.asked, 1);
    assert.equal(next.take(playing, linkOf(2)), null);
  });

  test("it is the playback's own, once, and only while the core is on its viewer's profile", async () => {
    const { at, playing, next } = preparer();
    await next.look(playing);
    assert.equal(next.take({ ...playing, playbackId: "a2" }, linkOf(2)), null, "another playback has none");
    at.own = false;
    assert.equal(next.take(playing, linkOf(2)), null);
    at.own = true;
    assert.equal(next.take(playing, linkOf(2)), null, "asked for once: the close ended it");
    await next.look(playing);
    playing.playbackId = "a9";
    assert.equal(next.take(playing, linkOf(2)), null, "a stale id");
  });

  test("a playback replaced while its next was being checked keeps nothing", async () => {
    const { session, playing, next } = preparer();
    const looking = next.look(playing);
    session.promotePlaying({ playbackId: "b1", hash: linkOf(3), viewer: "v1", started: 1 });
    await looking;
    assert.equal(next.take(playing, linkOf(2)), null);
  });
});
