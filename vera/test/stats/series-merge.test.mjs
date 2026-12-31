// Split series: vera/stats/series-merge.js answers what the phone's VeraSeriesMerge.kt answers (VeraSeriesMergeTest.kt reads
// the same verdicts.json), and vera/stats/series-merge-client.js finds and keeps the verdicts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createSeriesMergeClient } from "../../stats/series-merge-client.js";
import { veraSeriesMerge as M } from "../../stats/series-merge.js";
import { repoRoot } from "../repo.mjs";

const read = (name) => JSON.parse(readFileSync(join(repoRoot, "vera/test/fixtures/series-merge", name), "utf8"));
const raw = (id) => read(`cinemeta-${id}.json`).meta;
const golden = read("verdicts.json");
const [MMPR, ZEO, GALAXY, SAMURAI, POKEMON, HORIZONS] = ["tt0106064", "tt0115319", "tt0175059", "tt1704503", "tt0168366", "tt26692417"];
const DAY = 86400000, NOW = Date.UTC(2026, 11, 20, 20);

describe("the rule", () => {
  test("every recorded show against every other one", () => {
    const shows = golden.shows.map((id) => M.showOf(raw(id), id));
    const found = shows.flatMap((split) => shows.flatMap((parent) => M.judge(split, parent) || []));
    assert.deepEqual(found.map(({ parentName, splitId: split, parentId: parent, videoId: video, season, map }) => ({ split, parent, season, video, map })), golden.verdicts);
    assert.deepEqual(found.map((v) => [v.splitId, v.season, v.parentName]).sort(), [
      [ZEO, 4, "Mighty Morphin Power Rangers"], [GALAXY, 7, "Mighty Morphin Power Rangers"], [SAMURAI, 18, "Mighty Morphin Power Rangers"], [HORIZONS, 20, "Pokémon"],
    ].sort());
    for (const { map } of found) assert.equal(new Set(Object.values(map)).size, Object.keys(map).length, "each episode once");
  });

  test("titles, names and days", () => {
    for (const { raw: title, words } of golden.titles) assert.deepEqual(M.normTitle(title), words, title);
    for (const { name, short } of golden.queries) assert.deepEqual(M.shortQueries(name), short, name);
    for (const { raw: day, day: at } of golden.days) assert.equal(M.dayOf(day), at, day);
  });

  test("the thresholds of the proof", () => {
    const counts = (splitEps, dated, matched, bothTitled, confirmed, parentEps, sameId = false) => M.accepts({ splitEps, dated, matched, bothTitled, confirmed, parentEps, sameId });
    assert.deepEqual([counts(11, 11, 11, 11, 10, 1019), counts(46, 46, 45, 44, 44, 1019), counts(11, 11, 9, 9, 9, 1019), counts(11, 11, 10, 5, 5, 1019)], [true, true, true, true]);
    for (const no of [[42, 42, 33, 33, 33, 1019], [250, 250, 250, 0, 0, 20000], [250, 250, 250, 3, 3, 20000], [3, 3, 3, 11, 10, 1019], [11, 11, 8, 11, 10, 1019], [11, 11, 11, 11, 5, 1019], [11, 11, 11, 5, 5, 1019], [11, 11, 11, 11, 10, 11], [11, 11, 11, 11, 10, 1019, true]]) {
      assert.equal(counts(...no), false, String(no));
    }
  });

  test("a year apart, and a word in common", () => {
    assert.equal(M.isParentCandidate("Power Rangers Lost Galaxy", 1999, "Mighty Morphin Power Rangers", 1993), true);
    assert.equal(M.isParentCandidate("Power Rangers Lost Galaxy", 1999, "Power Rangers Lightspeed Rescue", 2000), false);
    assert.equal(M.isParentCandidate("Lost Galaxy", 1999, "Pokémon", 1997), false);
    assert.equal(M.isParentCandidate("Power Rangers", null, "Power Rangers", 1993), false);
  });

  test("an answer that is no show at all", () => {
    for (const meta of [undefined, null, {}, { videos: "x" }, { videos: [null, {}, { id: 5 }, { id: "a", season: 1 }] }]) {
      const show = M.showOf(meta, "tt1");
      assert.deepEqual([show.eps, show.name, M.judge(show, M.showOf(raw(MMPR), MMPR)), M.judge(M.showOf(raw(ZEO), ZEO), show)], [[], "tt1", null, null]);
    }
  });
});

/** Cinemeta as it was recorded. down: addresses that don't answer. */
function device({ budget = () => 30, now = NOW, saved = {}, names = {} } = {}) {
  const dev = { clock: now, asked: [], down: new Set(), meta: { ...saved }, logged: [], names };
  const results = (query) => [MMPR, ZEO, GALAXY, SAMURAI, POKEMON, HORIZONS].map(raw).filter((one) => one.name.toLowerCase().includes(query.toLowerCase()))
    .map(({ id, name, year, releaseInfo }) => ({ id, type: "series", name, releaseInfo: releaseInfo || year }));
  const parts = {
    store: { meta: async (key) => structuredClone(dev.meta[key] ?? null), setMeta: async (key, value) => { dev.meta[key] = structuredClone(value); return true; } },
    metaFetch: {
      budget,
      async json(url, { why }) {
        assert.equal(why, "series");
        const path = decodeURIComponent(new URL(url).pathname.slice(1, -5));
        dev.asked.push(path);
        await dev.hold;
        if ([...dev.down].some((one) => path.includes(one))) return null;
        const [, id] = /^meta\/series\/(tt\d+)$/.exec(path) || [];
        if (!id) return { metas: results(path.split("search=")[1]) };
        try { return { meta: raw(id) }; } catch { return {}; }
      },
      async meta(_type, id) { return dev.names[id] ? { id, name: dev.names[id] } : null; },
    },
  };
  const client = createSeriesMergeClient({ now: () => dev.clock, log: (...args) => { dev.logged.push(args.join(" ")); } }, parts);
  return Object.assign(dev, { client, again: () => device({ budget, now: dev.clock, saved: dev.meta, names }) });
}
const title = (id) => { const { name, releaseInfo, year } = raw(id); return { id, name, year: Number(/\d{4}/.exec(releaseInfo || year)?.[0]) }; };
const parentsOf = (map) => Object.fromEntries([...map].map(([id, verdict]) => [id, verdict && verdict.parentId]));

