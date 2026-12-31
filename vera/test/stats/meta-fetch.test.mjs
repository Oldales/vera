// The stats' lookups: vera/stats/meta-fetch.js by the rules of vera/proofs/StatsFetchSpec.lean, on a clock that the test moves.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { veraAdultTitleClass, veraAdultTitleMarked } from "../../core/adult-safety.js";
import { veraDiaryContract as C } from "../../stats/contract.js";
import { createStatsMetaFetch } from "../../stats/meta-fetch.js";

const T = Date.UTC(2026, 11, 20, 20), S = 1000, M = 60 * S, { NUMBERS } = C;
const addon = (host, more = {}) => ({ transportUrl: `https://${host}/manifest.json`, manifest: { name: host, resources: ["meta"], types: ["movie", "series"], ...more } });
const film = (id, more = {}) => ({ id, type: "movie", name: "Film", ...more });

function world(t, { saved = null, addons = [addon("one.test")] } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const it = { clock: T, asked: [], meta: new Map(saved ? [["recent-fetches", saved]] : []), on: new Set(), most: 0, page: null, adult: false, logged: [], addons };
  // Each request waits for the test: it.answer(url, body)
  const host = {
    now: () => it.clock, log: (...args) => { it.logged.push(args.join(" ")); }, adultTitleClass: veraAdultTitleClass, pageState: () => it.page,
    search: () => ({ metaAddons: async () => it.addons, isAdultItem: (one) => veraAdultTitleMarked(one) || !!one?.adultAddon, allowAdult: () => it.adult }),
    addonServes: (manifest, _resource, type) => manifest.types.includes(type), metaUrl: (one, type, id) => one.transportUrl.replace("manifest.json", `meta/${type}/${id}.json`),
    fetch(url, { signal, headers }) {
      const one = { url, headers, at: it.clock };
      it.asked.push(one);
      it.on.add(one);
      it.most = Math.max(it.most, it.on.size);
      return new Promise((resolve, reject) => {
        const over = (body) => { it.on.delete(one); body(); };
        one.answer = (body, status = 200) => over(() => resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status })));
        one.fail = () => over(() => reject(new TypeError("Failed to fetch")));
        signal.addEventListener("abort", () => { one.stopped = true; over(() => reject(signal.reason)); });
        if (it.auto) it.auto(one);
      });
    },
  };
  const parts = { store: { meta: async (key) => it.meta.get(key) ?? null, setMeta: async (key, value) => { it.meta.set(key, value); return true; } } };
  const quiet = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  return Object.assign(it, {
    host, parts, quiet, fetch: createStatsMetaFetch(host, parts),
    /** Time goes by, a second at a time. */
    async pass(ms) {
      for (let left = ms; left > 0; left -= S) { it.clock += Math.min(left, S); t.mock.timers.tick(Math.min(left, S)); await quiet(); }
      await quiet();
    },
    urls: () => it.asked.map(({ url }) => url),
  });
}
/** The app has been up for a while. */
const up = async (t, options) => {
  const it = world(t, options);
  it.fetch.json("https://first.test/");
  await it.pass(20 * S);
  it.asked[0].answer({});
  await it.quiet();
  await it.pass(2 * M);
  it.asked.length = 0;
  it.most = 0;
  return it;
};
const later = (promise) => { const one = { answer: undefined }; promise.then((answer) => { one.answer = answer; }); return one; };

