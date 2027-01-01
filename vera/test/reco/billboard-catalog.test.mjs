// Home's billboard from Vera's catalog: recent titles without a TMDB key, the id list, and taste matches
// (vera/proofs/BillboardCatalogSpec.lean, CatalogStaticSpec.lean).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBillboardAi } from "../../ai/billboard.js";
import { createVeraAi } from "../../ai/index.js";
import { createOpenRouterClient } from "../../ai/openrouter.js";
import { createDiscovery } from "../../reco/discovery.js";
import { veraGenres } from "../../reco/genres.js";
import { createTestHost } from "../../reco/host.js";
import { veraVectors } from "../../reco/vector-search.js";
import { createWatch } from "../../reco/watch.js";
import { recentListParams } from "../../../tools/catalog-builder/static-assets.mjs";

const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString().slice(0, 10);
const STATIC = "https://static.test", WORKER = "https://worker.test";

// (a word of its own each: "Film 1" and "Film 2" count as one franchise)
const nameOf = (n) => `The ${[...String(n)].map((d) => "bdfgklmnpr"[d]).join("a")}o`;
const item = (media, n, over = {}) => ({
  media, tmdbId: n, imdbId: `tt${String(n).padStart(7, "0")}`, title: nameOf(n), releaseDate: ago(60),
  digitalDate: media === "movie" ? ago(10) : null, lang: "en", posterPath: `/p${n}.jpg`, backdropPath: `/b${n}.jpg`,
  genreIds: [18], score: 750, pop: 700, overview: `About ${n}.`, isAdult: false,
  scores: { imdb: { r: 7.5, v: 40000 }, tmdb: { r: 7.5, v: 900 } }, ...over,
});
const range = (media, from, count, over) => Array.from({ length: count }, (_, i) => item(media, from + i, over));
const watched = (id, type, name) => ({
  _id: id, type, name,
  state: { lastWatched: new Date(Date.now() - 3 * DAY).toISOString(), timesWatched: 3, duration: 3600000, overallTimeWatched: 10800000 },
});

const LISTS = { films: range("movie", 100, 12), series: range("tv", 200, 12), anime: range("tv", 300, 12, { genreIds: [16], lang: "ja" }) };
const listOf = (u) => (u.searchParams.get("media") === "movie" ? "films" : u.searchParams.get("isAnime") === "1" ? "anime" : "series");

/** The billboard on a made-up catalog. `files`: the daily files are there. `worker`: the live catalog answers. */
function make({ key = "", files = true, worker = true, lists = LISTS, ids = null, hits = {}, settings = {}, viewer = { id: "v1", stremioId: "s1" }, adult = false, history = [], tmdb = () => null, onIds = null, slowIds = 0 } = {}) {
  const calls = [], sent = [], tmdbCalls = [];
  const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
  const host = createTestHost({
    viewer, history,
    storageData: { [`${viewer.id}:adultContent`]: adult },
    settings: { veraVectorForYou: true, ...settings },
    apiKeys: { tmdbKey: key },
    catalogEndpoint: WORKER,
    catalogStaticEndpoint: STATIC,
    fetch: async (url, init) => {
      const u = new URL(url);
      calls.push(`${u.origin === STATIC ? "file" : "worker"} ${u.pathname}${u.searchParams.get("includeAdult") ? " 18+" : ""}`);
      if (u.origin === STATIC) {
        if (u.pathname === "/s/v1/ids.json" && slowIds) {
          await new Promise((done, fail) => { setTimeout(done, slowIds); init.signal.addEventListener("abort", () => fail(init.signal.reason)); });
        }
        const m = /\/browse\/recent-(\w+)\.json$/.exec(u.pathname);
        if (m) return files ? json(200, { items: lists[m[1]] }) : json(404, null);
        if (u.pathname === "/s/v1/ids.json" && onIds) onIds(host);
        if (u.pathname === "/s/v1/ids.json" && ids) return json(200, { v: 1, m: [], t: [], ...ids });
        return json(404, null);
      }
      if (!worker) return json(503, null);
      if (u.pathname === "/v1/query") return json(200, { items: lists[listOf(u)] });
      if (u.pathname === "/v1/for-you/search") {
        const body = JSON.parse(init.body);
        sent.push(body);
        return json(200, { ok: true, items: hits[body.media] || [] });
      }
      return json(404, null);
    },
  });
  const search = {
    get: async (path, params) => { tmdbCalls.push(path); return tmdb(path, params) || { results: [] }; },
    resolveImdb: async (media, id) => { tmdbCalls.push(`${media}/${id}/external_ids`); return null; },
    readForYouImdb: () => null, seedImdb() {}, TV_GENRE: {},
  };
  const ai = createVeraAi({ getSettings: () => host.settings(), storage: host.local, fetch: () => assert.fail("no AI key here") });
  const d = createDiscovery({ host, search, ai, watch: createWatch({ host }), genres: veraGenres, vectors: veraVectors, includeMoods: false });
  d.tags.warm = () => {};
  const pool = (source = "mixed") => d.billboard.recentBillboardCandidates({
    source, viewerId: viewer.id, stremioId: viewer.stremioId, taste: d.recs.tasteSnapshot(viewer.id),
  });
  const curate = (recent, source = "mixed", stock = []) => d.billboard.curateBillboardPool(stock, {
    source, viewerId: viewer.id, stremioId: viewer.stremioId, recentTask: Promise.resolve(recent),
  });
  return { d, ai, host, pool, curate, calls, sent, tmdbCalls };
}

