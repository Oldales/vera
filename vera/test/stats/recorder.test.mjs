// Playback to diary lines: vera/stats/recorder.js on the real store, with a clock, an app that can be killed, and title
// lookups that answer when the test says so.
//   VERA_DIARY_RUNS=2000 VERA_DIARY_SEED=1 node --test vera/test/stats/recorder.test.mjs     a long run of the random test
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraFinished } from "../../bridge/playback-session.js";
import { veraAdultStored, veraAdultTitleClass } from "../../core/adult-safety.js";
import { veraStreamAdultMarked } from "../../picker/normalize.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createStatsMetaFetch } from "../../stats/meta-fetch.js";
import { createDiaryRecorder } from "../../stats/recorder.js";
import { createDiaryStore } from "../../stats/store.js";
import { diaryHost, dump } from "./diary-host.mjs";

const T = Date.UTC(2026, 11, 20, 20), S = 1000, M = 60 * S, DAY = 86400 * S;
const RUNS = Number(process.env.VERA_DIARY_RUNS || 150), FIRST = Number(process.env.VERA_DIARY_SEED || 1);
const FILM = { id: "tt1", type: "movie", name: "Film", releaseInfo: "1999", runtime: "2h 10min", cast: ["A", "B", "C", "D"], director: ["E"], genres: ["Drama"] };

async function app(body, { settings = { watchStats: true } } = {}) {
  const io = diaryHost({
    now: () => dev.clock, settings: () => settings, adultTitleClass: veraAdultTitleClass, adultStored: veraAdultStored,
    streamAdultMarked: (stream, meta, videoId) => veraStreamAdultMarked(stream, meta, { videoId }),
  });
  const dev = {
    ...io, clock: T, settings, titles: new Map([["tt1", FILM]]), lookups: [], added: 0, budget: 20,
    /** The page starts, or starts again: nothing it had in memory is there any more. */
    async start() {
      const parts = {};
      parts.store = createDiaryStore(io.host, parts);
      parts.queue = { add() { dev.added++; } };
      parts.metaFetch = {
        facts: createStatsMetaFetch(io.host, parts).facts, budget: () => dev.budget,
        async meta(type, id, { why }) { dev.lookups.push(`${why} ${id}`); await dev.answer; return dev.titles.get(id) || null; },
      };
      parts.recorder = createDiaryRecorder(io.host, parts);
      dev.rec = parts.recorder;
      dev.store = parts.store;
    },
    open: (playbackId, more = {}) => dev.rec.diaryStart({
      playbackId, metaId: "tt1", type: "movie", name: "Film", videoId: "tt1", viewer: "main", streamMarked: false, ...more,
    }),
    /** Plays for so long, a tick every 5 s. from: what this playback's counter stands at. */
    play(playbackId, ms, { from = 0, at = from, durationMs = 100 * M, ...more } = {}) {
      for (let done = 0; done < ms;) {
        const step = Math.min(5 * S, ms - done);
        done += step;
        dev.clock += step;
        dev.rec.diaryProgress({ playbackId, timeMs: at + done, durationMs, playedMs: from + done, ...more });
      }
      return from + ms;
    },
    close: (playbackId, playedMs, more = {}) => dev.rec.diaryClose({ playbackId, timeMs: playedMs, durationMs: 100 * M, playedMs, finished: false, ...more }),
    async flush() { dev.rec.flush(); await dev.quiet(); },
    /** Of every account there is. */
    async all() { return (await Promise.all((await io.databases.databases()).map(({ name }) => dump(io.databases, name)))).filter(Boolean); },
    async rows() { return (await dev.all()).flatMap((one) => one.lines); },
    async lines() { return (await dev.rows()).filter((row) => !C.isTombstone(row)).sort((a, b) => a.start - b.start); },
    async entries() { return (await dev.all()).flatMap((one) => [...one.meta]).filter(([key, one]) => key.startsWith("open:") && !one.gone).map(([key]) => key.slice(5)); },
    /** Everything told so far is done, and the lookups that brought about. */
    async quiet() {
      for (let i = 0; i < 4; i++) { await dev.rec.idle(); await new Promise((r) => setImmediate(r)); }
    },
    /** Waits for what goes on by itself. */
    async until(what, done) {
      for (const end = Date.now() + 3000; !await done();) {
        assert.ok(Date.now() < end, `${what} didn't come`);
        await new Promise((r) => setTimeout(r, 2));
      }
      await dev.quiet();
    },
  };
  await dev.start();
  await body(dev);
  const wrong = io.logged.filter((line) => !/^diary: not (saved|read)/.test(line) || !dev.broken);
  assert.deepEqual(wrong, []);
}
const with_ = (body, options) => () => app(body, options);

