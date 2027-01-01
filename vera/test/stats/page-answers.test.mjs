// What the Stats page asks and changes: vera/stats/api.js with every module it has, on a real store (IndexedDB). What is
// counted is in answers.test.mjs and answers-rules.test.mjs; here is whose it is, and what is left out.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { IDBDatabase } from "fake-indexeddb";
import { veraAdultGenres, veraAdultStored, veraAdultTitleClass } from "../../core/adult-safety.js";
import { createTaste } from "../../reco/taste.js";
import { createWatch } from "../../reco/watch.js";
import { createVeraStats } from "../../stats/api.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createDiaryStore } from "../../stats/store.js";
import { diaryHost } from "./diary-host.mjs";

const M = 60000, H = 60 * M, DAY = 24 * H, T = new Date(2026, 11, 20, 21).getTime();
const [FILM, OTHER, SHOW, SPLIT, SPLIT2] = ["tt99999901", "tt99999902", "tt99999910", "tt99999911", "tt99999912"];
const NAMES = { [FILM]: "Quiet Harbour", [OTHER]: "Paper Moonrise", [SHOW]: "Slow Rivers", [SPLIT]: "Slow Rivers: North", [SPLIT2]: "Slow Rivers: South" };
const dayOf = (at) => { const d = new Date(at); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-"); };
const splitOf = (id, season) => ({
  splitId: id, parentId: SHOW, parentName: NAMES[SHOW], season, videoId: `${SHOW}:${season}:1`,
  map: Object.fromEntries([1, 2, 3].map((n) => [`${id}:1:${n}`, `${SHOW}:${season}:${n}`])),
});

function device({ splits = [], ...more } = {}) {
  const dev = {
    clock: T, settings: { watchStats: true }, viewer: { id: "main", stremioId: "" }, adultToo: false, kids: false, refused: new Set(), unjudged: new Set(),
    saved: new Map(), signals: [], sends: true, syncs: false, rated: [], genres: new Map(), browse: [], metas: {}, fetched: [], addon: false, old: [], ...more,
  };
  const taste = createTaste({ watch: {} }), watch = createWatch({});
  const io = diaryHost({
    now: () => dev.clock, dayKey: (date) => dayOf(date), settings: () => dev.settings,
    stats: () => ({ device: () => "phone", veraForget() {}, veraCutover() {}, veraBefore: () => null, veraOld: () => dev.old }),
    viewers: () => ({ current: () => dev.viewer, key: (name) => `${name}:${dev.viewer.id}` }),
    storage: () => ({ get: (key, none) => dev.saved.get(key) ?? none, set: (key, value) => dev.saved.set(key, value) }),
    cloudSync: () => ({ on: () => dev.syncs, diaryWaits() {} }), stremio: () => ({ on: () => false }), viewerLibrary: () => ({ raw: () => new Map(), mine: () => true }),
    search: () => ({
      isKidsViewer: () => dev.kids, viewerKidsAge: () => 7, allowAdult: () => dev.adultToo, isAdultItem: () => false, metaAddons: async () => (dev.addon ? [{ transportUrl: "https://addon.example.test", manifest: {} }] : []),
      libraryState: () => "ok", libraryOnItsWay: () => false,
      noteForYouSignal: (viewer, { kind, id }) => { dev.signals.push([viewer, kind, id]); return { ok: dev.sends }; },
    }),
    restrict: () => ({
      genres: dev.genres,
      verdict: (type, id) => (dev.refused.has(id) ? false : dev.unjudged.has(id) && !dev.genres.has(`${type}:${id}`) ? null : true),
    }),
    ages: () => ({ get: async (type, id) => { dev.rated.push(id); await dev.rating?.(type, id); return null; } }),
    signals: () => ({ forYouSignalsFor: () => ({}) }), taste: () => taste, watch: () => watch,
    catalog: () => ({ browsePage: async () => ({ rows: dev.browse, more: false }) }),
    tmdbKey: () => "k", genreNames: () => ({ 18: "Drama", 10765: "Sci-Fi & Fantasy" }), genresOf: veraAdultGenres,
    adultTitleClass: veraAdultTitleClass, adultStored: veraAdultStored, adultAddons: async () => false, pageState: () => null,
    addonServes: () => true, metaUrl: (addon, type, id) => `${addon.transportUrl}/meta/${type}/${id}.json`,
    fetch: async (url) => {
      const meta = dev.metas[/\/meta\/\w+\/(.+)\.json/.exec(url)?.[1]];
      dev.fetched.push(String(url));
      if (meta) return new Response(JSON.stringify({ meta }));
      return (dev.syncs ? new Promise((resolve) => { dev.answers = () => resolve(new Response("", { status: 503 })); }) : new Response("", { status: 404 }));
    },
  });
  Object.assign(dev, io);
  dev.stats = createVeraStats(io.host);
  dev.store = createDiaryStore(io.host, {}); // (the same database: what the recorder and a pull would have written)
  let one = 0;
  return Object.assign(dev, {
    async start() {
      await dev.store.setMeta("series-merge", Object.fromEntries(splits.map((verdict) => [verdict.splitId, { verdict, until: T + 9 * DAY }])));
      return dev;
    },
    async watched(titleId, start, about = {}) {
      const { viewer = "main", ...fields } = about, show = fields.episode != null, raw = C.rawSession("phone", start, `${titleId}:${++one}`);
      await dev.store.patchSession(viewer, raw, {
        titleId, type: show ? "series" : "movie", name: NAMES[titleId] || titleId, ...(show && { videoId: `${titleId}:${fields.season}:${fields.episode}` }),
        day: dayOf(start), start, end: start + 40 * M, seconds: 2400, finished: true, genres: ["Drama"], year: 1994, adult: "clean", ...fields,
      });
      return (await dev.store.get(viewer, raw)).id;
    },
    rows: (viewer = "main") => dev.store.lines(viewer),
    live: async () => (await dev.rows()).filter((row) => !C.isTombstone(row)),
    said: async () => (await dev.live()).filter((row) => row.opinion != null).map((row) => [row.source, row.titleId, row.opinion]).sort(),
  });
}
/** Every id and name in an answer. */
const named = (answer) => new Set(JSON.stringify(answer).match(/tt\d+|Quiet Harbour|Paper Moonrise|Slow Rivers[^"]*/g) || []);
const FAILED = { ok: false, reason: "failed" }, OFF = { ok: false, reason: "off" }, OK = { ok: true };

describe("the page's answers", () => {
  test("the year, History and the story, from one diary", async () => {
    const dev = await device().start();
    for (let i = 0; i < 12; i++) await dev.watched(i % 2 ? FILM : OTHER, T - (i + 1) * DAY);
    const year = await dev.stats.statsV3({ v: 3, weekStart: 1 });
    assert.deepEqual([year.v, year.year, year.totals.films, year.totals.seconds, year.story, year.off, year.full], [3, 2026, 12, 12 * 2400, undefined, undefined, undefined]);
    assert.deepEqual(year.genres, [{ name: "Drama", seconds: 12 * 2400, browse: { type: "all", genre: "18" } }]);
    const history = await dev.stats.statsHistory({});
    assert.deepEqual([history.rows.length, history.watches, history.since, history.next, history.imported, history.hidden], [12, 12, dayOf(T - 12 * DAY), "", [], []]);
    const story = await dev.stats.statsStory({ year: 2026 });
    assert.deepEqual([story.ready, story.plays.length, story.slides[0]], [true, 12, { kind: "year", watches: 12 }]);
    assert.equal((await dev.stats.statsV3({ year: "all" })).totals.films, 12);
  });

  test("the December story is on that year's page and on this year's, and only while it can be out", async () => {
    const dev = await device().start(), YEAR = 365 * DAY;
    for (let i = 0; i < 10; i++) for (const ago of [0, YEAR]) await dev.watched(FILM, T + YEAR - ago - (i + 1) * DAY);
    const at = async (when, year) => { dev.clock = when.getTime(); return (await dev.stats.statsV3({ year })).story; };
    const [last, soon] = [new Date(2027, 11, 31, 12), new Date(2028, 0, 10, 12)];
    assert.deepEqual([await at(last, 2027), await at(last, 2026)], [2027, undefined]);
    assert.deepEqual([await at(soon), await at(soon, 2027), await at(soon, "all")], [2027, 2027, undefined]);
    assert.equal(await at(new Date(2028, 0, 16, 12)), undefined);
    // (2026 had the diary for its last days only)
    for (const when of [new Date(2026, 11, 31, 12), new Date(2027, 0, 10, 12)]) assert.deepEqual([await at(when), await at(when, 2026)], [undefined, undefined]);
  });

  test("the state: Watch stats off still shows what there is; loading only while a first pull is on its way", async () => {
    const dev = await device({ syncs: true }).start();
    assert.equal((await dev.stats.statsV3({})).loading, true);
    assert.equal((await dev.stats.statsHistory({})).loading, true);
    for (const end = Date.now() + 5000; !dev.answers; await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end);
    dev.answers();
    for (const end = Date.now() + 5000; (await dev.stats.statsHistory({})).loading; await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, "it stops when the pull failed");
    dev.syncs = false;
    await dev.watched(FILM, T - DAY);
    assert.equal((await dev.stats.statsV3({})).loading, undefined, "there is something");
    const before = await device({ syncs: true, old: [{ v: 1, since: T - 90 * DAY, days: { [dayOf(T - 80 * DAY)]: 600 }, titles: {} }] }).start();
    assert.equal((await before.stats.statsV3({})).loading, undefined, "Vera's old totals are something too");
    dev.settings.watchStats = false;
    const off = await dev.stats.statsV3({});
    assert.deepEqual([off.off, off.totals.films, (await dev.stats.statsHistory({})).off], [true, 1, true]);
  });

  test("what was watched in Vera before the diary is in its year with its title, people and genre, not only its hours", async () => {
    const title = (id, type, s) => ({ n: NAMES[id], type, p: "", s, y: { 2025: 1000, 2026: s - 1000 }, last: T - 9 * DAY });
    const dev = await device({
      old: [{
        v: 1, since: T - 400 * DAY, days: { "2025-12-20": 2000, "2026-11-20": 12000, [dayOf(T - DAY)]: 2400 }, hours: {}, genres: {},
        titles: { [OTHER]: title(OTHER, "movie", 8000), [SHOW]: title(SHOW, "series", 6000), [FILM]: { n: NAMES[FILM], type: "movie", s: 2400, y: { 2026: 2400 } } },
        old: { day: dayOf(T - DAY), titles: { [OTHER]: { s: 8000 }, [SHOW]: { s: 6000 } } },
      }],
    }).start();
    await dev.watched(FILM, T - DAY);
    const year = () => dev.stats.statsV3({ year: 2026 });
    assert.deepEqual((await year()).topTitles.map((one) => one.id), [FILM], "not before something says that they aren't 18+");
    // (what their lookup keeps: import.test.mjs)
    const facts = (genre, name) => ({ adult: "clean", year: 1994, genres: [genre], cast: [name], directors: ["Two"] });
    await dev.store.setMeta("old-titles", { [OTHER]: facts("Crime", "One"), [SHOW]: facts("Drama", "Three") });
    const { totals, topTitles, people, genres } = await year();
    assert.deepEqual(topTitles.map((one) => [one.id, one.seconds]), [[OTHER, 7000], [SHOW, 5000], [FILM, 2400]]);
    assert.equal(topTitles.reduce((sum, one) => sum + one.seconds, 0), totals.seconds, "every hour of the year has its title");
    assert.deepEqual([people.actors.map((one) => one.name), genres.map((one) => [one.name, one.seconds])], [["One", "Three"], [["Drama", 7400], ["Crime", 7000]]]);
  });

  test("History in parts: no row twice and none missing, the rest only with the first", async () => {
    const dev = await device().start(), all = C.NUMBERS.HISTORY_ROWS + 30;
    for (let i = 0; i < all; i++) await dev.watched(`tt${88000000 + i}`, T - DAY - i * H);
    const first = await dev.stats.statsHistory({}), second = await dev.stats.statsHistory({ before: first.next });
    assert.deepEqual([first.rows.length, second.rows.length, second.next, "watches" in second, "hidden" in second], [C.NUMBERS.HISTORY_ROWS, 30, "", false, false]);
    assert.equal(new Set([...first.rows, ...second.rows].map((row) => row.id)).size, all);
  });

  test("no diary here (no IndexedDB): null, and an edit fails", async () => {
    const dev = device();
    dev.without();
    assert.deepEqual([await dev.stats.statsV3({}), await dev.stats.statsHistory({}), await dev.stats.statsStory({})], [null, null, null]);
    assert.deepEqual(await dev.stats.statsDeleteLine({ ids: ["x"] }), FAILED);
  });
});

describe("whose answer it is", () => {
  test("another viewer or account while it is made: null, on every answer", async () => {
    const changes = {
      viewer: (dev) => { dev.viewer = { id: "kid", stremioId: "" }; }, stremioId: (dev) => { dev.viewer = { id: "main", stremioId: "p2" }; },
      account: (dev) => dev.stats.accountSwitched(),
    };
    for (const [what, change] of Object.entries(changes)) {
      for (const name of ["statsV3", "statsHistory", "statsStory", "statsDecadeTitles"]) {
        const dev = await device().start();
        await dev.watched(FILM, T - DAY);
        const asked = dev.stats[name]({ decade: 1990 });
        change(dev);
        assert.equal(await asked, null, `${name}, ${what}`);
      }
    }
  });

  test("a viewer gets nothing of another one, and can't delete their line", async () => {
    const dev = await device().start();
    await dev.watched(FILM, T - DAY);
    const theirs = await dev.watched(OTHER, T - DAY, { viewer: "kid" });
    assert.deepEqual(await dev.stats.statsDeleteLine({ ids: [theirs] }), FAILED);
    dev.viewer = { id: "kid", stremioId: "" };
    assert.deepEqual([...named([await dev.stats.statsV3({}), await dev.stats.statsHistory({})])].sort(), [OTHER, NAMES[OTHER]].sort());
  });
});

describe("what is left out of every number and list", () => {
  const answers = async (dev) => [
    await dev.stats.statsV3({ year: 2026 }), await dev.stats.statsV3({ year: "all" }), await dev.stats.statsHistory({}), await dev.stats.statsStory({ year: 2026 }),
    await dev.stats.statsDecadeTitles({ decade: 1990 }),
  ];
  const full = async ({ otherIs = "clean", ...more } = {}) => {
    const dev = await device(more).start();
    for (let i = 0; i < 11; i++) {
      await dev.watched(FILM, T - (i + 1) * DAY, { cast: ["Ada Example"] });
      await dev.watched(OTHER, T - (i + 1) * DAY + 2 * H, { cast: ["Bo Example"], adult: otherIs });
    }
    return dev;
  };
  const only = (got, what) => {
    assert.deepEqual([...named(got)].sort(), [FILM, NAMES[FILM]].sort(), what);
    const [year, all, history, story, decade] = got, SECONDS = 11 * 2400;
    assert.deepEqual([year.totals.films, year.totals.seconds, all.totals.films, all.totals.seconds], [11, SECONDS, 11, SECONDS], what);
    assert.deepEqual([year.people.actors.map((one) => one.name), year.genres[0].seconds, year.chart.days.reduce((n, day) => n + day.seconds, 0)], [["Ada Example"], SECONDS, SECONDS], what);
    assert.deepEqual([history.rows.length, Object.values(history.days)[0], story.slides[1].seconds, decade.seen.length], [11, 2400, SECONDS, 1], what);
  };

  test("a title a Kids viewer may not see, and one that nobody could judge", async () => {
    const dev = await full({ kids: true });
    dev.refused.add(OTHER);
    only(await answers(dev), "refused");
    dev.refused.clear();
    dev.unjudged.add(OTHER);
    dev.rating = async () => { throw new Error("offline"); };
    only(await answers(dev), "unknown");
    assert.ok(dev.rated.includes(OTHER), "it was looked up");
    const { rows } = await dev.stats.statsHistory({});
    assert.deepEqual(rows.map((row) => [row.rating, row.opinion]), Array(11).fill([null, undefined]), "a Kids viewer has no ratings");
  });

  test("a Kids viewer's title that can be judged is in the same answer; one that takes long isn't waited for", async (t) => {
    const dev = await full({ kids: true });
    dev.unjudged.add(OTHER);
    dev.rating = async (type, id) => { dev.genres.set(`${type}:${id}`, ["Family"]); };
    assert.equal((await dev.stats.statsV3({ year: 2026 })).totals.films, 22);
    const slow = await full({ kids: true }), real = globalThis.setTimeout, waits = [];
    slow.unjudged.add(OTHER);
    slow.rating = () => new Promise(() => {});
    t.mock.method(globalThis, "setTimeout", (run, ms, ...rest) => { if (ms === 8000) waits.push(ms); return real(run, ms === 8000 ? 0 : ms, ...rest); });
    assert.deepEqual([(await slow.stats.statsV3({ year: 2026 })).totals.films, waits], [11, [8000]]);
  });

  test("a Kids viewer's decade: the ratings of both lists together are waited for once", async (t) => {
    const slow = await full({ kids: true, browse: [{ _imdbId: "tt1000001", title: "Later", release_date: "1994-05-05" }] }), real = globalThis.setTimeout, now = Date.now, waits = [];
    let late = 0;
    for (const id of [OTHER, "tt1000001"]) slow.unjudged.add(id);
    slow.rating = () => new Promise(() => {});
    t.mock.method(Date, "now", () => now() + late);
    t.mock.method(globalThis, "setTimeout", (run, ms, ...rest) => {
      if (ms !== 8000 && slow.rated.length < 2) return real(run, ms, ...rest);
      waits.push(ms);
      late += ms;
      return real(run, 0, ...rest);
    });
    assert.deepEqual((await slow.stats.statsDecadeTitles({ decade: 1990 })).items, []);
    assert.deepEqual([waits[0], Math.max(0, ...waits.slice(1))], [8000, 0]);
  });

  test("18+ off: every class but clean. On: all of it", async () => {
    for (const otherIs of ["adult", "legacy"]) {
      const dev = await full({ otherIs });
      only(await answers(dev), otherIs);
      dev.adultToo = true;
      assert.equal((await dev.stats.statsV3({ year: 2026 })).totals.films, 22);
    }
  });

  test("hidden from stats: gone from all, in History's list by its name, and back again", async () => {
    const dev = await full();
    assert.deepEqual(await dev.stats.statsHide({ id: OTHER, type: "movie", name: NAMES[OTHER], hidden: true }), OK);
    const got = await answers(dev);
    assert.deepEqual([got[2].hidden, got[2].watches], [[{ id: OTHER, type: "movie", name: NAMES[OTHER] }], 22], "(Delete all would delete those too)");
    got[2] = { ...got[2], hidden: [] };
    only(got, "hidden");
    assert.deepEqual(await dev.stats.statsHide({ id: OTHER, hidden: false }), OK);
    assert.deepEqual([(await dev.stats.statsV3({ year: 2026 })).totals.films, dev.saved.get("statsHidden:main")], [22, []]);
  });

  test("the list of hidden titles has no 18+ name with 18+ off, nor one a Kids viewer may not see", async () => {
    const dev = await full({ otherIs: "legacy" });
    await dev.stats.statsHide({ id: OTHER, hidden: true });
    await dev.stats.statsHide({ id: "tt77777777", hidden: true });
    assert.deepEqual((await dev.stats.statsHistory({})).hidden, [], "nor one that nothing here knows: its id leads to a picture");
    dev.adultToo = true;
    assert.deepEqual((await dev.stats.statsHistory({})).hidden.map(({ id, name }) => [id, name]), [[OTHER, NAMES[OTHER]], ["tt77777777", ""]]);
    [dev.adultToo, dev.kids] = [false, true];
    assert.deepEqual((await dev.stats.statsHistory({})).hidden, []);
    dev.adultToo = true;
    dev.refused.add(OTHER);
    assert.deepEqual((await dev.stats.statsHistory({})).hidden, []);
  });

  test("a decade's films: none that was seen, also when it is hidden, and none that is refused", async () => {
    const row = (id, more) => ({ _imdbId: id, title: id, release_date: "1994-05-05", ...more });
    const dev = await full({ browse: [row(FILM), row(OTHER), row("tt1000001"), row("tt1000002", { adult: true }), row("tt1000003")] });
    dev.refused.add("tt1000003");
    await dev.stats.statsHide({ id: OTHER, hidden: true });
    const { items, seen } = await dev.stats.statsDecadeTitles({ decade: 1990 });
    assert.deepEqual([items, seen.map((one) => one.id)], [[{ id: "tt1000001", type: "movie", name: "tt1000001", year: 1994 }], [FILM]]);
    dev.adultToo = true;
    assert.deepEqual((await dev.stats.statsDecadeTitles({ decade: 1990 })).items.map((one) => one.id), ["tt1000001", "tt1000002"]);
  });
});

describe("a split show", () => {
  const show = async () => {
    const dev = await device({ splits: [splitOf(SPLIT, 2), splitOf(SPLIT2, 3)] }).start();
    await dev.watched(SHOW, T - 5 * DAY, { season: 1, episode: 1 });
    await dev.watched(SPLIT, T - 3 * DAY, { season: 1, episode: 1 });
    return dev;
  };

  test("is one show everywhere, under the merged name", async () => {
    const dev = await show(), { topTitles } = await dev.stats.statsV3({}), { rows } = await dev.stats.statsHistory({});
    assert.deepEqual(topTitles.map(({ id, name, count }) => [id, name, count]), [[SHOW, NAMES[SHOW], 2]]);
    assert.deepEqual(rows.map(({ id, lines }) => [id, lines[0].season, lines[0].episode]), [[SHOW, 2, 1], [SHOW, 1, 1]]);
  });

  test("hidden under any of its ids it is listed once, and comes back whole", async () => {
    // (a split's id alone hides only that part: the rest was never hidden)
    for (const [ids, left] of [[[SHOW], 0], [[SPLIT, SHOW], 0], [[SPLIT], 1], [[SPLIT2], 2]]) {
      const dev = await show();
      for (const id of ids) await dev.stats.statsHide({ id, hidden: true });
      const history = await dev.stats.statsHistory({});
      assert.equal(history.rows.length, left, String(ids));
      assert.deepEqual(history.hidden.map(({ id, name }) => [id, name]), [[SHOW, NAMES[SHOW]]], String(ids));
      assert.deepEqual(await dev.stats.statsHide({ id: SHOW, hidden: false }), OK);
      assert.deepEqual([dev.saved.get("statsHidden:main"), (await dev.stats.statsHistory({})).rows.length], [[], 2], String(ids));
    }
  });

  test("a like made on the split goes with a clear on the show", async () => {
    const dev = await show();
    await dev.store.patchOpinion("main", C.rawOpinion(SPLIT), { opinion: "like", opinionAt: T - 2 * DAY, titleId: SPLIT, type: "series", name: NAMES[SPLIT] });
    await dev.store.reclassify("main", C.rawOpinion(SPLIT), "clean");
    const ratings = async () => (await dev.stats.statsHistory({})).rows.map((row) => row.rating);
    assert.deepEqual([await ratings(), (await dev.stats.statsV3({})).liked.map((one) => one.id)], [["like", "like"], [SHOW]]);
    assert.deepEqual(await dev.stats.statsSetOpinion({ id: SHOW, type: "series", name: NAMES[SHOW], kind: "clearLike" }), OK);
    assert.deepEqual([await ratings(), (await dev.stats.statsV3({})).liked], [["", ""], []]);
    assert.deepEqual(dev.signals.map(([, kind, id]) => `${kind} ${id}`).sort(), [`clearLike ${SHOW}`, `clearLike ${SPLIT}`]);
  });
});

describe("a change of an opinion in History", () => {
  const set = (dev, kind, id = FILM) => dev.stats.statsSetOpinion({ id, type: "movie", name: NAMES[id], kind });

  test("like, dislike and clear: on the title's own row and its latest line with one stamp, and in For You", async () => {
    const dev = await device().start();
    await dev.watched(FILM, T - 3 * DAY);
    await dev.watched(FILM, T - DAY);
    for (const [kind, opinion] of [["like", "like"], ["dislike", "dislike"], ["clearDislike", ""]]) {
      dev.clock += M;
      assert.deepEqual(await set(dev, kind), OK);
      assert.deepEqual(await dev.said(), [["opinion", FILM, opinion], ["vera", FILM, opinion]]);
      assert.equal(new Set((await dev.live()).filter((row) => row.opinion != null).map((row) => row.opinionAt)).size, 1);
      assert.deepEqual((await dev.stats.statsHistory({})).rows.map((row) => row.rating), [opinion, opinion]);
    }
    assert.deepEqual(dev.signals, [["main", "like", FILM], ["main", "dislike", FILM], ["main", "clearDislike", FILM]]);
  });

  test("said already, or a clear of what it isn't: nothing is written", async () => {
    const dev = await device().start();
    await dev.watched(FILM, T - DAY);
    await set(dev, "like");
    const before = await dev.rows();
    dev.clock += M;
    assert.deepEqual([await set(dev, "like"), await set(dev, "clearDislike")], [OK, OK]);
    assert.deepEqual([await dev.rows(), dev.signals.length], [before, 1]);
  });

  test("a like from half a year ago, that For You has forgotten, can be cleared, also while Watch stats is off", async () => {
    const dev = await device().start();
    await dev.watched(FILM, T - 200 * DAY);
    await dev.store.patchOpinion("main", C.rawOpinion(FILM), { opinion: "like", opinionAt: T - 190 * DAY, titleId: FILM, type: "movie", name: NAMES[FILM] });
    dev.settings.watchStats = false;
    assert.deepEqual(await set(dev, "clearLike"), OK);
    assert.deepEqual([await dev.said(), dev.signals], [[["opinion", FILM, ""]], [["main", "clearLike", FILM]]]);
  });

  test("a Kids viewer, an id that isn't tt…, and For You that can't save it", async () => {
    const dev = await device().start();
    await dev.watched("kitsu:1", T - DAY);
    assert.deepEqual([await set(dev, "like", "kitsu:1"), (await dev.stats.statsHistory({})).rows[0].rating], [OFF, null]);
    dev.sends = false;
    assert.deepEqual([await set(dev, "like"), await dev.said()], [FAILED, []]);
    dev.kids = true;
    assert.deepEqual(await set(dev, "like"), OFF);
  });
});

describe("a deleted line", () => {
  test("leaves only tombstones: its own, and those of the estimates it covered", async () => {
    const dev = await device().start(), first = await dev.watched(FILM, T - 2 * DAY), last = await dev.watched(FILM, T - DAY);
    await dev.store.patchSession("main", C.rawImport(FILM), {
      titleId: FILM, type: "movie", name: NAMES[FILM], day: "", start: 0, end: 0, seconds: 6000, finished: true, source: "estimated", adult: "clean",
    });
    assert.equal((await dev.stats.statsV3({ year: "all" })).totals.seconds, 4800, "its lines cover the import");
    assert.deepEqual(await dev.stats.statsDeleteLine({ ids: [first] }), OK);
    assert.deepEqual([(await dev.live()).map((row) => row.id), (await dev.stats.statsHistory({})).imported], [[last], []], "the import doesn't come back for it");
    assert.deepEqual(await dev.stats.statsDeleteLine({ ids: [last] }), OK);
    const gone = (await dev.rows()).filter(C.isTombstone);
    assert.ok(gone.length >= 3 && gone.every((row) => !row.titleId && !row.name), JSON.stringify(gone));
    assert.equal((await dev.stats.statsV3({ year: "all" })).totals.films, 0);
  });

  test("the lines of a row together, all or none", async (t) => {
    const dev = await device().start(), ids = [await dev.watched(FILM, T - DAY), await dev.watched(FILM, T - DAY + 2 * H)];
    assert.deepEqual([await dev.stats.statsDeleteLine({ ids: [ids[0], "0".repeat(64)] }), (await dev.live()).length], [FAILED, 2]);
    assert.deepEqual([await dev.stats.statsDeleteLine({ ids }), await dev.live()], [OK, []]);
    assert.deepEqual([await dev.stats.statsDeleteLine({ ids: [] }), await dev.stats.statsDeleteLine()], [FAILED, FAILED]);
    // One that a server can have and one that it can't: one save, so nothing can come between them
    const [shared, own] = [await dev.watched(FILM, T - 3 * DAY), await dev.watched(FILM, T - 3 * DAY + H, { adult: "legacy" })];
    const real = IDBDatabase.prototype.transaction, saves = [];
    t.mock.method(IDBDatabase.prototype, "transaction", function (names, mode, ...rest) { if (mode === "readwrite") saves.push(names); return real.call(this, names, mode, ...rest); });
    assert.deepEqual([await dev.stats.statsDeleteLine({ ids: [shared, own] }), await dev.live(), saves.length], [OK, [], 1]);
  });
});

describe("what an answer had to do without is there the next time", () => {
  // (the first lookups wait until the app has been up for a while)
  const later = async (dev, done) => {
    for (const end = Date.now() + 15000; !(await done()); await new Promise((r) => setTimeout(r, 50))) {
      dev.clock += 5000;
      assert.ok(Date.now() < end, "it never came");
    }
  };

  test("the poster of a title whose id doesn't lead to one, for every list", async () => {
    const dev = await device({ metas: { "kitsu:1": { id: "kitsu:1", type: "movie", name: "Kite", poster: "https://art.example.test/k.jpg", genres: ["Drama"] } }, addon: true }).start();
    await dev.watched("kitsu:1", T - DAY);
    await dev.watched(FILM, T - 2 * DAY);
    assert.equal((await dev.stats.statsV3({})).topTitles.find((one) => one.id === "kitsu:1").poster, undefined);
    await later(dev, () => dev.store.meta("poster:kitsu:1"));
    const { topTitles } = await dev.stats.statsV3({ year: 2026 }), { rows } = await dev.stats.statsHistory({});
    for (const list of [topTitles, rows]) assert.deepEqual(new Map(list.map((one) => [one.id, one.poster])), new Map([["kitsu:1", "https://art.example.test/k.jpg"], [FILM, undefined]]));
    assert.deepEqual(dev.fetched.filter((url) => url.includes(FILM)), [], "the page finds that one by itself");
  });

  test("how many episodes of a show that was left came out: no specials, and none from the last month", async () => {
    const video = (season, episode, days) => ({ id: `${SHOW}:${season}:${episode}`, season, episode, released: new Date(T - days * DAY).toISOString() });
    const videos = [video(0, 1, 300), video(1, 1, 200), video(1, 2, 190), video(1, 3, 180), video(1, 4, 10)];
    const dev = await device({ metas: { [SHOW]: { id: SHOW, type: "series", name: NAMES[SHOW], genres: ["Drama"], videos } } }).start();
    await dev.watched(SHOW, T - 90 * DAY, { season: 1, episode: 1 });
    await dev.stats.statsV3({});
    await later(dev, () => dev.store.meta("aired"));
    assert.equal((await dev.store.meta("aired"))[SHOW].count, 3);
    assert.deepEqual((await dev.stats.statsV3({})).dropped.map(({ id, watched, aired }) => [id, watched, aired]), [[SHOW, 1, 3]]);
  });

  test("a lookup that fails is no answer: the show isn't in the list, and no poster is kept", async () => {
    const dev = await device({ addon: true }).start();
    await dev.watched(SHOW, T - 90 * DAY, { season: 1, episode: 1 });
    await dev.watched("kitsu:1", T - DAY);
    await dev.stats.statsV3({});
    await later(dev, () => dev.fetched.some((url) => url.includes(SHOW)) && dev.fetched.some((url) => url.includes("kitsu")));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([await dev.store.meta("aired"), await dev.store.meta("poster:kitsu:1"), (await dev.stats.statsV3({})).dropped], [null, null, []]);
  });
});

test("Hide from stats: 2,000 is all it keeps, and hiding what is hidden is fine", async () => {
  const dev = await device().start(), most = C.NUMBERS.HIDDEN_TITLES;
  dev.saved.set("statsHidden:main", Array.from({ length: most }, (_, i) => `tt${i + 1000}`));
  assert.deepEqual([await dev.stats.statsHide({ id: FILM, hidden: true }), await dev.stats.statsHide({ id: "tt1000", hidden: true })], [{ ok: false, reason: "full" }, OK]);
  assert.equal(dev.saved.get("statsHidden:main").length, most);
  await dev.stats.statsHide({ id: "tt1000", hidden: false });
  assert.deepEqual([await dev.stats.statsHide({ id: FILM, hidden: true }), await dev.stats.statsHide({ hidden: true })], [OK, FAILED]);
});
