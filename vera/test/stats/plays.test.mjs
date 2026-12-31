// What plays, for the diary: a start as the players tell it, the video in the page itself on Windows (vera/stats/legacy.js
// next to vera/stats/plays.js, as the plugin has them), and Delete all, which takes the old stats along.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, test } from "node:test";
import { veraAdultAddons } from "../../core/adult-safety.js";
import { veraAdultMarkers, veraStreamAdultMarked } from "../../picker/normalize.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { repoRoot } from "../repo.mjs";
import { diaryApp, testClock } from "./diary-app.mjs";

const DEVICE = "aaaaaaaaaa";
const S = 1000, M = 60 * S;
const source = readFileSync(join(repoRoot, "vera/stats/legacy.js"), "utf8").replace(/\r\n/g, "\n");
const SHOW = {
  id: "tt99999910", type: "series", name: "Quiet Harbour",
  videos: [{ id: "tt99999910:1:1", season: 1, episode: 1 }, { id: "tt99999910:1:2", season: 1, episode: 2 }, { id: "special", season: 0, episode: 3 }],
};
const selected = (videoId, { stream = { name: "1080p" }, type = "series", id = SHOW.id } = {}) => ({
  stream, streamRequest: { path: { type, id: videoId } }, metaRequest: { path: { type, id } },
});

describe("a start", () => {
  const session = (play) => { const app = diaryApp(); let got = null; app.parts.recorder = { diaryStart(one) { got = one; } }; app.dx.diaryStart(play); return got; };

  test("an episode by the title's own list, else by its id", () => {
    const pick = (s) => [s.metaId, s.type, s.name, s.videoId, s.season, s.episode, s.veraAdult, s.streamMarked, s.streamStub];
    const play = { playbackId: "p", viewer: "v1", selected: selected("special"), meta: SHOW };
    assert.deepEqual(pick(session(play)), [SHOW.id, "series", "Quiet Harbour", "special", 0, 3, undefined, false, undefined]);
    assert.deepEqual(pick(session({ ...play, selected: selected("tt99999910:2:14"), meta: null })), [SHOW.id, "series", "", "tt99999910:2:14", 2, 14, undefined, false, undefined]);
  });

  test("the details of another title count as none", () => {
    const s = session({ playbackId: "p", viewer: "v1", selected: selected("tt99999910:1:2", { stream: { name: "4K", title: "a", behaviorHints: { filename: "XXX.mkv" } } }), meta: { ...SHOW, id: "tt99999911", name: "Other" } });
    assert.deepEqual([s.name, s.season, s.episode, s.streamStub], ["", 1, 2, "xxx"], "and only the marker is kept");
  });

  test("what can't be a line isn't told", () => {
    for (const play of [undefined, {}, { playbackId: "p", viewer: "v1", selected: null, meta: SHOW }]) assert.equal(session(play), null);
  });
});