test("the app and the daily build ask for the same recent lists", () => {
  const { d } = make();
  const now = Date.parse("2026-12-26T07:00:00Z");
  for (const list of ["films", "series", "anime"]) assert.deepEqual(d.catalog.recentParams(list, now), recentListParams(list, now));
  assert.equal(d.catalog.recentParams("toString", now), null);
});

test("without a TMDB key the billboard is the catalog's: daily files only, no Worker and no TMDB", async () => {
  const m = make();
  const recent = await m.pool();
  assert.equal(recent.length, 24);
  assert.ok(recent.every((c) => /^tt\d+$/.test(c.id) && c.background && c.overview));
  assert.equal(recent.filter((c) => c.type === "movie").length, 12);
  const out = await m.curate(recent);
  assert.ok(out.length >= 6);
  assert.deepEqual(m.calls.sort(), ["file /s/v1/browse/recent-anime.json", "file /s/v1/browse/recent-films.json", "file /s/v1/browse/recent-series.json"]);
  assert.deepEqual(m.tmdbCalls, []);
});

test("before the files exist the Worker answers, and the other static files stay in use", async () => {
  const m = make({ files: false });
  assert.equal((await m.pool()).length, 24);
  assert.equal(m.calls.filter((c) => c === "worker /v1/query").length, 3);
  assert.ok(m.d.catalog.staticEnabled(), "a missing list doesn't stop the title and neighbour files");
  const before = m.calls.length;
  await m.pool();
  assert.ok(m.calls.slice(before).every((c) => c.startsWith("worker")), "the missing files aren't asked for again right away");
});

test("TMDB is asked only with a key, and only when the catalog has too few", async () => {
  const tmdb = (path) => path.startsWith("discover/") && {
    results: [{ id: 901, title: "From TMDB", name: "From TMDB", release_date: ago(40), first_air_date: ago(40), genre_ids: [18], vote_average: 8, vote_count: 900, popularity: 90, overview: "x", backdrop_path: "/b.jpg", poster_path: "/p.jpg" }],
  };
  const enough = make({ key: "k", tmdb });
  await enough.pool();
  assert.deepEqual(enough.tmdbCalls, []);
  const down = make({ key: "k", files: false, worker: false, tmdb });
  assert.ok((await down.pool()).some((c) => c.name === "From TMDB"));
  const thin = make({ key: "k", tmdb, lists: { ...LISTS, films: LISTS.films.slice(0, 2) } });
  const got = await thin.pool();
  assert.ok(thin.tmdbCalls.every((p) => p === "discover/movie"), "only the thin kind is asked for");
  assert.ok(got.some((c) => c.name === nameOf(100)) && got.some((c) => c.name === "From TMDB"));
  const keyless = make({ files: false, worker: false, tmdb });
  assert.deepEqual(await keyless.pool(), []);
  assert.deepEqual(keyless.tmdbCalls, []);
});