describe("finding them", () => {
  test("by a shorter name, and the next season of the same show without another search", async () => {
    const dev = device();
    assert.equal(dev.client.known(GALAXY), undefined);
    assert.deepEqual(parentsOf(await dev.client.resolve([title(GALAXY)])), { [GALAXY]: MMPR });
    assert.deepEqual([dev.client.known(GALAXY).season, dev.client.known(GALAXY).map["tt0175059:1999:1"]], [7, "tt0106064:7:1"]);
    assert.ok(dev.asked.some((path) => path.includes("search=Power Rangers")));
    dev.asked.length = 0;
    await dev.client.resolve([title(ZEO)]);
    assert.deepEqual([dev.client.known(ZEO).parentId, dev.asked], [MMPR, [`meta/series/${ZEO}`]]);
  });

  test("the merged show itself is watched too: no search, and it isn't judged", async () => {
    const dev = device();
    assert.deepEqual(parentsOf(await dev.client.resolve([title(GALAXY), title(MMPR), { id: "xx1", name: "No" }])), { [GALAXY]: MMPR, [MMPR]: null });
    assert.deepEqual(dev.asked, [`meta/series/${GALAXY}`, `meta/series/${MMPR}`]);
  });

  test("it is there after a restart, with the name of the viewer's own addons", async () => {
    const dev = device({ names: { [MMPR]: " Power Rangers " } });
    await dev.client.resolve([title(GALAXY), title(POKEMON)]);
    const next = dev.again();
    assert.equal(next.client.known(GALAXY), undefined);
    await next.client.load();
    assert.deepEqual([next.client.known(GALAXY).parentName, next.client.known(POKEMON)], ["Power Rangers", null]);
    await next.client.resolve([title(GALAXY), title(POKEMON)]);
    assert.deepEqual(next.asked, []);
  });

  test("something didn't answer: nothing is kept, and it is tried again after the next start", async () => {
    for (const down of [`meta/series/${GALAXY}`, `meta/series/${MMPR}`, "search="]) {
      const dev = device();
      dev.down.add(down);
      assert.deepEqual([[...await dev.client.resolve([title(GALAXY)])], dev.client.known(GALAXY), dev.meta], [[], undefined, {}], down);
      const asked = dev.asked.length;
      await dev.client.resolve([title(GALAXY)]);
      assert.equal(dev.asked.length, asked, "not at every look");
      assert.deepEqual(parentsOf(await dev.again().client.resolve([title(GALAXY)])), { [GALAXY]: MMPR });
    }
  });

  test("looked at again when it is due, and what was known counts until then", async () => {
    const dev = device();
    await dev.client.resolve([title(GALAXY)]);
    dev.clock += 31 * DAY;
    const next = dev.again();
    next.down.add("meta/");
    await next.client.resolve([title(GALAXY)]);
    assert.ok(next.asked.length);
    assert.equal(next.client.known(GALAXY).parentId, MMPR);
    dev.clock -= 5 * DAY;
    const early = dev.again();
    await early.client.resolve([title(GALAXY)]);
    assert.deepEqual(early.asked, []);
  });

  test("another account: nothing of it stays, and what was on its way isn't kept", async () => {
    const dev = device();
    let go;
    dev.hold = new Promise((resolve) => { go = resolve; });
    const looking = dev.client.resolve([title(GALAXY)]);
    while (!dev.asked.length) await new Promise((r) => setImmediate(r));
    dev.client.clear();
    go();
    assert.deepEqual([[...await looking], dev.client.known(GALAXY), dev.meta], [[], undefined, {}]);
    assert.deepEqual(parentsOf(await dev.client.resolve([title(GALAXY)])), { [GALAXY]: MMPR });
  });

  test("it leaves half of the lookups to others", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let left = 15;
    const dev = device({ budget: () => left }), looking = dev.client.resolve([title(GALAXY)]);
    for (let i = 0; i < 5; i++) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(5000); }
    assert.deepEqual(dev.asked, []);
    left = 30;
    for (let i = 0; i < 5; i++) { await new Promise((r) => setImmediate(r)); t.mock.timers.tick(5000); }
    assert.deepEqual(parentsOf(await looking), { [GALAXY]: MMPR });
  });

  test("damaged saved verdicts are left out", async () => {
    const dev = device({ saved: { "series-merge": { [GALAXY]: { verdict: { splitId: "tt5" }, until: NOW + DAY }, [ZEO]: 5, [POKEMON]: { verdict: null, until: NOW + DAY } } } });
    await dev.client.load();
    assert.deepEqual([GALAXY, ZEO, POKEMON].map((id) => dev.client.known(id)), [undefined, undefined, null]);
  });
});