describe("one playback", () => {
  test("a film from start to end is one line, with what its title says", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 95 * M);
    dev.close("p1", 95 * M, { finished: true });
    await dev.quiet();
    const [line, ...more] = await dev.lines();
    const { id, editedAt, unsent, ...rest } = line;
    assert.deepEqual([more, rest], [[], {
      viewer: "main", rawId: `phone:${T}:tt1`, titleId: "tt1", type: "movie", name: "Film", day: "2026-12-20", start: T, end: T + 95 * M, seconds: 5700,
      duration: 6000, year: 1999, runtime: 130, cast: ["A", "B", "C"], directors: ["E"], genres: ["Drama"], finished: true, device: "phone", source: "vera", adult: "clean",
    }]);
    assert.deepEqual([unsent, dev.lookups, await dev.entries()], [["session"], ["record tt1"], []]);
    assert.ok(dev.added > 0, "the queue hears of it");
  }));

  test("an episode keeps its numbers and its own video id", with_(async (dev) => {
    dev.titles.set("kitsu:1", { id: "kitsu:1", type: "series", name: "Show" });
    dev.open("p1", { metaId: "kitsu:1", type: "series", videoId: "kitsu:1:5", season: 1, episode: 5, name: "Show" });
    dev.close("p1", dev.play("p1", 20 * M));
    await dev.quiet();
    const [line] = await dev.lines();
    assert.deepEqual([line.titleId, line.videoId, line.season, line.episode, line.rawId], ["kitsu:1", "kitsu:1:5", 1, 5, `phone:${T}:kitsu:1:1:5`]);
  }));

  test("less than five minutes is no line, and no lookup", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 299 * S);
    await dev.flush();
    assert.deepEqual(await dev.entries(), ["p1"], "but the session is kept");
    dev.close("p1", 299 * S);
    await dev.quiet();
    assert.deepEqual([await dev.rows(), await dev.entries(), dev.lookups], [[], [], []]);
  }));

  test("a pause counts for nothing, and the line ends where it was last played", with_(async (dev) => {
    dev.open("p1");
    const played = dev.play("p1", 10 * M);
    for (let i = 0; i < 100; i++) { dev.clock += 30 * S; dev.rec.diaryProgress({ playbackId: "p1", timeMs: played, durationMs: 100 * M, playedMs: played }); }
    dev.close("p1", played);
    await dev.quiet();
    const [line] = await dev.lines();
    assert.deepEqual([line.seconds, line.end], [600, T + 10 * M]);
  }));

  test("it is saved every half a minute while it plays, whether or not anything flushes", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 6 * M);
    await dev.quiet();
    const seconds = async () => (await dev.lines()).map((line) => line.seconds);
    const [first] = await seconds();
    assert.ok(first >= 330 && first <= 360, `${first} s`);
    for (let i = 0; i < 10; i++) {
      played = dev.play("p1", 30 * S, { from: played });
      await dev.quiet();
    }
    assert.ok((await seconds())[0] >= first + 270);
    await dev.start(); // (the app was killed: at most half a minute is gone)
    dev.clock += 11 * M;
    await dev.rec.closeStale();
    assert.ok((await seconds())[0] >= 630);
  }));

  test("a flush saves it while it plays, and what comes after the close is ignored", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 6 * M);
    await dev.flush();
    assert.deepEqual((await dev.lines()).map((line) => [line.seconds, line.finished]), [[360, false]]);
    played = dev.play("p1", 6 * M, { from: played });
    await dev.flush();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [720]);
    dev.close("p1", played);
    dev.play("p1", 20 * M, { from: played });
    dev.close("p1", 40 * M, { finished: true });
    dev.open("p1");
    await dev.flush();
    assert.deepEqual((await dev.lines()).map((line) => [line.seconds, line.finished]), [[720, false]]);
    assert.deepEqual(await dev.entries(), []);
  }));

  test("a flush right after a tick saves that tick too, and a second one writes nothing", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 7 * M);
    dev.rec.flush();
    await dev.quiet();
    assert.equal((await dev.lines())[0].seconds, 420);
    const { saveSession } = dev.store;
    dev.store.saveSession = () => assert.fail("nothing changed");
    dev.rec.flush();
    await dev.quiet();
    dev.store.saveSession = saveSession;
  }));

  test("with Watch stats off nothing starts, and what plays meanwhile isn't counted", with_(async (dev) => {
    dev.settings.watchStats = false;
    dev.open("p1");
    dev.play("p1", 20 * M);
    await dev.quiet();
    assert.deepEqual(await dev.entries(), []);
    dev.settings.watchStats = true;
    dev.open("p2");
    let played = dev.play("p2", 10 * M);
    dev.settings.watchStats = false;
    played = dev.play("p2", 30 * M, { from: played });
    dev.settings.watchStats = true;
    played = dev.play("p2", 5 * M, { from: played });
    dev.close("p2", played);
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [900]);
  }));

  test("the line belongs to the viewer it started for", with_(async (dev) => {
    dev.open("p1", { viewer: "kid" });
    dev.close("p1", dev.play("p1", 10 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.viewer), ["kid"]);
  }));

  test("bad input makes nothing and breaks nothing", with_(async (dev) => {
    for (const bad of [undefined, null, {}, { playbackId: "x" }, { playbackId: "x", metaId: "tt1" }]) { dev.rec.diaryStart(bad); dev.rec.diaryProgress(bad); dev.rec.diaryClose(bad); }
    dev.open("p1", { name: undefined, videoId: undefined, season: "1", episode: null });
    dev.play("p1", 10 * M, { durationMs: NaN });
    dev.rec.diaryClose({ playbackId: "p1", playedMs: -5, timeMs: "x" });
    await dev.quiet();
    const [line] = await dev.lines();
    assert.deepEqual([line.seconds, line.name, "duration" in line, "season" in line], [600, "Film", false, false], "(its name from the title's details)");
  }));
});