describe("18+: never clean before it is known", () => {
  const FILM = { id: "tt99999901", type: "movie", name: "Quiet Harbour", releaseInfo: "2001", genres: ["Drama"] };
  const play = async (t, { stream = { name: "1080p" }, state = null, base = "https://streams.test/manifest.json", titles = { [FILM.id]: FILM }, ...more } = {}) => {
    const clock = testClock(t), app = diaryApp({ titles, ...more });
    const picked = selected(FILM.id, { stream, type: "movie", id: FILM.id });
    app.dx.diaryStart({ playbackId: "p", viewer: "v1", selected: { ...picked, streamRequest: { ...picked.streamRequest, base } }, meta: state });
    for (let i = 1; i <= 80; i++) { clock.pass(5 * S); app.dx.diaryProgress({ playbackId: "p", timeMs: i * 5 * S, durationMs: 60 * M, playedMs: i * 5 * S }); }
    app.dx.diaryClose({ playbackId: "p", timeMs: 400 * S, durationMs: 60 * M, playedMs: 400 * S, finished: false });
    const [line] = await app.lines();
    t.mock.restoreAll();
    return [line.adult, (await app.store.waiting(10)).length];
  };

  test("nobody knows which addon gave it: the line stays here", async (t) => {
    assert.deepEqual([await play(t), await play(t, { base: null })], [["clean", 1], ["legacy", 0]]);
  });

  test("a marker anywhere in the stream, and its title's details came later", async (t) => {
    for (const stream of [
      { name: "1080p", description: "Quiet Harbour", title: "Quiet.Harbour.XXX.1080p" },
      { name: "1080p", url: "https://files.test/Quiet%20Harbour%20XXX/a.mkv?token=1" },
      { name: "1080p", adult: true },
      { name: "1080p", behaviorHints: { adult: true } },
      { name: "1080p", description: `${"Quiet Harbour ".repeat(40)}XXX` },
    ]) assert.notEqual((await play(t, { stream }))[0], "clean", JSON.stringify(stream).slice(0, 80));
    assert.deepEqual(await play(t), ["clean", 1]);
  });

  test("a marker split over lines or folders, next to a word of the title's own", async (t) => {
    const own = { id: FILM.id, type: "movie", name: "Stepmom", releaseInfo: "1998", genres: ["Drama"] }, titles = { [FILM.id]: own };
    for (const more of [
      { url: "https://files.test/only/fans/video.mkv" }, { description: "only\nfans" }, { url: "https://files.test/x/x/x/film.mkv" },
      { title: "gets\nbanged" }, { description: "fans\nstepmom only\nfans" }, { url: "https://files.test/Stepmom/VR180/film.mkv" },
    ]) assert.equal((await play(t, { stream: { name: "Stepmom 1080p", ...more }, titles }))[0], "adult", JSON.stringify(more));
    assert.deepEqual(await play(t, { stream: { name: "Stepmom.1998.1080p", url: "https://files.test/Stepmom/a.mkv" }, titles }), ["clean", 1]);
  });

  test("the markers that are kept say of every title what the stream says", () => {
    const words = ["only", "fans", "x", "xxx", "porn", "stepmom", "stepsis", "gets", "banged", "by", "vr180", "180", "lr", "quiet", "1080p", "4k", "2001"];
    const gaps = ["\n", "/", " ", ".", "", "-"], titles = [null, { name: "Stepmom" }, { name: "xXx" }, { name: "Only Fans" }, { name: "Quiet" }, { name: "VR 180" }, { name: "Quiet", adult: true }];
    let n = 7, marked = 0;
    const pick = (list) => list[(n = (n * 1103515245 + 12345) % 2147483648) % 65536 % list.length];
    for (let i = 0; i < 4000; i++) {
      const text = Array.from({ length: 2 + i % 6 }, () => pick(words) + pick(gaps)).join("");
      const stream = i % 2 ? { title: text } : { name: "1080p", url: `https://files.test/${text.replaceAll("\n", "%0A")}/film.mkv` };
      const kept = { title: veraAdultMarkers(stream).join("\n") };
      for (const title of titles) assert.equal(veraStreamAdultMarked(kept, title), veraStreamAdultMarked(stream, title), JSON.stringify([stream, kept, title]));
      marked += veraStreamAdultMarked(stream, null);
    }
    assert.ok(marked > 1000 && marked < 3900, `${marked} of them had one`);
  });

  test("whether an address is an 18+ addon's", () => {
    const addons = [{ transportUrl: "a", manifest: {} }, { transportUrl: "b", manifest: { behaviorHints: { adult: true } } }, { transportUrl: "c" }];
    const said = [["a"], ["a", "c"], ["a", "b"], ["b", "gone"], ["a", "gone"]].map((urls) => veraAdultAddons(addons, urls));
    assert.deepEqual(said, [false, false, true, true, null]);
    assert.deepEqual([veraAdultAddons([], ["a"]), veraAdultAddons(undefined, ["a"])], [null, null]);
  });

  test("nobody is asked while Watch stats is off, and an answer that fails is no answer", async (t) => {
    let asked = 0;
    const adultAddons = async () => { asked++; throw new Error("not ready"); };
    assert.deepEqual(await play(t, { state: FILM, adultAddonsHost: adultAddons }), ["legacy", 0]);
    assert.equal(asked, 1);
    const off = diaryApp({ settings: () => ({ watchStats: false }), adultAddonsHost: adultAddons });
    off.dx.diaryStart({ playbackId: "p", viewer: "v1", selected: selected(FILM.id, { stream: { name: "1080p" }, type: "movie", id: FILM.id }), meta: FILM });
    await off.quiet();
    assert.equal(asked, 1);
  });

  test("what Stremio's own details leave out", async (t) => {
    const state = { ...FILM };
    assert.deepEqual(await play(t, { state }), ["clean", 1]);
    assert.equal((await play(t, { state, titles: { [FILM.id]: { ...FILM, adult: true } } }))[0], "adult");
    assert.deepEqual(await play(t, { state, titles: {} }), ["legacy", 0], "no addon answers: it waits");
  });

  test("from an 18+ addon, or one that nobody can say it of", async (t) => {
    const base = "https://adult.test/manifest.json";
    assert.equal((await play(t, { base, adultAddons: [base], state: FILM }))[0], "adult");
    assert.deepEqual(await play(t, { adultAddons: null }), ["legacy", 0]);
  });
});