test("a film shows once it can be streamed, and anime is at most one series in four", async () => {
  const films = [
    item("movie", 1, { releaseDate: ago(5), digitalDate: null }),
    item("movie", 2, { releaseDate: ago(5), digitalDate: ago(-20) }),
    item("movie", 3, { releaseDate: ago(5), digitalDate: ago(1) }),
    item("movie", 4, { releaseDate: ago(30), digitalDate: null }),
    item("movie", 5, { releaseDate: ago(30), digitalDate: null, scores: { tmdb: { r: 9, v: 60 } } }),
    item("movie", 6, { backdropPath: null }),
  ];
  const m = make({ lists: { ...LISTS, films } });
  const recent = await m.pool();
  assert.deepEqual(recent.filter((c) => c.type === "movie").map((c) => c.tmdbId), [3, 4]);
  const shows = recent.filter((c) => c.type === "series");
  const anime = shows.filter((c) => c.lang === "ja").length;
  assert.ok(anime > 0 && anime * 3 <= shows.length - anime, `${anime} anime of ${shows.length}`);
});

test("18+: off never shows a marked title, on asks the Worker and never the daily files", async () => {
  const lists = { ...LISTS, films: [item("movie", 66, { isAdult: true }), ...LISTS.films] };
  assert.ok(!(await make({ lists }).pool()).some((c) => c.tmdbId === 66));
  const on = make({ lists, adult: true, ids: { m: [1, 1] } });
  const marked = (await on.pool()).find((c) => c.tmdbId === 66);
  assert.equal(marked.adult, true, "and the mark stays on the card");
  assert.ok(on.calls.every((c) => c === "worker /v1/query 18+"), on.calls.join(", "));
});

test("a kids profile gets none of it, and nothing about it is asked", async () => {
  const m = make({ viewer: { id: "k1", stremioId: "s1", kids: 7 }, history: [watched("tt0000500", "movie", "Seen")], ids: { m: [500, 500] } });
  assert.equal(m.d.billboard.canCurate(), false);
  assert.deepEqual(await m.pool(), []);
  assert.deepEqual(m.calls, []);
});

test("taste matches: watched titles find theirs through the id list, and lead the billboard", async () => {
  const history = [watched("tt0000500", "movie", "Seen One"), watched("tt0000501", "movie", "Seen Two")];
  const hits = { movie: [
    item("movie", 500), // (watched)
    item("movie", 600, { releaseDate: ago(400), genreIds: [10749] }),
    item("movie", 601, { releaseDate: ago(5000), genreIds: [10749] }),
    item("movie", 602, { releaseDate: ago(500), genreIds: [10749], score: 400 }),
    item("movie", 603, { releaseDate: ago(17), digitalDate: null, genreIds: [10749] }),
  ] };
  const lists = { ...LISTS, films: [...LISTS.films, item("movie", 150, { genreIds: [10749] })] };
  const m = make({ history, hits, lists, ids: { m: [500, 500, 501, 501] } });
  const recent = await m.pool();
  assert.deepEqual(m.sent.map((b) => [b.media, b.seeds.map((s) => s.id).sort(), b.exclude]), [["movie", ["movie:500", "movie:501"], undefined]]);
  const match = recent.find((c) => c.tmdbId === 600);
  assert.equal(match.tasteFit, 1);
  assert.ok(!recent.some((c) => [500, 601, 602, 603].includes(c.tmdbId)), "not one watched, over ten years old, poorly rated or only just in cinemas");
  const out = await m.curate(recent);
  assert.equal(out[0].id, match.id);
  assert.ok(out.slice(0, 3).some((x) => x.id === "tt0000150"), "a recent title of the matches' genre moves up too");
  assert.deepEqual(m.tmdbCalls, []);
});

test("a slow id list (mobile data, a cold start) is waited for", async () => {
  const m = make({ history: [watched("tt0000500", "movie", "Seen")], ids: { m: [500, 500] }, slowIds: 2600, hits: { movie: [item("movie", 600)] } });
  assert.equal((await m.pool()).find((c) => c.tmdbId === 600)?.tasteFit, 1);
});