describe("the page sleeps behind the player", () => {
  const NOTE = "dxbi.diaryTold";
  /** From now on nothing of the database comes back, as Android's WebView does it. Gives what wakes it up. */
  const sleeps = (dev) => {
    let wake;
    const awake = new Promise((r) => { wake = r; });
    for (const name of ["patchSession", "saveSession", "sessions", "meta", "get", "reclassify"]) {
      const real = dev.store[name];
      dev.store[name] = async (...about) => { await awake; return real(...about); };
    }
    return async () => { wake(); await dev.quiet(); };
  };
  const episode = (n) => ({ metaId: "tt2", type: "series", name: "Show", videoId: `tt2:1:${n}`, season: 1, episode: n });
  const said = async (dev) => (await dev.lines()).map((line) => [line.episode ?? line.name, line.seconds, line.finished, line.adult]);

  test("the app is closed in the middle of the film: the next start has all of it", with_(async (dev) => {
    dev.open("p1");
    const played = dev.play("p1", 5 * M);
    await dev.quiet();
    assert.equal(dev.local.get(NOTE), undefined, "nothing waits");
    sleeps(dev);
    dev.play("p1", 85 * M, { from: played });
    await dev.start();
    dev.clock += 20 * M;
    await dev.rec.closeStale();
    await dev.quiet();
    const [[, seconds, finished], ...more] = await said(dev);
    assert.deepEqual(more, []);
    assert.ok(seconds >= 5370 && seconds <= 5400, `${seconds} s: at most half a minute is gone`);
    assert.deepEqual([finished, dev.local.has(NOTE)], [false, false]);
  }));

  test("episodes that begin and end while it sleeps", with_(async (dev) => {
    dev.titles.set("tt2", { id: "tt2", type: "series", name: "Show" });
    sleeps(dev);
    for (const n of [1, 2]) {
      dev.open(`p${n}`, episode(n));
      dev.close(`p${n}`, dev.play(`p${n}`, 30 * M, { durationMs: 30 * M }), { durationMs: 30 * M, finished: true });
    }
    dev.open("p3", episode(3));
    dev.play("p3", 20 * M, { durationMs: 30 * M });
    const noted = JSON.parse(dev.local.get(NOTE)).told;
    assert.deepEqual(noted.map((one) => `${one.what} ${one.about.playbackId}`), ["start p1", "close p1", "start p2", "close p2", "start p3", "progress p3"], "one tick each");
    await dev.start();
    dev.clock += 20 * M;
    await dev.rec.closeStale();
    await dev.quiet();
    const lines = await said(dev);
    assert.deepEqual(lines.map(([n, , finished]) => [n, finished]), [[1, true], [2, true], [3, false]]);
    assert.deepEqual(lines.slice(0, 2).map(([, seconds]) => seconds), [1800, 1800]);
    assert.ok(lines[2][1] >= 1170, String(lines[2][1]));
    // The app was closed before it could clear the note: the same lines again, with the same time
    dev.local.set(NOTE, JSON.stringify({ account: "a", told: noted }));
    await dev.start();
    await dev.rec.closeStale();
    await dev.quiet();
    assert.deepEqual(await said(dev), lines);
  }));

  test("it wakes up: everything once, and no note", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 4 * M);
    await dev.quiet();
    const wake = sleeps(dev);
    played = dev.play("p1", 80 * M, { from: played });
    assert.ok(dev.local.has(NOTE));
    dev.close("p1", played, { finished: true });
    await wake();
    assert.deepEqual([await said(dev), dev.local.has(NOTE), await dev.entries()], [[["Film", 5040, true, "clean"]], false, []]);
  }));

  test("it wakes up and is closed before the note is gone: nothing counts twice", with_(async (dev) => {
    dev.titles.set("tt2", { id: "tt2", type: "series", name: "Show" });
    // An episode from before the sleep that broke off, and goes on while it sleeps; another one; a film that is still on
    dev.open("p1", episode(1));
    dev.close("p1", dev.play("p1", 6 * M), { retry: true });
    await dev.quiet();
    const wake = sleeps(dev), notes = [];
    const { setItem } = dev.host.localStorage();
    dev.host.localStorage = () => ({
      getItem: (key) => dev.local.get(key) ?? null, removeItem: (key) => { dev.local.delete(key); },
      setItem: (key, value) => { dev.clock += 3; setItem(key, value); notes.push(value); }, // (writing takes a moment)
    });
    dev.open("p2", episode(1));
    dev.close("p2", dev.play("p2", 20 * M), { finished: true });
    dev.open("p3", episode(2));
    dev.close("p3", dev.play("p3", 20 * M), { playedMs: undefined, retry: true });
    dev.open("p4");
    const played = dev.play("p4", 20 * M);
    await wake();
    dev.play("p4", M, { from: played });
    await dev.flush();
    const lines = await said(dev);
    assert.deepEqual(lines.map(([n, seconds]) => [n, seconds]), [[1, 1560], [2, 1200], ["Film", 1260]]);
    assert.equal(dev.local.has(NOTE), false);
    // Whichever of the notes the next page finds
    for (const kept of new Set(notes)) {
      dev.local.set(NOTE, kept);
      await dev.start();
      await dev.rec.closeStale();
      await dev.quiet();
      assert.deepEqual([await said(dev), dev.local.has(NOTE)], [lines, false]);
    }
    assert.equal((await dev.store.sessions()).filter(([, one]) => one.gone).length, 3, "p1, p2 and p3 were here");
    dev.clock += 25 * 60 * M;
    await dev.rec.closeStale();
    assert.deepEqual((await dev.store.sessions()).filter(([id, one]) => one.gone && id !== "p4"), [], "gone after a day");
  }));

  test("a close that doesn't say how much was played: the last tick does", with_(async (dev) => {
    sleeps(dev);
    dev.open("p1");
    dev.play("p1", 30 * M);
    dev.close("p1", undefined, { timeMs: 30 * M, retry: true });
    await dev.start();
    dev.clock += 20 * M;
    await dev.rec.closeStale();
    await dev.quiet();
    assert.deepEqual((await said(dev)).map((one) => one[1]), [1800]);
  }));

  test("awake again, the question about the addon gets its time", with_(async (dev) => {
    // The page's timer was due long ago, so it comes before the answer. The second one would be in time
    const real = globalThis.setTimeout;
    let asked, times = 0;
    globalThis.setTimeout = (fn, ms, ...rest) => (ms !== 5000 ? real(fn, ms, ...rest) : ++times === 1 ? real(fn, 1) : real(asked, 1, false));
    try {
      dev.host.adultAddons = () => new Promise((resolve) => { asked = resolve; });
      dev.open("p1", { from: ["https://addon.test"] });
      dev.close("p1", dev.play("p1", 10 * M));
      await dev.until("the line", async () => (await dev.lines()).length === 1);
      await dev.quiet();
    } finally { globalThis.setTimeout = real; }
    assert.deepEqual([(await dev.lines())[0].adult, times], ["clean", 2]);
  }));

  test("only the page was closed: the player goes on, in the same line", with_(async (dev) => {
    dev.open("p1");
    const played = dev.play("p1", 5 * M);
    await dev.quiet();
    sleeps(dev);
    dev.play("p1", 40 * M, { from: played });
    await dev.start();
    dev.play("p1", 10 * M, { at: 45 * M }); // (the new page counts from nothing)
    dev.close("p1", 10 * M, { timeMs: 55 * M });
    await dev.quiet();
    const [[, seconds], ...more] = await said(dev);
    assert.deepEqual(more, []);
    assert.ok(seconds >= 3270 && seconds <= 3300, `${seconds} s`);
  }));

  test("another account doesn't get it, and signing out takes it away", with_(async (dev) => {
    sleeps(dev);
    dev.open("p1");
    dev.play("p1", 40 * M);
    dev.signIn("b");
    await dev.start();
    await dev.rec.closeStale();
    assert.deepEqual(await dev.rows(), []);
    dev.rec.reset();
    assert.equal(dev.local.has(NOTE), false);
  }));

  test("an 18+ addon is asked again, and the old stats are kept as they were when it began", with_(async (dev) => {
    const cut = [];
    dev.host.adultAddons = async (urls) => urls[0] === "https://adult.test";
    dev.host.stats = () => ({ device: () => "phone", veraBefore: () => ({ tt1: { n: "Film", type: "movie", s: 5 } }), veraCutover: (...about) => cut.push(about) });
    sleeps(dev);
    dev.open("p1", { from: ["https://adult.test"] });
    dev.play("p1", 40 * M);
    await dev.start();
    dev.clock += 20 * M;
    await dev.rec.closeStale();
    await dev.quiet();
    assert.deepEqual((await said(dev)).map((one) => one[3]), ["adult"]);
    assert.deepEqual(cut[0], ["main", "2026-12-20", { tt1: { n: "Film", type: "movie", s: 5 } }]);
  }));
});

