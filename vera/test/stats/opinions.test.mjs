// Likes and dislikes in the diary (vera/stats/opinions.js) on the real store, and the listener that tells of them
// (vera/reco/signals.js). WatchDiarySpec.lean: a title's opinion is the newest over its own row and its lines.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraAdultStored, veraAdultTitleClass } from "../../core/adult-safety.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createStatsOpinions } from "../../stats/opinions.js";
import { createDiaryStore } from "../../stats/store.js";
import { createTaste } from "../../reco/taste.js";
import { diaryHost } from "./diary-host.mjs";

const T = Date.UTC(2026, 11, 20, 20), S = 1000, M = 60 * S, DAY = 86400 * S;
const film = (id = "tt1", more = {}) => ({ id, type: "movie", name: "Film", ...more });

function device({ watchStats = true, signals = {}, adult = {}, skew = 0 } = {}) {
  const dev = { clock: T, settings: { watchStats }, signals, kids: false, viewer: { id: "main" }, markers: new Set(), lookups: [] };
  const taste = createTaste({ watch: {} });
  const io = diaryHost({
    now: () => dev.clock, settings: () => dev.settings, viewers: () => ({ current: () => dev.viewer }), search: () => ({ isKidsViewer: () => dev.kids }),
    signals: () => ({ forYouSignalsFor: () => dev.signals }), taste: () => taste, adultTitleClass: veraAdultTitleClass, adultStored: veraAdultStored,
  });
  const parts = { queue: { add() {} } };
  parts.store = createDiaryStore(io.host, parts);
  parts.metaFetch = { async meta(type, id) { dev.lookups.push(id); return id in adult ? { id, type, name: "Film", genres: ["Drama"], ...(adult[id] ? { adult: true, genres: ["Adult"] } : {}) } : null; } };
  parts.sync = {
    marker: async (viewer, name) => (dev.markers.has(`${viewer} ${name}`) ? T : 0),
    mark: async (viewer, name) => { const first = !dev.markers.has(`${viewer} ${name}`); dev.markers.add(`${viewer} ${name}`); return dev.noMark ? { at: 0, first: false } : { at: T, first }; },
  };
  const opinions = createStatsOpinions(io.host, parts);
  return Object.assign(dev, io, parts, {
    opinions,
    rate(kind, title = film(), { at = dev.clock, rating = kind.startsWith("clear") ? "" : kind } = {}) { opinions.rated({ viewer: dev.viewer.id, title, kind, rating, stamp: at }); return dev.quiet(); },
    async quiet() { for (let i = 0; i < 6; i++) { await opinions.idle(); await new Promise((r) => setImmediate(r)); } },
    watched: (start, more = {}) => dev.store.patchSession(dev.viewer.id, C.rawSession("phone", start, more.titleId || "tt1"), {
      titleId: "tt1", type: "movie", name: "Film", day: "2026-12-20", start, end: start + 10 * M, seconds: 600, finished: false, adult: "clean", ...more,
    }),
    own: (id = "tt1") => dev.store.get("main", C.rawOpinion(id)),
    async said(id = "tt1") {
      const rows = (await dev.store.lines("main")).filter((row) => row.titleId === id);
      return rows.sort((a, b) => a.start - b.start).map((row) => [row.source, row.opinion ?? null]);
    },
    async start() { await dev.store.setMeta("skew", skew); return dev; },
  });
}