/** The plugin's stats and the diary in one window. player: what Stremio's core says of the player. */
function windowsApp(t, { target = "desktop" } = {}) {
  const clock = testClock(t), app = diaryApp(), page = { hash: "#/board", state: null, video: null, now: 0 };
  const data = { statsDevice: { t: 1, v: DEVICE } };
  const ctx = {
    settings: { watchStats: true }, __VERA_TARGET__: target, console, Promise, JSON, Math, Object, Number, String, Array, Uint8Array, crypto: globalThis.crypto,
    Date, setTimeout, clearTimeout, store: { data, get: (k, none) => (data[k]?.v !== undefined && data[k].v !== null ? data[k].v : none), set: (k, v) => { data[k] = { t: Date.now(), v }; } },
    viewers: { key: (name) => `${name}:${app.viewer.id}`, current: () => app.viewer, list: () => ({ list: [app.viewer] }) },
    accountSession: { onAccountSwitch() {} }, dayKey: (d) => new Date(d || Date.now()).toISOString().slice(0, 10), deviceClock: { wall: (d) => ({ h: d.getHours() }) },
    location: page, document: { querySelector: () => page.video }, performance: { now: () => page.now }, TextEncoder,
    currentRoute: () => (page.hash.startsWith("#/player") ? "player" : "board"), core: () => ({ getState: async () => page.state }),
    veraStats: { pageVideo: (what, ...about) => { app.told.push(["page", what]); app.plays[what](...about); }, flushDiary: () => { app.told.push(["flush"]); app.recorder.flush(); } },
  };
  const stats = vm.runInNewContext(`${source}\nstats`, ctx);
  app.host.stats = () => stats;
  stats.load();
  const it = {
    app, stats, data, page,
    async open(videoId, { meta = SHOW, video, hashFor = videoId, ...more } = {}) {
      const listeners = {};
      page.hash = `#/player/s/a/b/series/${SHOW.id}/${encodeURIComponent(hashFor)}`;
      page.state = { selected: selected(videoId, more), metaItem: meta ? { type: "Ready", content: meta } : { type: "Loading" } };
      page.video = video || {
        listeners, readyState: 4, paused: false, seeking: false, currentTime: 0, duration: 3600,
        addEventListener: (type, fn) => { (listeners[type] ||= new Set()).add(fn); }, removeEventListener: (type, fn) => { listeners[type]?.delete(fn); },
        tell: (type) => { for (const fn of [...(listeners[type] || [])]) fn({ type }); },
      };
      stats.ensure();
      await new Promise((r) => setTimeout(r, 5));
      return page.video;
    },
    /** Four reports a second, as a <video> gives them. */
    plays(video, ms) {
      for (let done = 0; done < ms; done += 250) {
        clock.pass(250);
        page.now += 250;
        video.currentTime += 0.25;
        video.tell("timeupdate");
      }
    },
    close() { page.hash = "#/board"; page.video = null; stats.ensure(); },
    pass: (ms) => { clock.pass(ms); page.now += ms; },
  };
  return it;
}