describe("one line over more than one playback", () => {
  test("a retry goes on in the same line, and the old playback has nothing to say any more", with_(async (dev) => {
    dev.open("p1");
    const played = dev.play("p1", 8 * M);
    dev.close("p1", played, { retry: true });
    await dev.quiet();
    assert.deepEqual([await dev.entries(), (await dev.lines()).length], [["p1"], 1]);
    dev.clock += 30 * S;
    dev.open("p2");
    await dev.quiet();
    assert.deepEqual(await dev.entries(), ["p2"]);
    dev.play("p1", 30 * M, { from: played });
    dev.clock -= 30 * M;
    dev.close("p2", dev.play("p2", 10 * M), { finished: true });
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.start, line.end, line.seconds, line.finished]), [[T, T + 18 * M + 30 * S, 1080, true]]);
    assert.deepEqual(await dev.entries(), []);
  }));

  test("two short tries make one line together", with_(async (dev) => {
    dev.open("p1");
    dev.close("p1", dev.play("p1", 3 * M), { retry: true });
    dev.open("p2");
    dev.close("p2", dev.play("p2", 3 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [360]);
  }));

  test("not after ten minutes, not another video, not another viewer, and not after a real close", with_(async (dev) => {
    const again = async (id, end, more) => {
      const before = (await dev.lines()).length;
      dev.open(id);
      dev.close(id, dev.play(id, 6 * M), end);
      await dev.quiet();
      dev.clock += more?.wait ?? M;
      dev.open(`${id}b`, more);
      dev.close(`${id}b`, dev.play(`${id}b`, 6 * M));
      await dev.quiet();
      dev.clock += 30 * M;
      return (await dev.lines()).length - before;
    };
    assert.equal(await again("a", { retry: true }), 1);
    assert.equal(await again("b", { retry: true }, { wait: 11 * M }), 2);
    assert.equal(await again("c", { retry: true }, { metaId: "tt2", videoId: "tt2" }), 2);
    assert.equal(await again("d", { retry: true }, { viewer: "kid" }), 2);
    assert.equal(await again("e", {}), 2);
  }));

  test("a playback that starts before the last one said goodbye takes its line over", with_(async (dev) => {
    dev.open("phone1");
    const played = dev.play("phone1", 8 * M);
    dev.open("tv1");
    dev.close("phone1", played, { retry: true });
    dev.close("tv1", dev.play("tv1", 8 * M));
    await dev.quiet();
    assert.deepEqual([(await dev.lines()).map((line) => line.seconds), await dev.entries()], [[960], []]);
  }));
});

