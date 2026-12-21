// Search's plugin fixes after the REV 105 review: the original-language pre-warm, a person's grid that failed
// once, scoped grids without TMDB, a person's grid filters, a company named without an id, and typed search's
// rows on a kids profile while the verdicts come.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEngineViews } from "../../bridge/views.js";
import { runWithApiKeys, repoRoot } from "../repo.mjs";

const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
const plain = (v) => JSON.parse(JSON.stringify(v));

// veraSearch alone, with TMDB answered by [tmdb] (path, params) => body, or a throw for a failure
function search({ key = "test-key", tmdb = () => ({}), catalogItems = [{ id: "tt1", type: "movie", name: "Fallback" }] } = {}) {
  const calls = [];
  const ctx = {
    URL, AbortSignal, Date, setTimeout, clearTimeout,
    settings: { tmdbKey: key, watchStats: false },
    stats: { data: { genres: {} }, load() {} },
    store: { get: (_k, d) => d, set() {} },
    viewers: { key: (k) => "a:" + k, current: () => ({ id: "a" }) },
    viewerLibrary: { raw: () => new Map(), mine: () => true, on: () => false },
    viewerProgress: { apply: () => true },
    api: { phone: { veraKeep: async (a) => a, veraVerdict: () => true } },
    core: () => ({ getState: async () => ({ profile: { addons: [] } }), dispatch: async () => {} }),
    fetch: async (url) => {
      const u = new URL(url);
      calls.push(u);
      if (u.pathname.includes("/catalog/")) return { ok: true, json: async () => ({ metas: catalogItems }) };
      const path = u.pathname.replace(/^\/3\//, "");
      const params = Object.fromEntries(u.searchParams);
      let body;
      try { body = await tmdb(path, params); }
      catch (_) { return { ok: false, status: 503, json: async () => ({}) }; }
      if (body instanceof Response) return body;
      return { ok: true, json: async () => body };
    },
  };
  const a = source.indexOf("  const veraWatch = {"), b = source.indexOf("\n  const api = {", a);
  assert.ok(a >= 0 && b > a, "dxbi.plugin.js changed: veraSearch not found");
  const s = runWithApiKeys(source.slice(a, b) + "\nveraSearch", ctx);
  // (IMDb ids straight from TMDB's: no external_ids round trip)
  s.imdb = async (_media, id) => "tt" + id;
  return { s, calls, ctx };
}

const credit = (id, extra = {}) => ({ id, media_type: "movie", title: "Film " + id, release_date: "2001-01-01", vote_average: 7, vote_count: 500, popularity: 10, genre_ids: [18], ...extra });
const genres = { genres: [{ id: 18, name: "Drama" }] };
const person = { type: "all", person: { id: 7, name: "Someone" } };

test("a borrowed TMDB key is used without echoing malformed provider responses", async () => {
  const secret = "borrowed-private-key";
  const { s, ctx, calls } = search({ key: "", tmdb: () => new Response("Invalid credential " + secret) });
  ctx.settings.veraBorrowedKey = JSON.stringify({ account: "sam", tmdbKey: { v: secret, from: "Alex" } });
  ctx.cloudSync = { auth: () => ({ id: "sam", key: "session" }), isSignedOutKey: () => false };
  await assert.rejects(s.get("/movie/1"), { message: "TMDB returned an invalid response" });
  assert.equal(calls[0].searchParams.get("api_key"), secret);
});

test("warmLanguage asks TMDB (it called a hasKey that doesn't exist, so it never ran) and keeps the answer", async () => {
  let asked = 0;
  const { s } = search({ tmdb: (path) => { if (path.startsWith("find/")) { asked++; return { movie_results: [{ original_language: "ko" }] }; } return {}; } });
  assert.equal(await s.warmLanguage("tt123", "movie"), "ko");
  assert.equal(s.cachedLanguage("tt123", "movie"), "ko");
  assert.equal(await s.warmLanguage("tt123", "movie"), "ko");
  assert.equal(asked, 1);
  const { s: none } = search({ key: "" });
  assert.equal(await none.warmLanguage("tt123", "movie"), null);
});

test("a person's credits that failed once aren't kept as nothing: the grid says so, and asks again", async () => {
  let fail = true;
  const { s } = search({ tmdb: (path) => {
    if (path.startsWith("genre/")) return genres;
    if (path === "person/7/combined_credits") { if (fail) throw new Error("down"); return { cast: [credit(1), credit(2)], crew: [] }; }
    return {};
  } });
  const first = await s.browse(person, 1);
  assert.equal(first.items.length, 0);
  assert.match(first.failed, /TMDB/);
  assert.equal(first.total, null, "not \"0 titles\"");
  fail = false;
  const second = await s.browse(person, 1);
  assert.equal(second.failed, undefined);
  assert.deepEqual(plain(second.items).map((t) => t.id), ["tt1", "tt2"]);
});

test("a person named without an id: a failed search/person is an error, not an empty grid", async () => {
  const { s } = search({ tmdb: (path) => { if (path.startsWith("genre/")) return genres; if (path === "search/person") throw new Error("down"); return {}; } });
  const r = await s.browse({ type: "all", person: { name: "Someone" } }, 1);
  assert.match(r.failed, /TMDB/);
  // (personInfo, for the card, still just has nothing)
  assert.equal(await s.personInfo(null, "Someone"), null);
});

test("without a TMDB key a person's, company's or network's grid says so, and never shows Cinemeta's list", async () => {
  for (const f of [person, { type: "all", company: 420 }, { type: "series", network: 213 }, { type: "all", brandLookup: { kind: "studio", name: "A24" } }]) {
    const { s, calls } = search({ key: "" });
    const r = await s.browse(f, 1);
    assert.equal(r.needsTmdb, true, JSON.stringify(f));
    assert.match(r.failed, /TMDB key/);
    assert.equal(r.items.length, 0);
    assert.equal(calls.length, 0, "no catalog asked");
  }
});

test("with TMDB down a moment ago, a person's grid still asks TMDB (not the installed catalogs)", async () => {
  const { s, calls } = search({ tmdb: (path) => {
    if (path.startsWith("genre/")) return genres;
    if (path === "person/7/combined_credits") return { cast: [credit(1)], crew: [] };
    return {};
  } });
  s.tmdbFailedAt = Date.now();
  const r = await s.browse(person, 1);
  assert.deepEqual(plain(r.items).map((t) => t.id), ["tt1"]);
  assert.ok(!calls.some((u) => u.pathname.includes("/catalog/")));
});

// REV 175 review 2: New releases' fresh window is TMDB's alone (streaming, disc and episode dates). Without TMDB it
// says so instead of showing Cinemeta's Popular under "New releases".
const fresh = [
  { type: "movie", sort: "popular", recentDays: 60, fresh: true },
  { type: "series", sort: "popular", recentDays: 60, fresh: true },
  { type: "all", sort: "rated", recentDays: 60, fresh: true },
];

test("REV 175: New releases without a TMDB key say so and never show the installed catalogs", async () => {
  for (const f of fresh) {
    const { s, calls } = search({ key: "" });
    const r = await s.browse(f, 1);
    assert.equal(r.needsTmdb, true, JSON.stringify(f));
    assert.equal(r.items.length, 0);
    assert.equal(calls.length, 0, "no catalog asked");
  }
});

test("REV 175: New releases with TMDB down a moment ago still ask TMDB, and a failure says so", async () => {
  for (const f of fresh) {
    // TMDB answers again: its fresh list, never Cinemeta's
    const ok = search({ tmdb: (path) => {
      if (path.startsWith("genre/")) return genres;
      if (path.startsWith("discover/")) return { results: [credit(1)], total_pages: 1, total_results: 1 };
      return {};
    } });
    ok.s.tmdbFailedAt = Date.now();
    const r = await ok.s.browse(f, 1);
    assert.equal(r.failed, undefined, JSON.stringify(f));
    assert.ok(ok.calls.some((u) => u.pathname.includes("/discover/")), "TMDB asked");
    assert.ok(!ok.calls.some((u) => u.pathname.includes("/catalog/")), "no installed catalog");
    assert.equal(r.installed, undefined, "TMDB's answer, so the phone keeps its order's words");
    // TMDB still down: TMDB's failure (the grid's Retry, as every TMDB grid), not ordinary popular titles
    const down = search({ tmdb: (path) => { if (path.startsWith("genre/")) return genres; throw new Error("down"); } });
    down.s.tmdbFailedAt = Date.now();
    await assert.rejects(down.s.browse(f, 1), /TMDB/, JSON.stringify(f));
    assert.ok(down.calls.some((u) => u.pathname.includes("/discover/")), "TMDB asked");
    assert.ok(!down.calls.some((u) => u.pathname.includes("/catalog/")), "no installed catalog");
  }
});

test("REV 175: a grid the installed catalogs answer says so (the phone's header then says their order)", async () => {
  const { s, calls } = search({ tmdb: (path) => (path.startsWith("genre/") ? genres : { results: [credit(1)], total_pages: 1, total_results: 1 }) });
  s.tmdbFailedAt = Date.now();
  const r = await s.browse({ type: "movie", sort: "votes" }, 1);
  assert.equal(r.installed, true);
  assert.ok(!calls.some((u) => u.pathname.includes("/discover/")), "TMDB not asked");
  s.tmdbFailedAt = 0;
  const r2 = await s.browse({ type: "movie", sort: "votes" }, 1);
  assert.equal(r2.installed, undefined);
  assert.deepEqual(plain(r2.items).map((t) => t.id), ["tt1"]);
});

test("REV 175: a grid's later pages come from the source that answered its page 1, whatever TMDB does since", async () => {
  const { s, calls } = search({ tmdb: (path) => (path.startsWith("genre/") ? genres : { results: [credit(1)], total_pages: 3, total_results: 60 }) });
  const discover = () => calls.filter((u) => u.pathname.includes("/discover/")).length;
  // (begun on the installed catalogs during an outage: TMDB back by page 2 changes nothing)
  s.tmdbFailedAt = Date.now();
  assert.equal((await s.browse({ type: "movie", sort: "votes" }, 1)).installed, true);
  s.tmdbFailedAt = 0;
  const p2 = await s.browse({ type: "movie", sort: "votes" }, 2);
  assert.equal(p2.installed, true);
  assert.equal(discover(), 0, "page 2 stays on the installed catalogs");
  // (begun on TMDB: TMDB failing by page 2 still asks TMDB, never Cinemeta's cards under TMDB's)
  assert.equal((await s.browse({ type: "series", sort: "votes" }, 1)).installed, undefined);
  const before = discover();
  s.tmdbFailedAt = Date.now();
  const q2 = await s.browse({ type: "series", sort: "votes" }, 2);
  assert.equal(q2.installed, undefined);
  assert.ok(discover() > before, "page 2 asks TMDB");
});

test("a person's grid: undated credits stay out with the unreleased ones; a rating or Top rated needs 100 votes", async () => {
  const cast = [
    credit(1),
    credit(2, { release_date: "" }),
    credit(3, { release_date: "2999-01-01" }),
    credit(4, { vote_average: 9.5, vote_count: 3 }),
    credit(5, { vote_average: 8, vote_count: 150 }),
  ];
  const { s } = search({ tmdb: (path) => (path.startsWith("genre/") ? genres : path === "person/7/combined_credits" ? { cast, crew: [] } : {}) });
  const ids = async (extra) => plain((await s.browse({ ...person, ...extra }, 1)).items).map((t) => t.id).sort();
  assert.deepEqual(await ids({}), ["tt1", "tt4", "tt5"]);
  assert.deepEqual(await ids({ unreleased: true }), ["tt1", "tt2", "tt3", "tt4", "tt5"]);
  assert.deepEqual(await ids({ rating: 7 }), ["tt1", "tt5"]);
  assert.deepEqual(await ids({ sort: "rated" }), ["tt1", "tt5"]);
  // (Hidden gems: well rated by fewer people; Length has no runtime in credits and changes nothing)
  assert.deepEqual(await ids({ maxVotes: 200 }), ["tt5"]);
  assert.deepEqual(await ids({ length: "short" }), ["tt1", "tt4", "tt5"]);
});

test("a company named without an id browses TMDB's company of that name; a network without one shows nothing", async () => {
  const asked = [];
  const { s } = search({ tmdb: (path, params) => {
    asked.push([path, params]);
    if (path.startsWith("genre/")) return genres;
    if (path === "search/company") return { results: [{ id: 99, name: "Other A24" }, { id: 41077, name: "A24" }] };
    if (path.startsWith("discover/")) return { results: [{ id: 5, title: "X", release_date: "2010-01-01", genre_ids: [] }], total_pages: 1, total_results: 1 };
    return {};
  } });
  const r = await s.browse({ type: "movie", brandLookup: { kind: "studio", name: "A24" } }, 1);
  assert.deepEqual(plain(r.items).map((t) => t.id), ["tt5"]);
  const discover = asked.filter(([p]) => p.startsWith("discover/"));
  assert.ok(discover.length && discover.every(([, q]) => q.with_companies === "41077"), "never an unfiltered discover");
  asked.length = 0;
  const net = await s.browse({ type: "series", brandLookup: { kind: "network", name: "Netflix" } }, 1);
  assert.equal(net.items.length, 0);
  assert.equal(net.total, 0);
  assert.ok(!asked.some(([p]) => p.startsWith("discover/")));
});

test("typed search: a row whose titles a kids profile hasn't decided yet is still loading, not an empty answer", () => {
  const verdicts = new Map([["movie:tt1", null], ["movie:tt2", true]]);
  const asked = [];
  const views = createEngineViews({
    keep: (items) => items.filter((i) => {
      const v = verdicts.get(i.type + ":" + i.id);
      if (v === null) asked.push(i.type + ":" + i.id);
      return v === true;
    }),
    undecided: (items) => items.some((i) => verdicts.get(i.type + ":" + i.id) === null),
  });
  const state = { catalogs: [{ type: "movie", id: "top", content: { type: "Ready", content: [{ id: "tt1", type: "movie" }] } }] };
  assert.deepEqual(plain(views.search(state).catalogs[0]).state, "Loading");
  assert.deepEqual(plain(views.search(state).catalogs[0]).items, []);
  assert.ok(asked.includes("movie:tt1"), "the verdict was asked for");
  // (Home's rows are as before)
  assert.equal(views.board(state).catalogs[0].state, "Ready");
  verdicts.set("movie:tt1", false);
  assert.equal(views.search(state).catalogs[0].state, "Ready");
  state.catalogs[0].content.content.push({ id: "tt2", type: "movie" });
  assert.deepEqual(plain(views.search(state).catalogs[0].items).map((t) => t.id), ["tt2"]);
});
