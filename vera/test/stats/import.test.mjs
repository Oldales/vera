// "Before Vera" (vera/stats/import.js): estimated lines from the Stremio library, and Vera's old totals next to the diary.
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { describe, test } from "node:test";
import { veraAdultTitleClass } from "../../core/adult-safety.js";
import { createWatch } from "../../reco/watch.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createStatsImport } from "../../stats/import.js";
import { createStatsMetaFetch } from "../../stats/meta-fetch.js";
import { createDiaryStore } from "../../stats/store.js";
import { diaryHost } from "./diary-host.mjs";

const T = Date.UTC(2026, 11, 20, 20), M = 60000, DAY = 1440 * M;
const [FILM, SHOW, SPLIT] = ["tt99999901", "tt99999910", "tt99999911"];
const film = (id = FILM, more = {}) => ({ id, type: "movie", name: "Quiet Harbour", year: "2001", genres: ["Drama"], ...more });
const show = (id, count, more = {}) => ({
  id, type: "series", name: "Slow Rivers", year: "2010-2012", genres: ["Drama"], runtime: "40 min",
  videos: Array.from({ length: count }, (_, i) => ({ id: `${id}:1:${i + 1}`, season: 1, episode: i + 1, released: new Date(T - (900 - i) * DAY).toISOString() })), ...more,
});
/** Stremio's field for the first `count` videos of a series. */
const seen = (meta, count) => {
  const bits = Buffer.alloc(Math.ceil(meta.videos.length / 8));
  for (let i = 0; i < count; i++) bits[i >> 3] |= 1 << (i & 7);
  return `${meta.videos[count - 1].id}:${count}:${deflateSync(bits).toString("base64")}`;
};
const item = (id, minutes, state = {}, more = {}) => ({
  _id: id, type: "movie", name: "Quiet Harbour",
  state: { lastWatched: new Date(T - 30 * DAY).toISOString(), overallTimeWatched: minutes * M, duration: 90 * M, timesWatched: 0, ...state }, ...more,
});
const series = (id, minutes, watched, state = {}) => item(id, minutes, { duration: 40 * M, watched, ...state }, { type: "series", name: "Slow Rivers" });

function device({ library = [], metas = {}, old = [], known = {}, skew = 0 } = {}) {
  const dev = {
    library, metas, lookups: [], probes: 0, settings: { watchStats: true }, viewer: { id: "main" }, raw: [], profiles: false, loaded: "ok", onItsWay: false,
    online: true, markers: new Map(), theirs: new Set(), old,
  };
  const io = diaryHost({
    now: () => T, settings: () => dev.settings, viewers: () => ({ current: () => dev.viewer }), adultTitleClass: veraAdultTitleClass, watch: () => watch,
    search: () => ({ libraryState: () => dev.loaded, libraryOnItsWay: () => dev.onItsWay }), stremio: () => ({ on: () => dev.profiles }),
    viewerLibrary: () => ({ raw: (uid) => { dev.raw.push(uid); return new Map(dev.library.map((one) => [one._id, one])); }, mine: (id) => !dev.theirs.has(id) }),
    stats: () => ({ device: () => "phone", veraForget() {}, veraCutover() {}, veraOld: (id) => (id === "main" ? dev.old : []) }),
  });
  const watch = createWatch({}), parts = { queue: { add() {} } };
  parts.store = createDiaryStore(io.host, parts);
  parts.metaFetch = {
    facts: createStatsMetaFetch(io.host, parts).facts,
    async meta(type, id, { why, signal }) { dev.lookups.push(id); assert.equal(why, "import"); const one = dev.metas[id]; return (typeof one === "function" ? await one(signal) : one) || null; },
    json: async () => { dev.probes++; return dev.online ? { id: "cinemeta" } : null; },
  };
  parts.series = { known: (id) => known[id] };
  parts.sync = {
    marker: async (viewer, name) => {
      const times = (await parts.store.family(viewer)).map((id) => dev.markers.get(`${id} ${name}`) || 0);
      return times.every(Boolean) ? Math.max(...times) : 0;
    },
    ownMarker: async (viewer, name) => dev.markers.get(`${viewer} ${name}`) || 0,
    mark: async (viewer, name) => { if (dev.noMark) return { at: 0, first: false }; dev.markers.set(`${viewer} ${name}`, T); return { at: T, first: true }; },
  };
  const imports = createStatsImport(io.host, parts);
  return Object.assign(dev, io, parts, {
    imports,
    marked: () => dev.markers.has("main import"),
    lines: async () => (await parts.store.lines("main")).filter((row) => !C.isTombstone(row)).sort((a, b) => a.rawId.localeCompare(b.rawId, "en", { numeric: true })),
    watched: (start, titleId, more = {}) => parts.store.patchSession("main", C.rawSession("phone", start, titleId + (more.episode ?? "")), {
      titleId, type: "movie", name: "Quiet Harbour", day: "2026-12-20", start, end: start + 10 * M, seconds: 600, finished: false, adult: "clean", ...more,
    }),
    async start() { await parts.store.setMeta("skew", skew); return dev; },
  });
}
const only = (rows, ...keys) => rows.map((row) => keys.map((key) => row[key]));