test("Match my taste off: nothing about the viewer is sent", async () => {
  const m = make({ history: [watched("tt0000500", "movie", "Seen")], settings: { veraVectorForYou: false }, ids: { m: [500, 500] } });
  assert.equal((await m.pool()).length, 24);
  assert.deepEqual(m.sent, []);
  assert.ok(!m.calls.includes("file /s/v1/ids.json"));
});

test("a pick without an IMDb id: the id list first, TMDB only for one it doesn't have", async () => {
  const pick = (n) => ({ key: `movie:tmdb:${n}`, type: "movie", id: null, tmdbId: n, name: `Pick ${n}`, date: ago(40), year: "2026", genres: ["Drama"], voteAverage: 8, voteCount: 900, popularity: 50, overview: "x", poster: "p", background: "b" });
  const recent = [701, 702, 703, 704].map(pick);
  const ids = { m: [701, 701, 702, 702, 703, 703] };
  const m = make({ key: "k", ids });
  assert.deepEqual((await m.curate(recent)).map((x) => x.id).sort(), ["tt0000701", "tt0000702", "tt0000703"]);
  assert.deepEqual(m.tmdbCalls, ["movie/704/external_ids"]);
  assert.equal(m.calls.filter((c) => c === "file /s/v1/ids.json").length, 1);
  const on = make({ key: "k", ids, adult: true });
  await on.curate(recent);
  assert.ok(!on.calls.includes("file /s/v1/ids.json"), "never for a viewer with 18+ on");
});

test("taste ids stay here when the switch, the viewer or the profile changes while they're looked up", async () => {
  const history = [watched("tt0000500", "movie", "Seen")];
  const changes = {
    "switched off": (host) => { host.settings().veraVectorForYou = false; },
    "a child now": (host) => host._setViewer({ id: "v1", stremioId: "s1" }, 7),
    "someone else": (host) => host._setViewer({ id: "v2", stremioId: "s1" }),
  };
  for (const [what, onIds] of Object.entries(changes)) {
    const m = make({ history, ids: { m: [500, 500] }, onIds });
    await m.pool();
    assert.ok(m.calls.includes("file /s/v1/ids.json"), what);
    assert.deepEqual(m.sent, [], what);
  }
});

test("a title an addon marks as adult stays out, also as the catalog's unmarked copy", async () => {
  const m = make();
  const stock = [{ id: "tt0000100", type: "movie", name: nameOf(100), releaseInfo: "2026", adult: true, poster: "p", background: "b", description: "x" }];
  const out = await m.curate(await m.pool(), "mixed", stock);
  assert.ok(out.length >= 6 && !out.some((x) => x.id === "tt0000100"));
});

test("a title the catalog marks as adult stays out of the addons' lists and of late IMDb ids too", async () => {
  const films = [...LISTS.films, item("movie", 190, { isAdult: true })];
  const stock = (n, over) => ({ id: `tt0000${n}`, type: "movie", name: nameOf(n), releaseInfo: "2026", poster: "p", background: "b", description: "x", ...over });
  const m = make({ lists: { ...LISTS, films } });
  assert.ok(!(await m.curate(await m.pool(), "mixed", [stock(190)])).some((x) => x.id === "tt0000190"));
  // (an addon's mark, and TMDB's copy under another name whose id is only known at the end)
  const pick = (n) => ({ key: `movie:tmdb:${n}`, type: "movie", id: null, tmdbId: n, name: `Other ${n}`, date: ago(40), year: "2026", genres: [], voteAverage: 8, voteCount: 900, popularity: 50, overview: "x", poster: "p", background: "b" });
  const late = make({ key: "k", ids: { m: [701, 701, 702, 702, 703, 703, 704, 704] } });
  const out = await late.curate([701, 702, 703, 704].map(pick), "movie", [stock(702, { adult: true })]);
  assert.deepEqual(out.map((x) => x.id).sort(), ["tt0000701", "tt0000703", "tt0000704"]);
});