describe("the app is killed", () => {
  test("what the player counted meanwhile is in the line when it comes back", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 8 * M);
    await dev.flush();
    dev.play("p1", 20 * S, { from: played }); // never saved
    await dev.start();
    dev.clock += 12 * M; // the player went on without the page
    dev.close("p1", 20 * M, { resumed: true, finished: true });
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.seconds, line.end, line.finished]), [[1200, dev.clock, true]]);
    assert.deepEqual(await dev.entries(), []);
  }));

  test("the page's own count starts again at nothing", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 8 * M);
    await dev.flush();
    await dev.start();
    dev.close("p1", dev.play("p1", 9 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [17 * 60]);
  }));

  test("the page's own count can be past the saved one by its first tick", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 6 * M);
    await dev.flush();
    await dev.start();
    dev.clock += 7 * M;
    dev.close("p1", 7 * M);
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [13 * 60]);
  }));

  test("a count that starts again without the page adds up too", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 6 * M);
    dev.close("p1", dev.play("p1", 2 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [8 * 60]);
  }));

  test("before the first tick: the start is kept", with_(async (dev) => {
    dev.open("p1");
    await dev.quiet();
    await dev.start();
    dev.close("p1", 30 * M, { resumed: true });
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.start, line.seconds]), [[T, 1800]]);
  }));

  test("one that never came back is closed at the next start, by its last tick", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 92 * M);
    await dev.flush();
    assert.equal((await dev.lines())[0].finished, false);
    await dev.start();
    dev.clock += 9 * M;
    await dev.rec.closeStale();
    assert.equal((await dev.lines())[0].finished, false, "it can still come back");
    dev.clock += 2 * M;
    await dev.rec.closeStale();
    assert.deepEqual((await dev.lines()).map((line) => [line.finished, line.seconds]), [[true, 92 * 60]]);
    const [was] = await dev.lines();
    await dev.rec.closeStale();
    assert.deepEqual((await dev.lines())[0], was, "once");
    assert.deepEqual(await dev.entries(), ["p1"]);
    dev.clock += DAY;
    await dev.rec.closeStale();
    assert.deepEqual([await dev.entries(), (await dev.lines()).length], [[], 1]);
  }));

  test("finished there is what veraFinished says without credits", with_(async (dev) => {
    for (const [i, at] of [10 * M, 89.9 * M, 90 * M, 99 * M].entries()) {
      dev.open(`p${i}`, { metaId: `tt${i + 5}`, videoId: `tt${i + 5}` });
      dev.play(`p${i}`, 6 * M, { at: at - 6 * M });
      await dev.flush();
      await dev.start();
      dev.clock += 11 * M;
      await dev.rec.closeStale();
      const line = (await dev.lines()).find((one) => one.titleId === `tt${i + 5}`);
      assert.equal(line.finished, veraFinished(at, 100 * M, false, null, null), `${at / M} min`);
    }
  }));

  test("a video paused for hours goes on in its line", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 30 * M);
    await dev.flush();
    dev.clock += 3 * 60 * M;
    await dev.start();
    await dev.rec.closeStale();
    dev.close("p1", dev.play("p1", 20 * M), { finished: true });
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.seconds, line.end]), [[3000, dev.clock]]);
  }));

  test("a playback after the restart takes the line over within ten minutes", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 8 * M);
    await dev.flush();
    await dev.start();
    dev.clock += 5 * M;
    await dev.rec.closeStale();
    dev.open("p2");
    dev.close("p2", dev.play("p2", 8 * M));
    await dev.quiet();
    assert.deepEqual([(await dev.lines()).map((line) => line.seconds), await dev.entries()], [[960], []]);
  }));

  test("between the line and its entry: it is still one line", with_(async (dev) => {
    dev.open("p1");
    dev.play("p1", 8 * M);
    await dev.quiet();
    const { saveSession } = dev.store;
    dev.store.saveSession = async () => false;
    await dev.flush();
    dev.store.saveSession = saveSession;
    await dev.start();
    dev.close("p1", 15 * M, { resumed: true });
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [900]);
  }));
});