describe("the library", () => {
  test("a film is one line, and a series one for each episode, whose seconds add up", async () => {
    const meta = show(SHOW, 5), dev = await device({
      library: [item(FILM, 100, { timesWatched: 1 }), series(SHOW, 100, seen(meta, 3)), item("tt99999902", 4), item("tt99999903", 90, {}, { type: "channel" })],
      metas: { [FILM]: film(), [SHOW]: meta },
    }).start();
    assert.deepEqual(await dev.imports.importTitles(), { added: 2, done: true });
    const lines = await dev.lines();
    assert.deepEqual(only(lines, "titleId", "season", "episode", "seconds", "finished"), [
      [FILM, undefined, undefined, 6000, true], [SHOW, 1, 1, 2000, true], [SHOW, 1, 2, 2000, true], [SHOW, 1, 3, 2000, true],
    ]);
    assert.deepEqual(only(lines.slice(0, 2), "source", "adult", "day", "start", "end", "year", "name", "rawId"), [
      ["estimated", "clean", "", 0, 0, 2001, "Quiet Harbour", `import:${FILM}`], ["estimated", "clean", "", 0, 0, 2010, "Slow Rivers", `import:${SHOW}:1:1`],
    ]);
    assert.deepEqual([dev.marked(), await dev.store.meta("import:main"), dev.raw], [true, null, [undefined, undefined]]);
    dev.lookups.length = 0;
    assert.deepEqual([await dev.imports.importTitles(), dev.lookups], [{ added: 0, done: true }, []], "once per viewer");
  });

  test("a whole season marked by hand is one line with the time there is, and so is a series nobody knows the episodes of", async () => {
    const meta = show(SHOW, 10), other = show(SPLIT, 3), dev = await device({
      library: [series(SHOW, 60, seen(meta, 10)), series(SPLIT, 90, "broken")], metas: { [SHOW]: meta, [SPLIT]: other },
    }).start();
    await dev.imports.importTitles();
    assert.deepEqual(only(await dev.lines(), "titleId", "episode", "seconds", "finished"), [[SHOW, undefined, 3600, false], [SPLIT, undefined, 5400, false]]);
  });

  test("the year: a film's is that of its last play, a series' only when it was added in it too", async () => {
    const now = new Date(T).getFullYear(), at = (year) => new Date(year, 5, 1).toISOString(), [A, B, D] = ["tt99999921", "tt99999922", "tt99999923"];
    const dated = (one, added, last) => ({ ...one, ...(added && { _ctime: at(added) }), state: { ...one.state, lastWatched: last ? at(last) : null } });
    const meta = (id) => show(id, 2), shows = Object.fromEntries([SHOW, SPLIT, D].map((id) => [id, meta(id)]));
    const dev = await device({
      library: [
        dated(item(FILM, 100, { timesWatched: 1 }), now - 3, now - 1), dated(item(A, 100, { timesWatched: 1 }), now - 1, 0), dated(item(B, 30), now, now),
        dated(series(SHOW, 80, seen(shows[SHOW], 2)), now - 1, now - 1), dated(series(SPLIT, 80, seen(shows[SPLIT], 2)), now - 2, now - 1), dated(series(D, 80, seen(shows[D], 2)), 0, now),
      ], metas: { [FILM]: film(), [A]: film(A), [B]: film(B), ...shows },
    }).start();
    await dev.imports.importTitles();
    const years = async () => Object.fromEntries((await dev.imports.imported("main")).counted.map((row) => [row.titleId, row.years]));
    assert.deepEqual(await years(), { [FILM]: { [now - 1]: 6000 }, [A]: undefined, [B]: { [now]: 1800 }, [SHOW]: { [now - 1]: 2400 }, [SPLIT]: undefined, [D]: undefined });
    assert.equal((await dev.lines()).some((row) => "years" in row), false, "it is never stored");
    dev.library = dev.library.map((one) => ({ ...one, state: { ...one.state, lastWatched: at(now + 2) } }));
    assert.deepEqual((await years())[B], { [now]: 1800 }, "nothing was watched after it was imported");
    dev.library = [];
    assert.deepEqual(Object.values(await years()).filter(Boolean), [], "the library isn't here");
  });

  test("the year of an import stays when its film is played again later", async () => {
    const dev = await device({ library: [item(FILM, 100, { timesWatched: 1 })], metas: { [FILM]: film() } }).start();
    await dev.imports.importTitles();
    await dev.watched(T - DAY, FILM);
    const { counted, covered } = await dev.imports.imported("main");
    assert.deepEqual([counted, only(covered, "titleId", "years")], [[], [[FILM, { [new Date(T - 30 * DAY).getFullYear()]: 6000 }]]]);
  });

  test("odd seconds: none is lost", async () => {
    const meta = show(SHOW, 7), dev = await device({ library: [series(SHOW, 0, seen(meta, 7), { overallTimeWatched: 16_801_000 })], metas: { [SHOW]: meta } }).start();
    await dev.imports.importTitles();
    const seconds = (await dev.lines()).map((row) => row.seconds);
    assert.deepEqual([seconds, seconds.reduce((a, b) => a + b, 0)], [[2401, 2400, 2400, 2400, 2400, 2400, 2400], 16801]);
  });

  test("an addon's own video ids are kept", async () => {
    const meta = show(SHOW, 2, { videos: [1, 2].map((n) => ({ id: `other:${n}`, season: 1, episode: n, released: "2010-01-01" })) });
    const dev = await device({ library: [series(SHOW, 80, seen(meta, 2))], metas: { [SHOW]: meta } }).start();
    await dev.imports.importTitles();
    assert.deepEqual(only(await dev.lines(), "rawId", "videoId"), [[`import:${SHOW}:1:1`, "other:1"], [`import:${SHOW}:1:2`, "other:2"]]);
  });

  test("not loaded yet, empty, or a Stremio profile that isn't known: nothing, and no marker", async () => {
    for (const change of [{ loaded: "loading" }, { onItsWay: true }, { library: [] }, { profiles: true }, { settings: { watchStats: false } }, { viewer: null }]) {
      const dev = Object.assign(await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start(), change);
      assert.deepEqual([await dev.imports.importTitles(), dev.markers.size, dev.lookups], [{ added: 0, done: false }, 0, []], JSON.stringify(change));
    }
  });

  test("the viewer's own: of a Stremio profile, or without profiles what isn't another viewer's", async () => {
    const dev = await device({ library: [item(FILM, 100), item("tt99999902", 100)], metas: { [FILM]: film(), tt99999902: film("tt99999902") } }).start();
    dev.theirs.add("tt99999902");
    await dev.imports.importTitles();
    assert.deepEqual(only(await dev.lines(), "titleId"), [[FILM]]);
    const profile = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    Object.assign(profile, { profiles: true, viewer: { id: "main", stremioId: "u1" } });
    profile.theirs.add(FILM);
    await profile.imports.importTitles();
    assert.deepEqual([profile.raw[0], (await profile.lines()).length], ["u1", 1]);
  });

  test("an 18+ title is kept as one, and never waits to be sent", async () => {
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film(FILM, { adult: true }) } }).start();
    await dev.imports.importTitles();
    assert.deepEqual([only(await dev.lines(), "adult"), (await dev.store.waiting(10)).length], [[["adult"]], 0]);
  });
});