describe("the limits", () => {
  test("two at once, thirty in any minute, and all of them get their turn", async (t) => {
    const it = await up(t);
    const answers = Array.from({ length: 70 }, (_, n) => later(it.fetch.json(`https://x.test/${n}`)));
    await it.quiet();
    assert.equal(it.asked.length, NUMBERS.META_AT_ONCE);
    it.auto = (one) => setImmediate(() => one.answer({ url: one.url }));
    it.asked.slice().forEach((one) => one.answer({ url: one.url }));
    await it.quiet(); await it.quiet(); await it.quiet(); await it.quiet(); await it.quiet(); await it.quiet();
    await it.pass(3 * M);
    assert.equal(it.asked.length, 70);
    assert.deepEqual(answers.map((one) => one.answer?.url), Array.from({ length: 70 }, (_, n) => `https://x.test/${n}`));
    const times = it.asked.map((one) => one.at);
    for (const from of times) assert.ok(times.filter((at) => at >= from && at < from + M).length <= NUMBERS.META_PER_MINUTE);
    assert.ok(it.most <= NUMBERS.META_AT_ONCE);
  });

  test("the last minute's starts outlive the app, but not one that lies in the future", async (t) => {
    const it = world(t, { saved: [...Array.from({ length: 28 }, (_, n) => T - n * S), T + 60 * M, "x"] });
    it.auto = (one) => setImmediate(() => one.answer({}));
    for (let n = 0; n < 10; n++) it.fetch.json(`https://x.test/${n}`);
    await it.pass(20 * S);
    assert.equal(it.asked.length, 2);
    await it.pass(60 * S);
    assert.equal(it.asked.length, 10);
    const saved = it.meta.get("recent-fetches");
    assert.ok(saved.length <= 30 && saved.every((at) => at <= it.clock), "only those that can still count are kept");
  });

  test("nothing starts in the app's first seconds, nor while the page is loading", async (t) => {
    const it = world(t);
    it.fetch.json("https://x.test/1");
    await it.pass(13 * S);
    assert.equal(it.asked.length, 0);
    it.page = { catalogs: [{ content: null }, { content: { type: "Loading" } }] };
    await it.pass(30 * S);
    assert.equal(it.asked.length, 0);
    it.page = { catalogs: [{ content: null }, { content: { type: "Ready" } }] };
    await it.pass(3 * S);
    assert.equal(it.asked.length, 1);
    // Search has rows of pages; and an addon that never answers doesn't hold them for good
    it.page = { catalogs: [[{ content: { type: "Loading" } }]] };
    it.fetch.json("https://x.test/2");
    await it.pass(50 * S);
    assert.equal(it.asked.length, 1);
    await it.pass(15 * S);
    assert.equal(it.asked.length, 2);
  });

  test("nor while the app waits for something it shows, until a moment after it", async (t) => {
    const it = await up(t);
    let there;
    it.fetch.pageLoads("phone.billboard", new Promise((resolve) => { there = resolve; }));
    it.fetch.pageLoads("phone.stats", new Promise(() => {}));
    it.fetch.json("https://x.test/1");
    await it.pass(20 * S);
    assert.equal(it.asked.length, 0);
    there();
    const at = it.clock;
    await it.pass(6 * S);
    assert.equal(it.asked.length, 1);
    // The rows come around that call
    for (const later of [0, 1, 2, 3]) {
      let done;
      it.asked.at(-1).answer({});
      it.fetch.pageLoads("phone.airing", new Promise((resolve) => { done = resolve; }));
      it.fetch.json(`https://x.test/a${later}`);
      await it.pass((9 + later) * S);
      done();
      const over = it.clock;
      await it.pass(6 * S);
      assert.ok(it.asked.at(-1).at - over >= 3 * S, `${it.asked.at(-1).at - over} ms after it`);
    }
    it.asked.length = 1;
    assert.ok(it.asked[0].at - at >= 3 * S);
    it.fetch.pageLoads("phone.veraSearchList", new Promise(() => {}));
    it.fetch.pageLoads("phone.forYou", Promise.reject(new Error("no")));
    it.fetch.json("https://x.test/2");
    await it.pass(58 * S);
    assert.equal(it.asked.length, 1);
    await it.pass(10 * S);
    assert.equal(it.asked.length, 2, "a call that never ends is let go");
  });

  test("so many re-classified a start, so many posters a page", async (t) => {
    const it = await up(t);
    const [page, other] = [new AbortController().signal, new AbortController().signal];
    assert.deepEqual([it.fetch.budget("reclassify"), it.fetch.budget("poster", page), it.fetch.budget("import")], [20, 20, 30]);
    const all = [];
    for (let n = 0; n < 25; n++) {
      all.push(later(it.fetch.meta("movie", `tt${n}`, { why: "reclassify" })));
      all.push(later(it.fetch.json(`https://p.test/${n}`, { why: "poster", signal: page })));
    }
    assert.deepEqual([it.fetch.budget("reclassify"), it.fetch.budget("poster", page), it.fetch.budget("poster", other)], [0, 0, 20]);
    await it.quiet();
    assert.equal(all.filter((one) => one.answer === null).length, 10, "past it the answer is null at once");
  });
});