describe("a line that is over while it plays", () => {
  test("deleted: a new one from there on, with only what is played since", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 10 * M);
    await dev.flush();
    await dev.store.remove("main", [`phone:${T}:tt1`]);
    await dev.flush();
    played = dev.play("p1", 5 * S, { from: played });
    await dev.flush(); // (finds out)
    const from = dev.clock;
    played = dev.play("p1", 4 * M, { from: played });
    await dev.flush();
    assert.deepEqual(await dev.lines(), [], "it too needs five minutes");
    played = dev.play("p1", 8 * M, { from: played });
    dev.close("p1", played, { finished: true });
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.start, line.seconds, line.finished, line.year]), [[from, 720, true, 1999]]);
    assert.deepEqual([(await dev.rows()).length, await dev.entries()], [2, []]);
  }));

  test("Delete all while it plays, also when the page restarts in between", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 10 * M);
    await dev.flush();
    dev.clock += 1;
    await dev.store.deleteAll("main");
    played = dev.play("p1", 10 * S, { from: played });
    await dev.flush();
    await dev.start();
    dev.close("p1", dev.play("p1", 6 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [360]);
  }));

  test("found 18+ by another lookup: what is played from there on is 18+ too", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 10 * M);
    await dev.flush();
    await dev.store.reclassify("main", `phone:${T}:tt1`, "adult");
    played = dev.play("p1", 10 * S, { from: played });
    await dev.flush();
    dev.close("p1", dev.play("p1", 10 * M, { from: played }));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.adult), ["adult", "adult"]);
  }));

  test("one that isn't in the store any more is over, however it went", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 6 * M);
    const again = [], { patchSession } = dev.store;
    dev.store.patchSession = (viewer, raw, fields, how) => { again.push(how.again); return patchSession(viewer, raw, fields, how); };
    await dev.flush();
    played = dev.play("p1", M, { from: played });
    await dev.flush();
    assert.deepEqual([again[0], again.at(-1)], [false, true]);
  }));

  test("found out by its close: nothing starts", with_(async (dev) => {
    for (const retry of [false, true]) {
      dev.open(`p${retry}`);
      let played = dev.play(`p${retry}`, 10 * M);
      await dev.flush();
      const [{ rawId }] = await dev.lines();
      await dev.store.remove("main", [rawId]);
      played = dev.play(`p${retry}`, 20 * S, { from: played }); // (less than the time between two saves)
      dev.close(`p${retry}`, played, { retry });
      await dev.quiet();
      assert.deepEqual([await dev.lines(), await dev.entries()], [[], []]);
      dev.clock += 20 * M;
    }
  }));
});

describe("what isn't clean", () => {
  test("a title marked 18+ never becomes a clean line", with_(async (dev) => {
    dev.open("p1", { veraAdult: true });
    dev.close("p1", dev.play("p1", 10 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, C.wireLine(line)]), [["adult", null]]);
    // Its details say nothing of it: the mark stays
    assert.deepEqual(dev.lookups, ["record tt1"]);
  }));

  test("nor when its details come first and don't say so", with_(async (dev) => {
    dev.open("p1", { veraAdult: true });
    const played = dev.play("p1", 6 * M);
    await dev.quiet();
    dev.close("p1", played);
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.adult), ["adult"]);
  }));

  const stub = { streamMarked: undefined, streamStub: "Film 1999 1080p" };
  test("without the title's details the line waits, then it is clean", with_(async (dev) => {
    let answered;
    dev.answer = new Promise((resolve) => { answered = resolve; });
    dev.open("p1", stub);
    let played = dev.play("p1", 10 * M);
    await dev.flush();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.classPending, line.streamStubs]), [["legacy", true, [{ text: "Film 1999 1080p" }]]]);
    answered();
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.classPending, line.streamStubs, line.year]), [["clean", undefined, undefined, 1999]]);
    played = dev.play("p1", M, { from: played });
    dev.close("p1", played);
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.seconds]), [["clean", 660]]);
  }));

  test("details that come after the close still reach the line", with_(async (dev) => {
    let answered;
    dev.answer = new Promise((resolve) => { answered = resolve; });
    dev.open("p1", stub);
    dev.close("p1", dev.play("p1", 10 * M));
    await dev.quiet();
    assert.deepEqual(await dev.entries(), []);
    answered();
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.classPending, line.year, line.seconds]), [["clean", undefined, 1999, 600]]);
  }));

  test("one marked stream marks the line, whichever try it was", with_(async (dev) => {
    dev.open("p1", { ...stub, streamStub: "Film XXX 1080p porn" });
    dev.close("p1", dev.play("p1", 3 * M), { retry: true });
    dev.open("p2", stub);
    dev.close("p2", dev.play("p2", 7 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.classPending, line.seconds]), [["adult", undefined, 600]]);
  }));

  test("a name that was cut and shows no marker: legacy for good", with_(async (dev) => {
    dev.open("p1", { ...stub, streamStubCut: true });
    dev.close("p1", dev.play("p1", 10 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.classPending]), [["legacy", undefined]]);
    // A long one is cut here
    dev.clock += DAY;
    dev.open("p2", { ...stub, streamStub: "x".repeat(400) });
    dev.close("p2", dev.play("p2", 10 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.classPending]), [["legacy", undefined], ["legacy", undefined]]);
  }));

  test("more streams than are kept: the last one counts as cut", with_(async (dev) => {
    dev.titles.clear();
    for (let i = 0; i < 12; i++) {
      dev.open(`p${i}`, { ...stub, streamStub: `Film ${i}` });
      dev.close(`p${i}`, dev.play(`p${i}`, M), { retry: i < 11 });
    }
    await dev.quiet();
    const [line] = await dev.lines();
    assert.deepEqual([line.streamStubs.length, line.streamStubs.map((one) => !!one.cut).lastIndexOf(true), line.streamStubs.filter((one) => one.cut).length], [10, 9, 1]);
  }));

  test("the same stream twice is one", with_(async (dev) => {
    dev.titles.clear();
    dev.open("p1", stub);
    dev.close("p1", dev.play("p1", 3 * M), { retry: true });
    dev.open("p2", stub);
    dev.close("p2", dev.play("p2", 3 * M));
    await dev.quiet();
    assert.equal((await dev.lines())[0].streamStubs.length, 1);
  }));

  test("told again, and judged this time: what was kept of its name isn't needed any more", with_(async (dev) => {
    dev.open("p1", { ...stub, streamStub: "xxx", streamStubCut: true });
    dev.open("p1");
    dev.close("p1", dev.play("p1", 10 * M));
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.streamStubs]), [["clean", undefined]]);
  }));

  test("marked after it was saved as clean: that line leaves the server, its time stays here", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 10 * M);
    await dev.flush();
    assert.equal((await dev.lines())[0].adult, "clean");
    dev.close("p1", played, { streamMarked: true, retry: true });
    await dev.quiet();
    const rows = await dev.rows(), dead = rows.find((row) => C.isTombstone(row));
    assert.equal(C.wireLine(dead).deletedAt > 0, true);
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, line.seconds, line.rawId]), [["adult", 600, `again-phone:${T}:tt1`]]);
    // It goes on: a line of its own, adult too
    dev.open("p2");
    await dev.quiet();
    played = dev.play("p2", 6 * S);
    await dev.flush();
    played = dev.play("p2", 8 * M, { from: played });
    dev.close("p2", played);
    await dev.quiet();
    assert.deepEqual((await dev.lines()).map((line) => line.adult), ["adult", "adult"]);
    assert.ok((await dev.rows()).every((row) => !C.wireLine(row)?.titleId), "nothing of it is sent");
  }));

  test("killed before that was done: the next start does it", with_(async (dev) => {
    dev.open("p1");
    const played = dev.play("p1", 10 * M);
    await dev.flush();
    const { reclassify } = dev.store;
    dev.store.reclassify = async () => false;
    dev.close("p1", played, { streamMarked: true, retry: true });
    await dev.quiet();
    dev.store.reclassify = reclassify;
    assert.deepEqual((await dev.lines()).map((line) => [line.adult, C.wireLine(line)]), [["legacy", null]], "it stays here meanwhile");
    await dev.start();
    dev.clock += 11 * M;
    await dev.rec.closeStale();
    assert.deepEqual((await dev.lines()).map((line) => line.adult), ["adult"]);
  }));

  test("lines from before that wait for their titles, a few at each start", with_(async (dev) => {
    dev.titles.clear();
    for (let i = 0; i < 5; i++) {
      dev.open(`p${i}`, { ...stub, metaId: `tt${i + 1}`, videoId: `tt${i + 1}`, ...(i === 1 && { streamStub: "Film XXX porn" }) });
      dev.close(`p${i}`, dev.play(`p${i}`, 10 * M));
      await dev.quiet();
    }
    for (let i = 0; i < 5; i++) dev.titles.set(`tt${i + 1}`, { ...FILM, id: `tt${i + 1}` });
    await dev.start();
    dev.lookups = [];
    dev.budget = 2;
    const waiting = async () => (await dev.lines()).filter((line) => line.classPending).length;
    await dev.rec.closeStale();
    await dev.until("two of them", async () => await waiting() === 3);
    assert.equal(dev.lookups.length, 2);
    dev.budget = 20;
    // One of them is playing: that one isn't touched
    dev.titles.delete("tt5");
    dev.open("q", { ...stub, metaId: "tt5", videoId: "tt5" });
    dev.play("q", 10 * M);
    await dev.flush();
    dev.titles.set("tt5", { ...FILM, id: "tt5" });
    await dev.rec.closeStale();
    await dev.until("the others", async () => await waiting() === 1);
    const lines = await dev.lines();
    assert.deepEqual(lines.map((line) => line.adult), ["clean", "adult", "clean", "clean", "clean", "legacy"]);
  }));
});