describe("a run that doesn't get to the end", () => {
  test("300 lookups a run, carried on by the next one", async () => {
    const ids = Array.from({ length: 320 }, (_, i) => `tt88${String(i).padStart(6, "0")}`);
    const dev = await device({ library: ids.map((id) => item(id, 100)), metas: Object.fromEntries(ids.map((id) => [id, film(id)])) }).start();
    assert.deepEqual([await dev.imports.importTitles(), dev.marked()], [{ added: 300, done: false }, false]);
    dev.imports.reset(); // the app starts again
    assert.deepEqual([await dev.imports.importTitles(), dev.lookups.length, (await dev.lines()).length], [{ added: 20, done: true }, 320, 320]);
  });

  test("a title nobody knows is a line without details after three launches, and the recorder looks again", async () => {
    const dev = await device({ library: [item(FILM, 100), item("tt99999902", 100)], metas: { [FILM]: film() } }).start();
    for (const added of [1, 0]) {
      assert.deepEqual(await dev.imports.importTitles(), { added, done: false });
      assert.deepEqual(await dev.imports.importTitles(), { added: 0, done: false }, "once a launch");
      dev.imports.reset();
    }
    assert.deepEqual(await dev.imports.importTitles(), { added: 0, done: false });
    assert.deepEqual([await dev.imports.importTitles(), dev.lookups.filter((id) => id !== FILM).length], [{ added: 1, done: true }, 3]);
    const line = (await dev.lines()).find((row) => row.titleId === "tt99999902");
    assert.deepEqual([line.adult, line.seconds, (await dev.store.pending()).map((row) => row.titleId)], ["legacy", 6000, ["tt99999902"]]);
  });

  test("offline: a run counts for none of them, and stops early", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `tt88${String(i).padStart(6, "0")}`);
    const dev = await device({ library: ids.map((id) => item(id, 100)) }).start();
    dev.online = false;
    for (let i = 0; i < 4; i++) assert.deepEqual(await dev.imports.importTitles(), { added: 0, done: false });
    assert.deepEqual([dev.lookups.length, await dev.lines(), await dev.store.meta("import:main")], [4, [], null]);
    // Also when it goes offline halfway
    const later = await device({ library: ids.slice(0, 4).map((id) => item(id, 100)), metas: { [ids[0]]: film(ids[0]), [ids[1]]: film(ids[1]) } }).start();
    later.metas[ids[2]] = () => { later.online = false; return null; };
    assert.deepEqual(await later.imports.importTitles(), { added: 2, done: false });
    assert.deepEqual(await later.store.meta("import:main"), { [ids[0]]: "done", [ids[1]]: "done" });
  });

  test("a series that broke off halfway is finished as it was begun", async () => {
    const meta = show(SHOW, 4), dev = await device({ library: [series(SHOW, 160, seen(meta, 4))], metas: { [SHOW]: meta } }).start();
    const { patchSession } = dev.store;
    let times = 0;
    dev.store.patchSession = async (...about) => (++times === 3 ? "refused" : patchSession(...about));
    assert.deepEqual(await dev.imports.importTitles(), { added: 0, done: false });
    dev.store.patchSession = patchSession;
    dev.metas[SHOW] = null;
    dev.library[0].state.watched = "";
    assert.deepEqual(await dev.imports.importTitles(), { added: 1, done: true });
    assert.deepEqual([only(await dev.lines(), "rawId", "seconds"), dev.lookups.length], [[1, 2, 3, 4].map((n) => [C.rawImport(SHOW, 1, n), 2400]), 1]);
  });

  test("another viewer, an account switch or Watch stats off in the middle: nothing more is written, and no marker", async () => {
    for (const stop of [(dev) => { dev.viewer = { id: "other" }; }, (dev) => dev.imports.reset(), (dev) => { dev.settings.watchStats = false; }]) {
      const dev = device({ library: [item(FILM, 100), item("tt99999902", 100)], metas: { tt99999902: film("tt99999902") } });
      dev.metas[FILM] = async () => { stop(dev); return film(); };
      await dev.start();
      assert.equal((await dev.imports.importTitles()).done, false);
      assert.deepEqual([await dev.lines(), dev.markers.size], [[], 0]);
      // While the last line is written, or while it is looked up whether all was deleted
      for (const [method, answer] of [["patchSession", "saved"], ["cutOf", T]]) {
        const late = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
        late.store[method] = async () => { stop(late); return answer; };
        assert.equal((await late.imports.importTitles()).done, false);
        // (what was chosen is kept from before the first write, and isn't done)
        assert.deepEqual([Array.isArray((await late.store.meta("import:main"))?.[FILM]), late.markers.size], [method === "patchSession", 0], method);
      }
    }
  });

  test("closed right after the one line of a series: its episodes, known by then, don't come on top", async () => {
    const meta = show(SHOW, 4), dev = await device({ library: [series(SHOW, 160, "broken")], metas: { [SHOW]: meta } }).start();
    const { patchSession, setMeta } = dev.store;
    let closed = false;
    dev.store.patchSession = async (...line) => { const out = await patchSession(...line); closed = true; return out; };
    dev.store.setMeta = async (...what) => !closed && setMeta(...what);
    assert.equal((await dev.imports.importTitles()).done, false);
    Object.assign(dev.store, { patchSession, setMeta });
    dev.library[0].state.watched = seen(meta, 4);
    dev.imports.reset();
    assert.equal((await dev.imports.importTitles()).done, true);
    assert.deepEqual(only(await dev.lines(), "rawId", "seconds"), [[`import:${SHOW}`, 9600]]);
  });

  test("the viewer changed during a run: the new one's own starts after it", async () => {
    const dev = device({ library: [item(FILM, 100)], metas: {} });
    let asked;
    dev.metas[FILM] = async () => { delete dev.metas[FILM]; dev.metas[FILM] = film(); dev.viewer = { id: "other" }; asked = dev.imports.importTitles(); return film(); };
    await dev.start();
    assert.deepEqual([await dev.imports.importTitles(), await dev.lines()], [{ added: 0, done: false }, []]);
    assert.deepEqual([await asked, (await dev.store.lines("other")).length, [...dev.markers.keys()]], [{ added: 1, done: true }, 1, ["other import"]]);
  });

  test("two at once are one run", async () => {
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    const [a, b] = await Promise.all([dev.imports.importTitles(), dev.imports.importTitles()]);
    assert.deepEqual([a, b, dev.lookups], [{ added: 1, done: true }, { added: 1, done: true }, [FILM]]);
  });

  test("the marker couldn't be kept: not done, and nothing is looked up twice", async () => {
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    dev.noMark = true;
    assert.deepEqual(await dev.imports.importTitles(), { added: 1, done: false });
    dev.noMark = false;
    assert.deepEqual([await dev.imports.importTitles(), dev.lookups], [{ added: 0, done: true }, [FILM]]);
  });
});

