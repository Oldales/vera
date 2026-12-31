// The watch diary hears what the native players play (vera/bridge/playback/diary.js, WatchDiarySpec.lean section 7): the
// page's real hand-over (page-playback.mjs) into the real recorder and store (diary-app.mjs).
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { createPlaybackDiary, playedSince } from "../../bridge/playback/diary.js";
import { endPlaybacks, pagePlayback, videoOf } from "../page-playback.mjs";
import { diaryApp, testClock } from "../stats/diary-app.mjs";

const S = 1000, M = 60 * S, FILM = 60 * M;

afterEach(endPlaybacks);

/** A page and its diary. watch: the player's reports, five seconds apart, for so long. */
function page(t, { diary = diaryApp(), ...options } = {}) {
  const clock = testClock(t), h = pagePlayback({ ...options, dx: { ...diary.dx, ...options.dx } });
  return {
    h, diary, pass: clock.pass,
    watch(playback, ms, { from = 0, every = 5 * S, moves = 1, paused = false } = {}) {
      h.tv.onProgress(from, FILM, paused, playback.playbackId);
      for (let done = every; done <= ms; done += every) {
        clock.pass(every);
        h.tv.onProgress(from + done * moves, FILM, paused, playback.playbackId);
      }
      return from + ms * moves;
    },
  };
}
const about = (minutes) => ({ min: minutes * 60 - 2, max: minutes * 60 + 2 });
const near = (seconds, minutes, what) => { const { min, max } = about(minutes); assert.ok(seconds >= min && seconds <= max, `${what || "played"}: ${seconds} s, not ${minutes} min`); };

test("what counts as played between two reports", () => {
  const since = (passed, moved, more = {}) => playedSince({ passed, moved, paused: false, cast: false, ...more });
  assert.deepEqual([since(5000, 5000), since(5000, 90000), since(5000, 0)], [5000, 5000, 5000], "by the clock: a skip isn't watched");
  assert.deepEqual([since(5000, 2000, { paused: true }), since(5000, 0, { paused: true }), since(5000, -9000, { paused: true })], [2000, 0, 0], "until it was paused");
  assert.deepEqual([since(60000, 60000), since(-1000, 0)], [0, 0], "the phone slept, the clock went back");
  assert.deepEqual([since(60000, 58000, { cast: true }), since(60000, 900000, { cast: true }), since(60000, -5000, { cast: true })], [58000, 60000, 0], "a TV plays on while the phone sleeps");
});