describe("when saving fails", () => {
  test("nothing is lost, open or closed", with_(async (dev) => {
    dev.broken = true;
    dev.open("p1");
    const { patchSession } = dev.store;
    dev.store.patchSession = async () => "refused";
    let played = dev.play("p1", 10 * M);
    await dev.flush();
    played = dev.play("p1", 10 * M, { from: played });
    await dev.flush();
    dev.store.patchSession = patchSession;
    await dev.flush();
    assert.deepEqual((await dev.lines()).map((line) => line.seconds), [1200], "without another tick");
    await dev.store.remove("main", [`phone:${T}:tt1`]);
    dev.store.patchSession = async () => "refused";
    dev.close("p1", played, { finished: true });
    dev.play("p1", 5 * M, { from: played }); // (closed is closed)
    await dev.flush();
    assert.deepEqual([await dev.lines(), await dev.entries()], [[], ["p1"]]);
    dev.open("p2", { metaId: "tt2", videoId: "tt2" });
    played = dev.play("p2", 20 * M);
    dev.close("p2", played, { finished: true });
    dev.play("p2", 5 * M, { from: played });
    await dev.flush();
    dev.store.patchSession = patchSession;
    await dev.flush();
    assert.deepEqual([(await dev.lines()).map((line) => [line.seconds, line.finished]), await dev.entries()], [[[1200, true]], []]);
  }));

  test("a closed one that was never saved goes at the next start", with_(async (dev) => {
    dev.open("p1");
    const played = dev.play("p1", 10 * M);
    dev.store.patchSession = async () => "refused";
    dev.close("p1", played, { finished: true });
    await dev.quiet();
    await dev.start();
    dev.clock += 11 * M;
    await dev.rec.closeStale();
    assert.deepEqual([(await dev.lines()).map((line) => [line.seconds, line.finished]), await dev.entries()], [[[600, true]], []]);
  }));

  test("no IndexedDB at all", with_(async (dev) => {
    dev.broken = true;
    dev.without();
    dev.open("p1");
    dev.play("p1", 10 * M);
    dev.rec.flush();
    dev.close("p1", 10 * M);
    await dev.rec.closeStale();
    await dev.quiet();
  }));

  test("Delete all: what is kept of closed ones goes too, and what plays goes on in a new line", with_(async (dev) => {
    dev.titles.set("tt2", { id: "tt2", type: "movie", name: "Other", genres: ["Drama"] });
    dev.open("a", { metaId: "tt2", videoId: "tt2", name: "Other" });
    dev.play("a", 6 * M);
    dev.close("a", 6 * M, { retry: true });
    dev.open("k", { viewer: "kid" });
    dev.play("k", 6 * M);
    dev.close("k", 6 * M, { retry: true });
    dev.open("b");
    dev.play("b", 7 * M);
    await dev.quiet();
    await dev.store.deleteAll("main");
    dev.rec.deleted(["main"]);
    await dev.quiet();
    assert.deepEqual((await dev.entries()).sort(), ["b", "k"]);
    const at = dev.clock;
    dev.play("b", 8 * M, { from: 7 * M });
    dev.close("b", 15 * M);
    await dev.quiet();
    const lines = await dev.lines();
    assert.deepEqual(lines.map((row) => [row.viewer, row.titleId, row.start - T, row.seconds]).sort(), [
      ["kid", "tt1", 6 * M, 360], ["main", "tt1", at + 1 - T, 480]].sort());
  }));

  test("a title's lookup that was on its way doesn't bring it back", () => app(async (dev) => {
    let answer;
    dev.answer = new Promise((resolve) => { answer = resolve; });
    dev.open("p1");
    dev.close("p1", dev.play("p1", 10 * M), { retry: true });
    await dev.quiet();
    assert.deepEqual([dev.lookups, await dev.entries()], [["record tt1"], ["p1"]]);
    await dev.store.deleteAll("main");
    await dev.rec.deleted(["main"]);
    const real = dev.store.patchSession;
    dev.store.patchSession = async () => "refused";
    answer();
    await dev.quiet();
    dev.store.patchSession = real;
    assert.deepEqual(await dev.entries(), []);
  }));

  test("Delete all on another device: only what began before it", with_(async (dev) => {
    for (const [id, titleId] of [["a", "tt2"], ["b", "tt3"]]) {
      dev.open(id, { metaId: titleId, videoId: titleId });
      dev.play(id, 6 * M);
      dev.close(id, 6 * M, { retry: true });
    }
    await dev.quiet();
    dev.rec.deleted(["main"], T + 5 * M);
    await dev.quiet();
    assert.deepEqual(await dev.entries(), ["b"]);
  }));

  test("another account: what played belongs to the one that left", with_(async (dev) => {
    dev.open("p1");
    let played = dev.play("p1", 4 * M);
    await dev.quiet();
    dev.open("p2", { metaId: "tt2", videoId: "tt2" }); // (told, and not done yet)
    dev.rec.reset();
    dev.store.reset();
    dev.signIn("b");
    played = dev.play("p1", 10 * M, { from: played });
    dev.close("p1", played);
    await dev.flush();
    assert.deepEqual([await dev.lines(), await dev.entries()], [[], []]);
  }));
});