describe("what was deleted stays so", () => {
  test("a deleted estimate isn't written again", async () => {
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    await dev.imports.importTitles();
    await dev.store.remove("main", [C.rawImport(FILM)]);
    dev.markers.clear();
    assert.deepEqual([await dev.imports.importTitles(), await dev.lines()], [{ added: 1, done: true }, []]);
  });

  test("after a Delete all nothing is imported", async () => {
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    await dev.store.deleteAll("main");
    assert.deepEqual([await dev.imports.importTitles(), dev.lookups, await dev.lines(), dev.marked()], [{ added: 0, done: true }, [], [], true]);
  });

  test("Remove import: the estimates go, what was watched and rated stays, also while a run is going on", async () => {
    const meta = show(SHOW, 3), dev = await device({ library: [item(FILM, 100), series(SHOW, 120, seen(meta, 3))], metas: { [FILM]: film(), [SHOW]: meta } }).start();
    await dev.watched(T - DAY, FILM);
    await dev.store.patchOpinion("main", C.rawOpinion(FILM), { opinion: "like", titleId: FILM, type: "movie", name: "Quiet Harbour", adult: "clean" });
    await dev.imports.importTitles();
    assert.equal((await dev.lines()).length, 6);
    assert.equal(await dev.imports.remove("main"), true);
    assert.deepEqual([(await dev.lines()).map((row) => row.source).sort(), await dev.imports.importTitles()], [["opinion", "vera"], { added: 0, done: true }]);

    const busy = device({ library: [item(FILM, 100), item("tt99999902", 100)], metas: { tt99999902: film("tt99999902") } });
    let removing;
    busy.metas[FILM] = async () => { removing = busy.imports.remove("main"); await new Promise((r) => setTimeout(r, 20)); return film(); };
    await busy.start();
    await busy.imports.importTitles();
    assert.deepEqual([await removing, await busy.lines(), busy.marked()], [true, [], true]);
  });

  test("a Remove on another device ends the run here", async () => {
    const ids = ["tt99999960", "tt99999961", "tt99999962"];
    const other = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    await other.imports.importTitles();
    await other.imports.remove("main");
    // Halfway: what it added goes too, though the other device never had it
    for (const when of ["halfway", "at the next launch"]) {
      const late = device({ library: ids.map((id) => item(id, 100)), metas: Object.fromEntries(ids.map((id) => [id, film(id)])) });
      if (when === "halfway") late.metas[ids[1]] = async () => { for (const [key, at] of other.markers) late.markers.set(key, at); return film(ids[1]); };
      await late.start();
      const first = await late.imports.importTitles();
      if (when !== "halfway") {
        assert.deepEqual([first.added, (await late.lines()).length], [3, 3]);
        for (const [key, at] of other.markers) late.markers.set(key, at);
        assert.equal((await late.imports.importTitles()).done, true);
      }
      assert.deepEqual([await late.lines(), await late.store.meta("import:main")], [[], null], when);
    }
    const dev = device({ library: ids.map((id) => item(id, 100)), metas: Object.fromEntries(ids.map((id) => [id, film(id)])) });
    dev.metas[ids[1]] = async () => {
      dev.markers.set("main import", T);
      await dev.store.remove("main", (await dev.lines()).map((row) => row.rawId));
      return film(ids[1]);
    };
    await dev.start();
    assert.deepEqual([(await dev.imports.importTitles()).added, await dev.lines()], [1, []]);
  });

  test("Remove doesn't wait for a lookup that is still in line", async () => {
    const dev = device({ library: [item(FILM, 100)], metas: {} });
    let asks;
    const asked = new Promise((resolve) => { asks = resolve; });
    dev.metas[FILM] = (signal) => new Promise((resolve) => { signal.addEventListener("abort", () => resolve(null)); asks(); });
    await dev.start();
    const run = dev.imports.importTitles();
    await asked;
    assert.deepEqual([await dev.imports.remove("main"), await run, await dev.lines()], [true, { added: 0, done: false }, []]);
  });

  test("a viewer merged in after a Remove: this one's library isn't imported again, and theirs stays until it's removed too", async () => {
    for (const relaunch of [true, false]) {
      const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film(), tt99999902: film("tt99999902") } }).start();
      await dev.store.patchSession("kid", C.rawImport(SHOW, 1, 1), { titleId: SHOW, type: "series", name: "Slow Rivers", season: 1, episode: 1, day: "", start: 0, end: 0, seconds: 2400, finished: true, adult: "clean", source: "estimated" });
      dev.markers.set("kid import", T);
      await dev.imports.importTitles();
      assert.equal(await dev.imports.remove("main"), true);
      dev.library.push(item("tt99999902", 100));
      await dev.store.merged("kid", "main");
      if (relaunch) dev.imports.reset();
      assert.deepEqual([await dev.imports.importTitles(), only(await dev.lines(), "rawId"), (await dev.imports.imported("main")).counted.length], [{ added: 0, done: true }, [[`import:${SHOW}:1:1`]], 1]);
      assert.deepEqual([await dev.imports.remove("main"), await dev.lines()], [true, []]);
    }
  });

  test("a line of another device that comes in after a Remove counts nowhere", async () => {
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() } }).start();
    await dev.imports.importTitles();
    const [line] = await dev.lines();
    await dev.imports.remove("main");
    await dev.store.patchSession("main", C.rawImport(SHOW), { ...line, id: undefined, rawId: undefined, titleId: SHOW });
    assert.deepEqual([(await dev.lines()).length, await dev.imports.imported("main")], [1, { counted: [], covered: [] }]);
    dev.imports.reset();
    await dev.imports.importTitles();
    assert.deepEqual(await dev.lines(), [], "gone at the next launch");
  });

  test("a Remove that couldn't be saved is done later, and nothing is imported before it", async () => {
    const dev = await device({ library: [item(FILM, 100), item("tt99999902", 100)], metas: { [FILM]: film() } }).start();
    await dev.imports.importTitles();
    dev.noMark = true;
    assert.deepEqual([await dev.imports.remove("main"), await dev.imports.importTitles(), (await dev.lines()).length], [false, { added: 0, done: false }, 1]);
    dev.noMark = false;
    dev.metas.tt99999902 = film("tt99999902");
    assert.deepEqual([await dev.imports.importTitles(), await dev.lines(), dev.marked()], [{ added: 0, done: true }, [], true]);
  });
});