test("a mark counts by TMDB id, from a saved TMDB list and from the saved For you list", async () => {
  const marked = { id: 100, adult: true, title: "Another name", release_date: ago(60), genre_ids: [18], vote_average: 8, vote_count: 900, popularity: 90, overview: "x", backdrop_path: "/b.jpg", poster_path: "/p.jpg" };
  const films = LISTS.films.slice(0, 4);
  const m = make({ key: "k", lists: { ...LISTS, films }, tmdb: (path) => path === "discover/movie" && { results: [marked, { ...marked, id: 920, adult: false, title: "Fine" }] } });
  for (const round of ["asked", "saved"]) {
    const asked = m.tmdbCalls.length;
    const pool = await m.pool();
    if (round === "saved") assert.equal(m.tmdbCalls.length, asked);
    const out = await m.curate(pool);
    assert.ok(out.length >= 6 && !out.some((x) => x.id === "tt0000100"), round);
  }
  const fy = make();
  fy.host.local.setItem("dxbi.forYou", JSON.stringify({ t: Date.now(), vera: 12, sig: "v1|x", profile: "s1", list: [{ _id: "tt0000200", type: "series", name: "x", adult: true }], fresh: [] }));
  assert.ok(!(await fy.curate(await fy.pool())).some((x) => x.id === "tt0000200"));
});

test("watched series take no places from unwatched films", async () => {
  const films = range("movie", 100, 24);
  const history = LISTS.anime.map((a) => watched(a.imdbId, "series", a.title));
  const m = make({ history, lists: { films, series: [], anime: LISTS.anime }, settings: { veraVectorForYou: false } });
  assert.deepEqual((await m.pool()).map((c) => c.tmdbId), films.map((f) => f.tmdbId));
});