for (const phone of [true, false]) describe(phone ? "on a phone" : "on a TV", () => {
  test("a film watched to the credits is one finished line", async (t) => {
    const titles = { tt99999901: { id: "tt99999901", type: "movie", name: "Quiet Harbour", genres: ["Drama"] } };
    const p = page(t, { phone, diary: diaryApp({ titles }) }), a = await p.h.play("#/player/a");
    const at = p.watch(a, 55 * M);
    await p.h.close(a, { timeMs: at, durationMs: FILM, veraNativePlayedMs: 55 * M });
    const [line, ...more] = await p.diary.lines();
    assert.deepEqual([more, line.titleId, line.type, line.name, line.finished, line.adult, "videoId" in line], [[], "tt99999901", "movie", "Quiet Harbour", true, "clean", false]);
    near(line.seconds, 55);
    assert.deepEqual(await p.diary.sessions(), []);
  });

  test("closed in the credits before 90%: finished too, by the player's credits or the page's", async (t) => {
    const p = page(t, { phone }), a = await p.h.play("#/player/a");
    const at = p.watch(a, 50 * M);
    await p.h.close(a, { timeMs: at, durationMs: FILM, creditsAt: 50 * 60, veraNativePlayedMs: 50 * M });
    assert.deepEqual((await p.diary.lines()).map((line) => line.finished), [true]);
  });

  test("left halfway: it goes on in the same line for ten minutes, on another stream too", async (t) => {
    const p = page(t, { phone }), a = await p.h.play("#/player/a1");
    let at = p.watch(a, 20 * M);
    await p.h.close(a, { timeMs: at, durationMs: FILM, veraNativePlayedMs: 20 * M });
    p.pass(4 * M);
    const b = await p.h.play("#/player/a2");
    at = p.watch(b, 10 * M, { from: at });
    await p.h.close(b, { timeMs: at, durationMs: FILM, veraNativePlayedMs: 10 * M });
    const joined = await p.diary.lines();
    assert.equal(joined.length, 1);
    near(joined[0].seconds, 30);
    p.pass(11 * M);
    const c = await p.h.play("#/player/a1");
    await p.h.close(c, { timeMs: p.watch(c, 10 * M, { from: at }), durationMs: FILM, veraNativePlayedMs: 10 * M });
    assert.deepEqual((await p.diary.lines()).map((line) => line.finished), [false, false], "later on it's another one");
  });

  test("a video that never played makes nothing", async (t) => {
    const p = page(t, { phone });
    p.h.native.accept = false;
    p.h.tv.playRoute("#/player/a", 0);
    await p.h.settle(80);
    assert.deepEqual(await p.diary.lines(), []);
  });

  test("the page restarted while it played: the player's own count, all of it once", async (t) => {
    const p = page(t, { phone }), a = await p.h.play("#/player/a");
    p.watch(a, 12 * M);
    await p.diary.quiet();
    endPlaybacks();
    p.pass(10 * M);
    p.diary.start();
    const again = pagePlayback({ phone, dx: p.diary.dx });
    await again.close(a, { timeMs: 22 * M, durationMs: FILM, veraNativePlayedMs: 22 * M });
    const lines = await p.diary.lines();
    assert.equal(lines.length, 1);
    near(lines[0].seconds, 22);
    assert.equal(lines[0].viewer, "v1");
  });

  test("an error or another quality isn't watched to the end, wherever it was", async (t) => {
    for (const fields of [{ error: "it broke", ended: true }, { veraSwitch: { maxMbps: 4 } }]) {
      const p = page(t, { phone }), a = await p.h.play("#/player/a");
      await p.h.close(a, { timeMs: p.watch(a, 58 * M), durationMs: FILM, veraNativePlayedMs: 58 * M, ...fields });
      assert.deepEqual((await p.diary.lines()).map((line) => line.finished), [false], JSON.stringify(fields));
      endPlaybacks();
    }
  });

  test("whoever is chosen while it plays, the line is of who started it", async (t) => {
    const p = page(t, { phone }), a = await p.h.play("#/player/a");
    const at = p.watch(a, 10 * M);
    p.h.switchCore("p2", { vera: "v2" });
    p.diary.viewer.id = "v2";
    p.watch(a, 10 * M, { from: at });
    await p.h.close(a, { timeMs: at, durationMs: FILM, veraNativePlayedMs: 10 * M });
    assert.deepEqual([(await p.diary.lines("v2")).length, (await p.diary.lines("v1")).length], [0, 1]);
    near((await p.diary.lines("v1"))[0].seconds, 10);
  });
});

describe("a TV that plays for the phone", () => {
  test("the phone sleeps between two reports: the TV's time counts, a phone's own doesn't", async (t) => {
    for (const [veraTarget, minutes] of [["Cast", 30], ["", 0]]) {
      const p = page(t), a = await p.h.play("#/player/a");
      p.h.session.getActive().veraTarget = veraTarget;
      const at = p.watch(a, 30 * M, { every: 5 * M });
      await p.h.close(a, { timeMs: at, durationMs: FILM, veraTarget });
      const lines = await p.diary.lines();
      if (minutes) near(lines[0].seconds, minutes, veraTarget);
      else assert.deepEqual(lines, []);
      endPlaybacks();
    }
  });
});