describe("what the diary covers", () => {
  const verdict = { splitId: SPLIT, parentId: SHOW, parentName: "Slow Rivers", season: 2, videoId: `${SHOW}:2:1`, map: { [`${SPLIT}:1:1`]: `${SHOW}:2:1`, [`${SPLIT}:1:2`]: `${SHOW}:2:2` } };
  const episode = (id, season, n) => ({ titleId: id, type: "series", name: "Slow Rivers", season, episode: n });
  const names = ({ counted, covered }) => [counted, covered].map((rows) => rows.map((row) => row.rawId).sort());

  test("an import counts until its film or episode is watched here", async () => {
    const meta = show(SHOW, 2), whole = show(SPLIT, 9);
    const dev = await device({ library: [item(FILM, 100), series(SHOW, 80, seen(meta, 2)), series(SPLIT, 30, seen(whole, 9))], metas: { [FILM]: film(), [SHOW]: meta, [SPLIT]: whole } }).start();
    assert.deepEqual(names(await dev.imports.imported("main")), [[], []]);
    await dev.imports.importTitles();
    assert.equal((await dev.imports.imported("main")).counted.length, 4);
    await dev.watched(T - DAY, SHOW, episode(SHOW, 1, 2));
    await dev.watched(T - 2 * DAY, SPLIT, episode(SPLIT, 1, 7));
    assert.deepEqual(names(await dev.imports.imported("main")), [[`import:${FILM}`, `import:${SHOW}:1:1`], [`import:${SHOW}:1:2`, `import:${SPLIT}`]]);
  });

  test("two devices chose differently for one series: its time counts once", async () => {
    const meta = show(SHOW, 4), put = (dev, rows) => Promise.all(rows.map(({ id, rawId, viewer, ...fields }) => dev.store.patchSession("main", rawId, fields)));
    const a = await device({ library: [series(SHOW, 160, "broken")], metas: { [SHOW]: meta } }).start();
    const b = await device({ library: [series(SHOW, 160, seen(meta, 4))], metas: { [SHOW]: meta } }).start();
    for (const dev of [a, b]) await dev.imports.importTitles();
    const [whole, episodes] = [await a.lines(), await b.lines()];
    await put(a, episodes);
    await put(b, whole);
    const four = [1, 2, 3, 4].map((n) => `import:${SHOW}:1:${n}`);
    for (const dev of [a, b]) assert.deepEqual(names(await dev.imports.imported("main")), [four, [`import:${SHOW}`]]);
    // One of them is deleted, with what it covers: the whole title doesn't come back for it
    await a.store.remove("main", [four[0], ...(await a.imports.tombsForLine(episodes[0], false))]);
    assert.deepEqual(names(await a.imports.imported("main")), [four.slice(1), []]);
  });

  test("a series of which only some episodes were written hides nothing of the import another device made of it whole", async () => {
    const meta = show(SHOW, 10), dev = await device({ library: [series(SHOW, 400, seen(meta, 10))], metas: { [SHOW]: meta } }).start();
    // (another device's import is there after the second line: the title is finished all the same)
    const { patchSession } = dev.store;
    let lines = 0;
    dev.store.patchSession = async (...line) => { if (++lines === 2) dev.markers.set("main import", T); return patchSession(...line); };
    await dev.imports.importTitles();
    assert.equal((await dev.lines()).length, 10);
    const whole = { ...(await dev.lines())[0], id: undefined, rawId: undefined, season: undefined, episode: undefined, seconds: 24000, finished: false };
    await patchSession("main", C.rawImport(SHOW), whole);
    const time = async () => (await dev.imports.imported("main")).counted.map((row) => row.seconds).reduce((a, b) => a + b, 0);
    assert.deepEqual([await time(), (await dev.imports.imported("main")).counted.length], [24000, 10]);
    // Closed after three
    await dev.store.remove("main", ...(await dev.lines()).filter((row) => row.episode > 3).map((row) => [row.rawId]));
    assert.deepEqual([await time(), names(await dev.imports.imported("main"))[0]], [24000, [`import:${SHOW}`]]);
  });

  test("a split's episode covers the whole show's import, and the other way round", async () => {
    const dev = await device({ known: { [SPLIT]: verdict } }).start();
    const put = (id, season, n) => dev.store.patchSession("main", C.rawImport(id, season, n), { ...episode(id, season, n), day: "", start: 0, end: 0, seconds: 900, finished: true, adult: "clean", source: "estimated" });
    await put(SHOW, 2, 1);
    await put(SPLIT, 1, 2);
    await put(SHOW, 1, 1);
    await dev.watched(T - DAY, SPLIT, episode(SPLIT, 1, 1));
    await dev.watched(T - 2 * DAY, SHOW, episode(SHOW, 2, 2));
    assert.deepEqual(names(await dev.imports.imported("main")), [[`import:${SHOW}:1:1`], [`import:${SHOW}:2:1`, `import:${SPLIT}:1:2`]]);
  });

  test("deleting a line takes along the estimates it covered, or they would count again", async () => {
    const dev = await device({ known: { [SPLIT]: verdict }, old: [{ v: 1, since: T - 90 * DAY, days: {}, titles: { [SPLIT]: { n: "Slow Rivers 2", type: "series", s: 900 } } }] }).start();
    await dev.store.patchSession("main", C.rawImport(SHOW, 2, 1), { ...episode(SHOW, 2, 1), day: "", start: 0, end: 0, seconds: 900, finished: true, adult: "clean", source: "estimated" });
    await dev.watched(T - DAY, SPLIT, episode(SPLIT, 1, 1));
    const [line] = (await dev.lines()).filter((row) => row.source === "vera");
    const raws = await dev.imports.tombsForLine(line, false);
    for (const raw of [`import:${SPLIT}:1:1`, `import:${SPLIT}`, `import:${SHOW}:2:1`, `import:${SHOW}`, `again-import:${SHOW}:2:1`]) assert.ok(raws.includes(raw), raw);
    assert.deepEqual(raws.filter((raw) => raw.startsWith("legacy:")), [], "the old total stays while the title has another line");
    const last = await dev.imports.tombsForLine(line, true);
    assert.deepEqual(last.filter((raw) => raw.startsWith("legacy:")).sort(), [`legacy:${SHOW}`, `legacy:${SPLIT}`]);
    assert.equal(new Set(last).size, last.length);
    await dev.store.remove("main", [line.rawId, ...last]);
    assert.deepEqual([await dev.lines(), names(await dev.imports.imported("main")), await dev.imports.legacyLines("main")], [[], [[], []], []]);
  });
});