test("whatever happens, the lines have the time that was played", async () => {
  for (let run = FIRST; run < FIRST + RUNS; run++) {
    let seed = run * 7919 + 13;
    const rnd = () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n) => Math.floor(rnd() * n), log = [];
    await app(async (dev) => {
      let total = 0, id = 0, now = null;
      const begin = () => { id++; now = { id: `p${id}`, page: 0, native: 0 }; dev.open(now.id); };
      const end = async (how) => {
        const resumed = now.fresh;
        dev.close(now.id, resumed ? now.native : now.page, { ...how, ...(resumed && { resumed }) });
        now = null;
      };
      begin();
      for (let step = 0; step < 25; step++) {
        const what = rnd();
        if (!now) begin();
        if (what < 0.5) {
          const ms = (1 + int(240)) * 5 * S;
          log.push(`play ${ms / S}`);
          if (now.fresh) { dev.clock += ms; now.native += ms; } // the player goes on, nobody ticks
          else { dev.play(now.id, ms, { from: now.page }); now.page += ms; now.native += ms; }
          total += ms / S;
        } else if (what < 0.65) { log.push("flush"); await dev.flush(); } else if (what < 0.75) {
          log.push("killed");
          await dev.quiet();
          await dev.start();
          // Android tells the page the whole count at the end; or the page counts on by itself
          now.fresh = true;
        } else if (what < 0.85) { log.push("retry"); await end({ retry: true }); dev.clock += int(5 * M); } else if (what < 0.92) {
          log.push("closed");
          await end({});
          await dev.quiet();
          dev.clock += 11 * M;
          const lines = await dev.lines(), sum = lines.reduce((all, line) => all + line.seconds, 0);
          assert.ok(total - sum < 300 && total >= sum, `run ${run}: ${sum} of ${total} s\n${log.join("\n")}`);
          total = sum; // (under five minutes there is no line)
        } else { log.push("pause"); dev.clock += int(8 * M); await dev.rec.closeStale(); }
      }
      if (now) await end({});
      await dev.quiet();
      await dev.start();
      dev.clock += 11 * M; // (a retry that nothing came after)
      await dev.rec.closeStale();
      const lines = await dev.lines(), sum = lines.reduce((all, line) => all + line.seconds, 0);
      assert.ok(total - sum < 300 && total >= sum, `run ${run}: ${sum} of ${total} s\n${log.join("\n")}`);
      assert.ok(lines.every((line) => line.end - line.start >= line.seconds * 1000 - 500), `run ${run}: longer than it took`);
      assert.deepEqual(await dev.entries(), [], `run ${run}\n${log.join("\n")}`);
    });
  }
});