describe("a like or dislike", () => {
  test("goes to the title's row and to its latest line, with one stamp", async () => {
    const dev = await device().start();
    await dev.watched(T - 3 * DAY);
    await dev.watched(T - DAY);
    await dev.rate("like");
    assert.deepEqual(await dev.said(), [["opinion", "like"], ["vera", null], ["vera", "like"]]);
    const stamps = (await dev.store.lines("main")).filter((row) => row.opinion).map((row) => row.opinionAt);
    assert.deepEqual(stamps, [T, T]);
    dev.clock += M;
    await dev.rate("dislike");
    assert.deepEqual(await dev.said(), [["opinion", "dislike"], ["vera", null], ["vera", "dislike"]]);
  });

  test("said already: nothing is written again, and nothing for a title it doesn't know that is cleared", async () => {
    const dev = await device().start();
    await dev.rate("like");
    const before = await dev.own();
    dev.clock += M;
    await dev.rate("like");
    assert.deepEqual(await dev.own(), before);
    await dev.rate("clearLike", film("tt2"));
    assert.equal(await dev.own("tt2"), null);
  });

  test("cleared: also where an older line still says so", async () => {
    const dev = await device().start();
    await dev.watched(T - 2 * DAY);
    await dev.rate("like");
    await dev.store.remove("main", [C.rawOpinion("tt1")]); // (deleted in History: the line's like is what is left)
    await dev.watched(T - DAY);
    dev.clock += M;
    await dev.rate("clearLike");
    const left = (await dev.store.lines("main")).filter((row) => row.opinion);
    assert.deepEqual(left, [], "no like shows again");
  });

  test("a new row waits for the title's details, and never goes up when it is 18+", async () => {
    const dev = await device({ adult: { tt1: false, tt2: true } }).start();
    for (const id of ["tt1", "tt2", "tt3"]) await dev.rate("like", film(id));
    assert.deepEqual([(await dev.own("tt1")).adult, (await dev.own("tt3")).adult, dev.lookups], ["clean", "legacy", ["tt1", "tt2", "tt3"]]);
    const adult = (await dev.store.lines("main")).find((row) => row.titleId === "tt2");
    assert.equal(adult.adult, "adult");
    assert.deepEqual((await dev.store.waiting()).map((row) => row.titleId), ["tt1"]);
    // Rated again: the row it lives on under now
    dev.clock += M;
    await dev.rate("dislike", film("tt2"));
    assert.deepEqual(await dev.said("tt2"), [["opinion", "dislike"]]);
    assert.deepEqual((await dev.store.waiting()).map((row) => row.titleId), ["tt1"]);
  });

  test("a rating of another device that the server took later wins over a clock that is ahead", async () => {
    const dev = await device({ skew: -5 * M }).start();
    await dev.rate("like"); // (this device's clock is five minutes ahead)
    dev.clock += M;
    await dev.rate("dislike", film(), { at: dev.clock - 30 * M });
    assert.equal((await dev.own()).opinion, "dislike", "an old stamp of the signal doesn't put it in the past");
  });

  test("nothing while Watch stats is off, for another kind of change, or without a title", async () => {
    const dev = await device({ watchStats: false }).start();
    await dev.rate("like");
    dev.settings.watchStats = true;
    await dev.rate("ignore", film(), { rating: "" });
    await dev.rate("like", film(""));
    await dev.rate("like", film(), { rating: "love" });
    dev.opinions.rated();
    await dev.quiet();
    assert.deepEqual([await dev.store.lines("main"), dev.logged], [[], []]);
  });

  test("the account changed in between: nothing is written for the next one", async () => {
    const dev = await device().start();
    dev.opinions.rated({ viewer: "main", title: film(), kind: "like", rating: "like", stamp: T });
    dev.opinions.reset();
    await dev.quiet();
    assert.deepEqual(await dev.store.lines("main"), []);
  });
});