describe("Vera's old totals", () => {
  const day = (n) => new Date(T - n * DAY).toISOString().slice(0, 10);
  const phone = { v: 1, since: T - 90 * DAY, days: { [day(9)]: 600, [day(5)]: 300, [day(1)]: 999 }, titles: { [FILM]: { n: "Quiet Harbour", type: "movie", s: 999 } }, old: { day: day(5), titles: { [FILM]: { n: "Quiet Harbour", type: "movie", s: 700 } } } };
  const tv = { v: 1, since: T - 60 * DAY, days: { [day(9)]: 100.4, [day(1)]: 50 }, titles: { [FILM]: { n: "Quiet", type: "movie", s: 50 }, [SHOW]: { n: "Slow Rivers", type: "series", s: 80 }, none: { s: 5 } } };

  test("days: of each device those before its own first line, added up", async () => {
    const dev = await device({ old: [phone, tv] }).start();
    assert.deepEqual(await dev.imports.legacyDays("main"), { [day(9)]: 700, [day(1)]: 50 });
  });

  test("titles: as they were then, with the class the diary or the details give", async () => {
    const dev = await device({ old: [phone, tv], metas: { [FILM]: film(), [SHOW]: show(SHOW, 2, { adult: true }) } }).start();
    assert.deepEqual(only(await dev.imports.legacyLines("main"), "titleId", "name", "seconds", "adult", "source", "day"), [
      [FILM, "Quiet Harbour", 750, "legacy", "estimated", ""], [SHOW, "Slow Rivers", 80, "legacy", "estimated", ""],
    ]);
    for (let i = 0; i < 40 && Object.keys(await dev.store.meta("old-titles") || {}).length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(only(await dev.imports.legacyLines("main"), "titleId", "adult", "year"), [[FILM, "clean", 2001], [SHOW, "adult", 2010]]);
    assert.deepEqual(dev.lookups, [FILM, SHOW], "each once");
    dev.old = [{ ...phone, old: { ...phone.old, titles: { [FILM]: { s: 700 } } } }];
    assert.deepEqual(only(await dev.imports.legacyLines("main"), "titleId", "name", "seconds"), [[FILM, "Quiet Harbour", 700]], "a shared copy says the name once");
    dev.old = [phone, tv];
    await dev.store.patchSession("main", C.rawSession("tv", T - DAY, FILM), { titleId: FILM, type: "movie", name: "Quiet Harbour", day: day(1), start: T - DAY, end: T - DAY + 10 * M, seconds: 600, finished: false, adult: "adult" });
    assert.equal((await dev.imports.legacyLines("main"))[0].adult, "adult", "18+ wins over clean");
  });

  test("titles: how much of each was in which year", async () => {
    const [cut, began] = [new Date(T).getFullYear(), (year) => new Date(year, 5, 1).getTime()];
    const copy = (since, running, old) => ({
      v: 1, since: began(since), days: {}, titles: { [FILM]: { n: "Quiet Harbour", type: "movie", ...running } },
      ...(old && { old: { day: `${cut}-06-02`, titles: { [FILM]: old } } }),
    });
    const years = async (...old) => (await (await device({ old }).start()).imports.legacyLines("main")).map((row) => [row.seconds, row.years]);
    const known = { s: 1000, y: { [cut - 1]: 300.4, [cut]: 699.6 } };
    assert.deepEqual(await years(copy(cut - 1, known)), [[1000, { [cut - 1]: 300, [cut]: 700 }]], "no line there yet: as they are");
    assert.deepEqual(await years(copy(cut - 1, known, { s: 500 })), [[500, { [cut - 1]: 300, [cut]: 200 }]], "what the lines have since isn't in it");
    assert.deepEqual(await years(copy(cut - 1, { s: 1000, y: { [cut - 1]: 300, [cut + 1]: 700 } }, { s: 300 })), [[300, { [cut - 1]: 300 }]]);
    const only = { n: "Quiet Harbour", type: "movie", s: 500 };
    assert.deepEqual(await years({ ...copy(cut, {}, only), titles: {} }), [[500, { [cut]: 500 }]], "no room for it in the shared copy, but it began that year");
    assert.deepEqual(await years({ ...copy(cut - 1, {}, only), titles: {} }), [[500, undefined]], "it can't be said: All time only");
    assert.deepEqual(await years(copy(cut, { s: 1000, y: { [cut]: 1000 } }, { s: 500 }), copy(cut - 1, known)), [[1500, { [cut - 1]: 300, [cut]: 1200 }]], "devices add up");
  });

  test("their lookups: 100 a launch and never the library's, and three launches that say nothing are enough", async () => {
    const titles = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`tt8${String(i).padStart(7, "0")}`, { n: "Quiet Harbour", type: "movie", s: 600 }]));
    const dev = await device({ library: [item(FILM, 100)], metas: { [FILM]: film() }, old: [{ v: 1, since: T - 90 * DAY, days: {}, titles }] }).start();
    const launch = async () => {
      dev.imports.reset();
      [dev.lookups.length, dev.probes] = [0, 0];
      for (let round = 0; round < 2; round++) {
        await dev.imports.legacyLines("main");
        for (let was = -1; was !== dev.lookups.length;) { was = dev.lookups.length; await new Promise((r) => setTimeout(r, 15)); }
      }
      return dev.lookups.length + dev.probes;
    };
    dev.online = false;
    assert.equal(await launch(), 2 * 2, "offline it stops at the first, each time");
    dev.online = true;
    assert.equal(await launch(), 100);
    assert.deepEqual(await dev.imports.importTitles(), { added: 1, done: true });
    const asked = [];
    for (let n = 0; n < 9; n++) { asked.push(await launch()); }
    assert.equal(asked.at(-1), 0, String(asked));
    assert.equal((await dev.imports.legacyLines("main")).every((row) => row.adult === "legacy" && !("tries" in row)), true);
  });

  test("a deleted title is out, and after a Delete all so is what is from before it", async () => {
    const dev = await device({ old: [phone, tv] }).start();
    await dev.store.remove("main", [C.rawLegacy(FILM)]);
    assert.deepEqual(only(await dev.imports.legacyLines("main"), "titleId"), [[SHOW]]);
    await dev.store.deleteAll("main");
    assert.deepEqual([await dev.imports.legacyLines("main"), await dev.imports.legacyDays("main")], [[], {}]);
  });
});