test("a chat model that picks only anime doesn't get a billboard of it", async () => {
  const settings = { veraOpenRouterKey: "k", veraAiModel: "test/chat" };
  const { host, pool } = make();
  const cands = await pool();
  const picks = cands.map((c, i) => (c.fewAnime ? i : -1)).filter((i) => i >= 0);
  assert.ok(picks.length >= 2);
  const ai = createOpenRouterClient({ getSettings: () => settings, storage: host.local, fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  const client = { ...ai, chat: async () => ({ ok: true, json: { picks } }) };
  const out = (await createBillboardAi({ client }).curateBillboard(cands, {}, { source: "mixed", deadline: Date.now() + 9000, limit: 10 })).list;
  const series = out.filter((c) => c.type === "series");
  assert.equal(out.length, 10);
  assert.ok(series.filter((c) => c.fewAnime).length * 4 <= series.length);
});

test("a switch of viewer while the catalog answers asks TMDB nothing", async () => {
  const m = make({
    key: "k", files: false, worker: false, history: [watched("tt0000500", "movie", "Seen")], ids: { m: [500, 500] },
    onIds: (host) => host._setViewer({ id: "v1", stremioId: "s1" }, 7),
  });
  assert.deepEqual(await m.pool(), []);
  assert.deepEqual(m.tmdbCalls, []);
});

test("nearly everything watched: the few unwatched films come first", async () => {
  const films = range("movie", 100, 32);
  const history = films.slice(0, 28).map((f) => watched(f.imdbId, "movie", f.title));
  const m = make({ history, lists: { ...LISTS, films }, settings: { veraVectorForYou: false } });
  assert.deepEqual((await m.curate(await m.pool("movie"), "movie")).map((x) => x.id).sort(), ["tt0000128", "tt0000129", "tt0000130", "tt0000131"]);
});

test("only anime in the lists: it's shown", async () => {
  const m = make({ lists: { ...LISTS, films: [], series: [] } });
  assert.equal((await m.pool()).length, 12);
});

test("Match my taste off: a For you list made with it isn't used", async () => {
  const list = [{ _id: "tt0000801", type: "movie", name: "From For you" }];
  for (const [on, used] of [[true, true], [false, false]]) {
    const m = make({ settings: { veraVectorForYou: on } });
    m.host.local.setItem("dxbi.forYou", JSON.stringify({ t: Date.now(), vera: 12, sig: "v1|x|vfy", profile: "s1", list, fresh: [] }));
    assert.equal((await m.pool()).some((c) => c.id === "tt0000801"), used);
  }
});

test("mostly watched already: TMDB is asked, and watched films don't come back", async () => {
  const films = range("movie", 100, 6);
  const history = films.slice(0, 5).map((f) => watched(f.imdbId, "movie", f.title));
  const tmdb = (path) => path === "discover/movie" && { results: [911, 912, 913].map((id) => ({ id, title: nameOf(id), release_date: ago(40), genre_ids: [18], vote_average: 8, vote_count: 900, popularity: 90, overview: "x", backdrop_path: "/b.jpg", poster_path: "/p.jpg" })) };
  const m = make({ key: "k", history, lists: { ...LISTS, films }, tmdb, settings: { veraVectorForYou: false }, ids: { m: [911, 911, 912, 912, 913, 913] } });
  const out = await m.curate(await m.pool("movie"), "movie");
  assert.ok(m.tmdbCalls.includes("discover/movie"));
  assert.deepEqual(out.map((x) => x.id).sort(), ["tt0000105", "tt0000911", "tt0000912", "tt0000913"]);
});

test("the ranking keeps anime to one series in four, however popular, unless nothing else is left", async () => {
  const loved = { scores: { imdb: { r: 9.5, v: 400000 }, tmdb: { r: 9.5, v: 9000 } } };
  const lists = { ...LISTS, anime: range("tv", 300, 12, { genreIds: [16], lang: "ja", ...loved }) };
  const m = make({ lists });
  const out = await m.curate(await m.pool());
  const series = out.filter((x) => x.type === "series"), anime = series.filter((x) => Number(x.id.slice(2)) >= 300);
  assert.ok(anime.length * 4 <= series.length, `${anime.length} of ${series.length}`);
  const pool = (await m.pool("series")).filter((c) => c.fewAnime);
  assert.ok(pool.length >= 2);
  assert.equal(m.d.billboard.rankBillboardDeterministic(pool, null, { source: "series" }).length, pool.length);
  // (and the order with an AI key)
  const cands = await m.pool();
  const scores = new Map(cands.map((c) => [c.key, { score: c.fewAnime ? 3 : 1, conf: 0.9 }]));
  const byAi = m.ai.blendBillboard(cands, scores, { source: "mixed" }).list.filter((c) => c.type === "series");
  assert.ok(byAi.filter((c) => c.fewAnime).length * 4 <= byAi.length);
  const onlyAnime = m.ai.blendBillboard(pool, new Map(pool.map((c) => [c.key, { score: 2, conf: 0.9 }])), { source: "series" }).list;
  assert.equal(onlyAnime.length, pool.length);
});

test("the best match keeps its place when it's far down the recent list too", async () => {
  const films = range("movie", 100, 50);
  const m = make({ history: [watched("tt0000500", "movie", "Seen")], ids: { m: [500, 500] }, lists: { ...LISTS, films }, hits: { movie: [films[40]] } });
  const recent = await m.pool();
  assert.equal(recent.filter((c) => c.tmdbId === 140).length, 1);
  assert.equal(recent.find((c) => c.tmdbId === 140).tasteFit, 1);
  assert.equal(recent.length, 25);
});

test("Match my taste off: the billboard made with it isn't used again", async () => {
  const keys = async (on) => {
    const m = make({ settings: { veraVectorForYou: on } });
    await m.curate(await m.pool());
    return Object.keys(m.ai.readStore("vera.billboardAi", 1).items);
  };
  assert.deepEqual(await keys(true), ["v1:s1:mixed:det"]);
  assert.deepEqual(await keys(false), ["v1:s1:mixed:det:nt"]);
});

test("with an AI key a close match counts for what it is, not for its place at the end", () => {
  const { ai } = make();
  const c = (n, over) => ({ key: `movie:${n}`, type: "movie", id: `tt${n}`, name: nameOf(n), genres: [], ...over });
  const cands = [1, 2, 3, 4, 5].map((n) => c(n)).concat(c(6, { tasteFit: 1 }));
  const same = new Map(cands.map((x) => [x.key, { score: 2, conf: 0.7 }]));
  const order = ai.blendBillboard(cands, same, { source: "movie" }).list.map((x) => x.id);
  assert.ok(order.indexOf("tt6") <= 1, order.join(" "));
});