describe("18+", () => {
  // Stremio has the stream, and its details never came
  const without = (name) => (hash) => (/^#\/player\//.test(hash) ? {
    selected: { stream: { url: "https://files.test/a.mkv", name: "1080p", description: name }, metaRequest: { path: { type: "movie", id: videoOf(hash) } }, streamRequest: { base: "https://addon.test/manifest.json", path: { id: videoOf(hash) } } },
    stream: { type: "Ready", content: { url: "https://files.test/a.mkv" } }, metaItem: { type: "Loading" }, libraryItem: null, subtitles: [],
  } : { selected: null });
  const title = (name) => ({ tt99999901: { id: "tt99999901", type: "movie", name, releaseInfo: "2001" } });
  const played = async (t, stream, name) => {
    const p = page(t, { player: without(stream), diary: diaryApp({ titles: title(name) }) });
    p.h.tv.playRoute("#/player/a", 0);
    // (the page waits a while for the details: its clock runs ahead)
    for (let i = 0; i < 400 && !p.h.native.played.length; i++) { p.pass(500); await p.h.settle(5); }
    const [a] = p.h.native.played;
    await p.h.close(a, { timeMs: p.watch(a, 20 * M), durationMs: FILM, veraNativePlayedMs: 20 * M });
    return (await p.diary.lines()).map((line) => [line.adult, line.name, line.year, "streamStubs" in line]);
  };

  test("a marked stream whose title's details weren't there is found out by its name", async (t) => {
    assert.deepEqual(await played(t, "Quiet.Harbour.XXX.2001.1080p", "Quiet Harbour"), [["adult", "Quiet Harbour", 2001, false]]);
  });
  test("a clean title that has such a word in its name is clean", async (t) => {
    assert.deepEqual(await played(t, "XXX.2001.1080p", "XXX"), [["clean", "XXX", 2001, false]]);
  });
});

test("a diary that breaks keeps nothing from playing", async (t) => {
  const broken = () => { throw new Error("no diary"); };
  t.mock.method(console, "warn", () => {});
  const p = page(t, { dx: { diaryStart: broken, diaryProgress: broken, diaryClose: broken } }), a = await p.h.play("#/player/a");
  p.watch(a, M);
  await p.h.close(a, { timeMs: FILM, durationMs: FILM, ended: true });
  assert.ok(p.h.names("p1").includes("LibraryItemMarkAsWatched"));
  assert.equal(p.h.location.hash, "#/dxbi");
});

test("the player's count and the page's: the longer one, never both", () => {
  let at = 1000;
  const told = [], tell = (name) => (one) => told.push([name, one]);
  const diary = createPlaybackDiary({ api: { diagnostics: { diaryStart: tell("start"), diaryProgress: tell("progress"), diaryClose: tell("close") } }, now: () => at });
  const active = { playbackId: "p", hash: "#/player/a" };
  diary.progress(active, 0, FILM, false);
  at += 10 * S;
  diary.progress(active, 10 * S, FILM, false);
  const close = (playerMs, closing = active) => { diary.closed({ closing, playbackId: "p", timeMs: 10 * S, durationMs: FILM, playerMs }); return told.at(-1)[1]; };
  assert.deepEqual([close(4 * S).playedMs, close(4 * S).resumed], [10 * S, undefined]);
  assert.deepEqual([close(12 * S).playedMs, close(12 * S).resumed], [12 * S, true]);
  at += 14 * S; // (it stood still, waiting for the network, since the last report)
  assert.deepEqual([close(9 * S).playedMs, close(11 * S).playedMs], [10 * S, 11 * S], "what came after the last report is the player's to say");
  const waited = { playbackId: "p", hash: "#/player/a" };
  diary.progress(waited, 0, FILM, false);
  at += 14 * S;
  assert.deepEqual([close(0, waited).playedMs, close(null, waited).playedMs], [0, 14 * S], "it never got going, which isn't the same as not saying");
  at -= 14 * S;
  active.veraTarget = "Cast";
  assert.equal(close(9 * S).playedMs, 24 * S);
  assert.deepEqual([close(0, null).playedMs, close(7 * S, null).playedMs, close(7 * S, null).resumed], [undefined, 7 * S, true], "a page that had let go of it");
});