describe("a video in the page, on Windows", () => {
  test("an episode to its end, and the next one in the same player", async (t) => {
    const w = windowsApp(t);
    const video = await w.open("tt99999910:1:1");
    w.plays(video, 20 * M);
    video.tell("ended");
    video.currentTime = 0;
    // (Stremio's state still has the first one when the address already is the second's)
    await w.open("tt99999910:1:1", { video, hashFor: "tt99999910:1:2" });
    w.plays(video, 10 * S);
    w.page.state = { selected: selected("tt99999910:1:2"), metaItem: { type: "Ready", content: SHOW } };
    await new Promise((r) => setTimeout(r, 600));
    w.plays(video, 10 * M);
    w.close();
    const lines = await w.app.lines();
    assert.deepEqual(lines.map((line) => [line.season, line.episode, line.finished, line.name]), [[1, 1, true, "Quiet Harbour"], [1, 2, false, "Quiet Harbour"]]);
    assert.ok(Math.abs(lines[0].seconds - 1200) <= 1 && Math.abs(lines[1].seconds - 610) <= 1, `${lines[0].seconds} and ${lines[1].seconds}`);
    // The old stats count the same
    assert.ok(Math.abs(Object.values(w.stats.data.days).reduce((a, b) => a + b, 0) - 1810) < 3);
  });

  test("paused, skipped or stuck counts for nothing", async (t) => {
    const w = windowsApp(t), video = await w.open("tt99999910:1:1");
    w.plays(video, 6 * M);
    video.tell("pause");
    video.paused = true;
    w.pass(30 * M);
    video.paused = false;
    video.tell("seeking");
    video.currentTime = 3000;
    video.readyState = 2;
    for (let i = 0; i < 100; i++) { w.pass(250); video.tell("timeupdate"); }
    video.readyState = 4;
    w.plays(video, 2 * M);
    w.close();
    const [line] = await w.app.lines();
    assert.ok(Math.abs(line.seconds - 480) <= 2, `${line.seconds} s`);
    assert.equal(line.finished, false, "at 3120 of 3600 s");
  });

  test("the same episode opened again soon after goes on in its line", async (t) => {
    const w = windowsApp(t);
    w.plays(await w.open("tt99999910:1:1"), 6 * M);
    w.close();
    w.pass(3 * M);
    w.plays(await w.open("tt99999910:1:1"), 6 * M);
    w.close();
    assert.deepEqual((await w.app.lines()).map((line) => line.seconds), [720]);
  });

  test("another profile's time isn't this one's", async (t) => {
    const w = windowsApp(t), video = await w.open("tt99999910:1:1");
    w.plays(video, 6 * M);
    w.app.viewer.id = "v2";
    w.plays(video, 6 * M);
    video.tell("ended");
    w.close();
    assert.deepEqual([(await w.app.lines("v1")).map((line) => [line.seconds, line.finished]), await w.app.lines("v2")], [[[360, false]], []]);
  });

  test("saved with every flush, also one that has nothing of the old stats", async (t) => {
    const w = windowsApp(t), video = await w.open("tt99999910:1:1");
    w.plays(video, 6 * M);
    w.stats.unsaved = 0;
    w.app.told.length = 0;
    w.stats.flush();
    assert.deepEqual(w.app.told[0], ["flush"]);
    assert.equal((await w.app.lines()).length, 1);
  });

  test("a phone and a TV have their players tell it, not the page", async (t) => {
    for (const target of ["mobile", "tv"]) {
      const w = windowsApp(t, { target });
      w.plays(await w.open("tt99999910:1:1"), M);
      w.close();
      assert.deepEqual(w.app.told.filter(([one]) => one === "page"), [], target);
      t.mock.restoreAll();
    }
  });
});