describe("the likes there were before the diary", () => {
  const signals = {
    tt1: { type: "movie", name: "One", likedAt: T - 10 * DAY },
    tt2: { type: "series", name: "Two", likedAt: T - 20 * DAY, dislikedAt: T - 5 * DAY },
    tt3: { type: "movie", name: "Three", likedAt: T - 9 * DAY, clearedLikeAt: T - 8 * DAY },
    tt4: { type: "movie", name: "Four", seen: 3 }, tt5: { name: "No type", likedAt: T - DAY },
  };

  test("are copied once, with the time they were given", async () => {
    const dev = await device({ signals }).start();
    await dev.opinions.copyOnce("main");
    const rows = async () => (await dev.store.lines("main")).map((row) => [row.titleId, row.opinion, row.opinionAt, row.name]).sort();
    assert.deepEqual(await rows(), [["tt1", "like", T - 10 * DAY, "One"], ["tt2", "dislike", T - 5 * DAY, "Two"]]);
    // Cleared here: another start, or another device, doesn't bring it back
    dev.clock += M;
    await dev.rate("clearLike", film("tt1", { name: "One" }));
    dev.opinions.reset();
    await dev.opinions.copyOnce("main");
    assert.deepEqual((await rows()).filter(([, opinion]) => opinion === "like"), []);
  });

  test("an app that is killed halfway copies again, without a second row", async () => {
    const dev = await device({ signals }).start();
    dev.noMark = true;
    await dev.opinions.copyOnce("main");
    dev.markers.clear();
    dev.noMark = false;
    await dev.opinions.copyOnce("main");
    assert.equal((await dev.store.lines("main")).length, 2);
    assert.equal(dev.markers.size, 1);
  });

  test("one that couldn't be written: not marked as done, and the next time does it", async () => {
    const dev = await device({ signals }).start(), real = dev.store.patchOpinion;
    let calls = 0;
    dev.store.patchOpinion = async (...about) => (++calls === 1 ? false : real(...about));
    await dev.opinions.copyOnce("main");
    assert.equal(dev.markers.size, 0);
    await dev.opinions.copyOnce("main");
    assert.deepEqual([(await dev.store.lines("main")).length, dev.markers.size], [2, 1]);
  });

  test("another profile came first: this one's are copied when it is back", async () => {
    const dev = await device({ signals }).start(), copied = dev.opinions.copyOnce("main");
    dev.viewer = { id: "other" };
    await copied;
    assert.equal(dev.markers.size, 0);
    dev.viewer = { id: "main" };
    await dev.opinions.copyOnce("main");
    assert.equal((await dev.store.lines("main")).length, 2);
  });

  test("not over a later delete by a device whose clock is behind", async () => {
    const dev = await device({ signals: { tt1: { type: "movie", name: "One", likedAt: T - 5 * M } } }).start();
    const id = await dev.store.meta("salt") ? null : C.rawOpinion("tt1"), real = dev.store.get;
    dev.store.get = async (viewer, raw) => (raw === id ? { id, viewer, deletedAt: T - 10 * M, serverDeletedAt: T, deletedAfter: 0 } : real(viewer, raw));
    await dev.opinions.copyOnce("main");
    assert.deepEqual(await dev.store.lines("main"), []);
  });

  test("not over a delete that is still on its way to the server, written after it had heard a later time", async () => {
    const dev = await device({ signals: { tt1: { type: "movie", name: "One", likedAt: T - 5 * M } } }).start();
    const id = C.rawOpinion("tt1"), real = dev.store.get;
    dev.store.get = async (viewer, raw) => (raw === id ? { id, viewer, deletedAt: T - 10 * M, deletedAfter: T } : real(viewer, raw));
    await dev.opinions.copyOnce("main");
    assert.deepEqual(await dev.store.lines("main"), []);
  });

  test("something breaks: the next time does it", async () => {
    const dev = await device({ signals }).start(), real = dev.host.signals;
    dev.host.signals = () => { throw new Error("not there yet"); };
    await dev.opinions.copyOnce("main");
    assert.equal(dev.markers.size, 0);
    dev.host.signals = real;
    await dev.opinions.copyOnce("main");
    assert.deepEqual([(await dev.store.lines("main")).length, dev.markers.size], [2, 1]);
  });

  test("of two profiles that were merged, both are marked: the marker counts when all have it", async () => {
    const dev = await device({ signals }).start();
    await dev.store.merged("kitchen", "main");
    await dev.opinions.copyOnce("main");
    assert.deepEqual([...dev.markers].sort(), [`kitchen ${C.MARKERS.OPINIONS}`, `main ${C.MARKERS.OPINIONS}`]);
  });

  test("none that Delete all took, none of a kid, and none when another device did it", async () => {
    const dev = await device({ signals: { ...signals, tt6: { type: "movie", name: "Six", likedAt: T + M } } }).start();
    await dev.store.deleteAll("main");
    dev.clock = T + 2 * M;
    await dev.opinions.copyOnce("main");
    assert.deepEqual((await dev.store.lines("main")).map((row) => row.titleId), ["tt6"]);
    const kid = await device({ signals }).start();
    kid.kids = true;
    await kid.opinions.copyOnce("main");
    assert.deepEqual([await kid.store.lines("main"), kid.markers.size], [[], 0]);
    const second = await device({ signals }).start();
    second.markers.add(`main ${C.MARKERS.OPINIONS}`);
    await second.opinions.copyOnce("main");
    assert.deepEqual(await second.store.lines("main"), []);
  });
});