describe("who goes first, and who shares", () => {
  test("a line just played goes ahead of an import, first come first served otherwise", async (t) => {
    const it = await up(t);
    for (const n of [1, 2, 3, 4]) it.fetch.json(`https://x.test/import${n}`, { why: "import" });
    await it.quiet();
    it.fetch.json("https://x.test/record1", { why: "record" });
    it.fetch.json("https://x.test/again1", { why: "reclassify" });
    it.fetch.json("https://x.test/facts1", { why: "facts" });
    it.auto = (one) => setImmediate(() => one.answer({}));
    it.asked.slice().forEach((one) => one.answer({}));
    await it.pass(5 * S);
    assert.deepEqual(it.urls().map((url) => url.slice(15)), ["import1", "import2", "record1", "facts1", "import3", "import4", "again1"]);
  });

  test("two who ask for one title share it, and the second can bring it forward", async (t) => {
    const it = await up(t);
    it.fetch.json("https://x.test/a", { why: "import" });
    it.fetch.json("https://x.test/b", { why: "import" });
    it.fetch.json("https://x.test/c", { why: "import" });
    await it.quiet();
    const [one, two] = [later(it.fetch.meta("movie", "tt1", { why: "import" })), later(it.fetch.meta("movie", "tt1", { why: "record" }))];
    await it.quiet();
    it.asked[0].answer({});
    await it.quiet();
    assert.equal(it.asked[2].url, "https://one.test/meta/movie/tt1.json");
    it.asked[2].answer({ meta: film("tt1") });
    await it.quiet();
    assert.deepEqual([one.answer?.id, two.answer?.id, it.asked.filter(({ url }) => url.includes("tt1")).length], ["tt1", "tt1", 1]);
  });

  test("one who leaves doesn't take it from the other; when both do, it stops", async (t) => {
    const it = await up(t);
    const [a, b] = [new AbortController(), new AbortController()];
    const [one, two] = [later(it.fetch.json("https://x.test/a", { signal: a.signal })), later(it.fetch.json("https://x.test/a", { signal: b.signal }))];
    await it.quiet();
    a.abort();
    await it.quiet();
    assert.deepEqual([one.answer, two.answer, it.asked[0].stopped], [null, undefined, undefined]);
    b.abort();
    await it.quiet();
    assert.deepEqual([two.answer, it.asked[0].stopped, it.on.size], [null, true, 0]);
    assert.equal(await it.fetch.json("https://x.test/a", { signal: a.signal }), null);
    // One that still waits leaves the queue
    const c = new AbortController();
    it.fetch.json("https://x.test/1"); it.fetch.json("https://x.test/2");
    const gone = later(it.fetch.json("https://x.test/3", { signal: c.signal }));
    await it.quiet();
    c.abort();
    it.auto = (which) => setImmediate(() => which.answer({}));
    it.asked.forEach((which) => which.answer({}));
    await it.pass(5 * S);
    assert.deepEqual([gone.answer, it.urls().includes("https://x.test/3")], [null, false]);
    // … and takes no place in it
    it.auto = null;
    it.most = 0;
    for (const n of [4, 5, 6]) it.fetch.json(`https://x.test/${n}`);
    await it.pass(3 * S);
    assert.equal(it.most, 2);
  });

  test("another account: everything that waits answers null, and the places are free again", async (t) => {
    const it = await up(t);
    const all = [1, 2, 3, 4].map((n) => later(it.fetch.json(`https://x.test/${n}`)));
    await it.quiet();
    it.fetch.clear();
    await it.quiet();
    assert.deepEqual([all.map((one) => one.answer), it.on.size], [[null, null, null, null], 0]);
    const next = later(it.fetch.json("https://x.test/1"));
    await it.quiet();
    it.asked.at(-1).answer({ ok: 1 });
    await it.quiet();
    assert.deepEqual(next.answer, { ok: 1 });
  });
});