describe("the first line of the diary: the old stats keep what was before it", () => {
  const title = (s, n = "Film") => ({ n, type: "movie", s, y: { 2026: s }, last: 5 });
  const before = () => ({ v: 1, since: 5, days: { "2026-12-01": 9000 }, hours: {}, titles: { tt1: title(4000), tt2: title(500) }, genres: {} });

  test("frozen once, as it was when the line began, and shared", (t) => {
    const w = windowsApp(t), { stats, data } = w;
    data["stats:v1"] = { t: 5, v: before() };
    stats.load();
    stats.data.titles.tt3 = title(302, "New");
    const then = stats.veraBefore("v1");
    stats.data.titles.tt1.s += 300;
    stats.data.titles.tt4 = title(900, "Played before the first save");
    stats.veraCutover("v1", "2026-12-20", then);
    const old = { day: "2026-12-20", titles: { tt1: { n: "Film", type: "movie", s: 4000 }, tt2: { n: "Film", type: "movie", s: 500 }, tt3: { n: "New", type: "movie", s: 302 } } };
    assert.equal(stats.veraBefore("v1"), null, "nobody asks again");
    const plain = (value) => JSON.parse(JSON.stringify(value));
    assert.deepEqual(plain(data["stats:v1"].v.old), old);
    assert.deepEqual(plain(data[`statsShare:v1_${DEVICE}`].v.old), { ...old, titles: { tt1: { s: 4000 }, tt2: { s: 500 }, tt3: { s: 302 } } }, "their names are in the list next to it");
    stats.data.titles.tt1.s += 5000;
    stats.veraCutover("v1", "2026-12-25", { tt1: { n: "Film", type: "movie", s: 9000 } });
    stats.unsaved = 5000;
    stats.flush();
    assert.deepEqual([plain(data["stats:v1"].v.old), data["stats:v1"].v.titles.tt1.s], [old, 9300], "it never moves, and today's page counts on");
  });

  test("what this device and the viewer's others have, for the page", (t) => {
    const w = windowsApp(t), { stats, data } = w, copy = (since) => ({ v: 1, since, days: {}, titles: {} });
    stats.load();
    stats.data.days["2026-12-30"] = 90; // (still in memory)
    Object.assign(data, { "stats:v2": { t: 1, v: copy(2) }, "statsShare:v1_tv": { t: 1, v: copy(3) }, [`statsShare:v1_${DEVICE}`]: { t: 1, v: copy(4) }, "statsShare:v1_b_tv": { t: 1, v: copy(5) }, "statsShare:v2_tv": { t: 1, v: { v: 9 } } });
    assert.deepEqual(Array.from(stats.veraOld("v1"), (one) => one.days["2026-12-30"] || one.since), [90, 3]);
    assert.deepEqual([Array.from(stats.veraOld("v2"), (one) => one.since), stats.veraOld("v3").length], [[2], 0]);
  });

  test("of someone who isn't watching now, of someone new, and again after a Delete all", (t) => {
    const w = windowsApp(t), { stats, data } = w;
    data["stats:v2"] = { t: 5, v: before() };
    stats.load();
    stats.veraCutover("v2", "2026-12-20", stats.veraBefore("v2"));
    assert.deepEqual(Object.keys(data["stats:v2"].v.old.titles), ["tt1", "tt2"]);
    assert.equal(data["stats:v2"].v.titles.tt2.s, 500);
    stats.veraCutover("v1", "2026-12-20", stats.veraBefore("v1"));
    assert.deepEqual([JSON.stringify(stats.data.old), !!data[`statsShare:v1_${DEVICE}`]], ['{"day":"2026-12-20","titles":{}}', false], "nothing to share yet");
    stats.veraForget("v1", { everywhere: true });
    assert.equal(stats.data.old, undefined);
    stats.veraCutover("v1", "2026-12-22", null);
    assert.equal(stats.data.old.day, "2026-12-22");
  });

  test("a long list still fits in what the sync service takes", (t) => {
    const w = windowsApp(t), { stats, data } = w, many = before();
    for (let i = 0; i < 400; i++) many.titles[`tt${1000 + i}`] = { ...title(1000 + i, "\u6620".repeat(80)), p: "p".repeat(300) };
    data["stats:v1"] = { t: 5, v: many };
    stats.load();
    stats.share(stats.data, true, "v1");
    const others = Object.keys(data[`statsShare:v1_${DEVICE}`].v.titles).length;
    stats.veraCutover("v1", "2026-12-20", stats.veraBefore("v1"));
    const shared = data[`statsShare:v1_${DEVICE}`].v;
    assert.equal(Object.keys(shared.titles).length, others, "today's page on the other devices has as many titles as before");
    assert.ok(new TextEncoder().encode(JSON.stringify(shared)).length <= 40000);
    assert.ok(Object.keys(shared.old.titles).length > 10 && shared.old.titles.tt1, "the most watched ones first");
  });

  test("a video that plays does it, on the day the line began", async (t) => {
    const w = windowsApp(t), video = await w.open("tt99999910:1:1");
    w.plays(video, 4 * M);
    w.stats.flush();
    await w.app.quiet();
    assert.equal(w.stats.data.old, undefined, "no line yet");
    for (let i = 0; i < 12; i++) { w.plays(video, 30 * S); await w.app.quiet(); }
    w.close();
    const [line] = await w.app.lines();
    assert.deepEqual([w.stats.data.old.day, Object.keys(w.stats.data.old.titles)], [line.day, []]);
  });
});

describe("Delete all takes the old stats along", () => {
  const counted = (w, since) => ({ v: 1, since, days: { "2026-12-20": 600 }, hours: {}, titles: {}, genres: {} });

  test("what is counted and in memory, on the screen and shared", (t) => {
    const w = windowsApp(t), { stats, data } = w, began = Date.now() - 60 * M;
    const set = (key, v) => { data[key] = { t: 5, v }; };
    set("stats:v1", counted(w, began));
    set("stats:v2", counted(w, began));
    for (const key of [`statsShare:v1_${DEVICE}`, "statsShare:v1_tv", "statsShare:v1_b_tv", `statsShare:v2_${DEVICE}`]) set(key, counted(w, began));
    stats.load();
    stats.unsaved = 25;
    stats.veraForget("v1", { everywhere: true });
    assert.deepEqual([stats.unsaved, Object.keys(stats.data.days)], [0, []]);
    assert.ok(stats.data.since >= began + 60 * M);
    stats.flush();
    const left = Object.entries(data).filter(([key, one]) => key.startsWith("stats") && one.v !== null).map(([key]) => key).sort();
    assert.deepEqual(left, ["stats:v2", "statsDevice", "statsShare:v1_b_tv", `statsShare:v2_${DEVICE}`]);
  });

  test("heard from another device: only what began before it, and only this one's own copy", (t) => {
    const w = windowsApp(t), { stats, data } = w, now = Date.now();
    data["stats:v1"] = { t: 5, v: counted(w, now - 60 * M) };
    data[`statsShare:v1_${DEVICE}`] = { t: 5, v: counted(w, now) };
    data["statsShare:v1_tv"] = { t: 5, v: counted(w, now) };
    stats.load();
    stats.veraForget("v1", { until: now - 90 * M });
    assert.deepEqual(Object.keys(stats.data.days), ["2026-12-20"], "it began after that");
    stats.veraForget("v1", { until: now });
    assert.deepEqual([Object.keys(stats.data.days), data[`statsShare:v1_${DEVICE}`].v, !!data["statsShare:v1_tv"].v], [[], null, true]);
    w.pass(M);
    stats.data.days["2026-12-30"] = 60;
    stats.veraForget("v1", { until: now });
    assert.deepEqual(Object.keys(stats.data.days), ["2026-12-30"], "heard twice, it takes nothing more");
  });

  test("what plays goes on in a new line", async (t) => {
    const w = windowsApp(t), video = await w.open("tt99999910:1:1");
    w.plays(video, 10 * M);
    await w.app.quiet();
    await w.app.store.deleteAll("v1");
    w.plays(video, 10 * M);
    w.close();
    const lines = await w.app.lines();
    assert.equal(lines.length, 1);
    assert.ok(lines[0].seconds >= 560 && lines[0].seconds <= 606, `${lines[0].seconds} s of what came after it`);
    assert.ok(!C.isTombstone(lines[0]));
  });
});