describe("an answer that doesn't come", () => {
  test("fails, says no, isn't JSON, or takes too long: null, and the next one starts", async (t) => {
    const it = await up(t);
    const all = [1, 2, 3, 4].map((n) => later(it.fetch.json(`https://x.test/${n}`)));
    await it.quiet();
    it.asked[0].fail();
    it.asked[1].answer({}, 500);
    await it.quiet();
    it.asked[2].answer("<html>");
    await it.pass(9 * S);
    assert.deepEqual([all.map((one) => one.answer), it.asked[3].stopped, it.on.size], [[null, null, null, null], true, 0]);
  });
});

describe("a title", () => {
  const ask = async (it, id = "tt1", type = "movie", bodies = []) => {
    const one = later(it.fetch.meta(type, id, { why: "record" }));
    it.auto = (request) => { const body = bodies.shift(); setImmediate(() => (body ? request.answer({ meta: body }) : request.fail())); };
    await it.pass(3 * S);
    return one.answer;
  };

  test("the account's addons one after the other, then Cinemeta", async (t) => {
    const it = await up(t, { addons: [addon("one.test"), addon("two.test", { types: ["series"] }), addon("three.test")] });
    const answer = await ask(it, "tt1", "movie", [film("tt2"), { id: "tt1", type: "movie", name: "", genres: [] }, film("tt1", { name: "Right" })]);
    assert.equal(answer.name, "Right", "neither another title nor a stub will do");
    assert.deepEqual(it.urls(), ["https://one.test/meta/movie/tt1.json", "https://three.test/meta/movie/tt1.json", "https://v3-cinemeta.strem.io/meta/movie/tt1.json"]);
  });

  test("Cinemeta isn't asked twice, nor for what it doesn't know", async (t) => {
    const it = await up(t, { addons: [addon("v3-cinemeta.strem.io")] });
    assert.equal(await ask(it), null);
    assert.equal(it.asked.length, 1);
    it.addons = [];
    assert.equal(await ask(it, "kitsu:1", "series"), null);
    assert.equal(await ask(it, "tt1", "channel"), null);
    assert.equal(it.asked.length, 1);
    assert.equal(await it.fetch.meta("", "tt1", {}), null);
  });

  test("18+ is found with 18+ off too; an 18+ addon is only asked with it on", async (t) => {
    const it = await up(t, { addons: [addon("adult.test", { adultAddon: true }), addon("one.test")] });
    const marked = await ask(it, "tt1", "movie", [film("tt1", { genres: ["Adult"], adult: true })]);
    assert.deepEqual([marked.adult, it.urls()], [true, ["https://one.test/meta/movie/tt1.json"]]);
    it.adult = true;
    const own = await ask(it, "tt3", "movie", [film("tt3")]);
    assert.deepEqual([own.adult, veraAdultTitleClass(own)], [true, "adult"]);
  });

  test("what a line keeps of it, from whatever form it has", async (t) => {
    const { facts } = world(t).fetch;
    assert.deepEqual(facts({ releaseInfo: "2019-2021", runtime: "58 min", cast: ["Robert Downey, Jr.", "B", "", "B", "C", "D"], director: "E, F", genres: ["Drama", "Crime", "War", "Noir"] }),
      { year: 2019, runtime: 58, cast: ["Robert Downey, Jr.", "B", "C"], directors: ["E", "F"], genres: ["Drama", "Crime", "War"] });
    assert.deepEqual(facts({ year: 1999, runtime: 130, links: [{ category: "Cast", name: "A" }, { category: "Directors", name: "E" }, { category: "Genres", name: "Drama" }, { category: "imdb", name: "8.1" }] }),
      { year: 1999, runtime: 130, cast: ["A"], directors: ["E"], genres: ["Drama"] });
    assert.deepEqual(["2h 10min", "2h", "1h30m", "95", "95 minutes", "", null, "soon"].map((runtime) => facts({ runtime }).runtime), [130, 120, 90, 95, 95, undefined, undefined, undefined]);
    assert.deepEqual(facts({ cast: null, director: null, genres: [{}], released: "2004-05-01T00:00:00Z" }), { year: 2004 });
    assert.deepEqual(facts({ cast: ["x".repeat(101)], releaseInfo: "TBA" }), {});
  });
});
