import test from "node:test";
import assert from "node:assert/strict";

import { createCatalog } from "../../reco/catalog.js";
import { createMoreLike } from "../../reco/more-like.js";
import { createMoreLikeAi } from "../../ai/more-like.js";
import { createTestHost } from "../../reco/host.js";
import { veraVectors } from "../../reco/vector-search.js";
import { NEIGHBOR_SHARD_BITS, SHARD_BITS, shardOf } from "../../../tools/catalog-shared/taxonomy.mjs";

function makeResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      if (body instanceof Error) throw body;
      return body;
    },
  };
}

// What the full path would ask `/discover` for: with these in a title's details, 0 discover calls says something.
const FAN_OUT_BAIT = {
  keywords: { keywords: [{ id: 1 }, { id: 2 }], results: [{ id: 1 }, { id: 2 }] },
  production_companies: [{ id: 11 }],
  networks: [{ id: 21 }],
};

function makeHarness(routes = {}, opts = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {} });
    const fn = routes[url] || routes._fallback;
    if (!fn) return makeResponse(404, { error: "not found" });
    return typeof fn === "function" ? fn(url, init) : makeResponse(200, fn);
  };
  const host = createTestHost({
    fetch,
    catalogEndpoint: "https://worker.test",
    catalogStaticEndpoint: "https://static.test",
    ...(opts.hostOpts || {}),
  });
  const search = { tvNoiseHidden: () => ["10767", "10763", "10766"], seedImdb() {}, rememberFilmYears() {} };
  const catalog = createCatalog({ host, fetch, search, ...(opts.deps || {}) });
  return { catalog, calls, host };
}

test("fetchTitleIntel serves static shard (with 0 Worker calls), handles episodes, and treats 200 {} miss as terminal", async () => {
  const tvShard = shardOf("tv:1399", NEIGHBOR_SHARD_BITS);
  const epShard = shardOf("tv:1399", SHARD_BITS);
  const missShard = shardOf("tt9999999", NEIGHBOR_SHARD_BITS);
  const { catalog, calls } = makeHarness({
    [`https://static.test/s/v1/t/${tvShard}.json`]: {
      "tv:1399": { id: "tt0944947", catalogId: "tv:1399", media: "tv", tmdbId: 1399, imdbId: "tt0944947", title: "Game of Thrones", year: 2011, namesakes: [] },
    },
    [`https://static.test/s/v1/ep/${epShard}.json`]: {
      "tv:1399": { seasons: [{ s: 1, avg: 9.1 }] },
    },
    [`https://static.test/s/v1/t/${missShard}.json`]: {},
  });

  const got = await catalog.fetchTitleIntel("tv", 1399, { episodes: true });
  assert.equal(got.title, "Game of Thrones");
  assert.deepEqual(got.episodeCurve, { seasons: [{ s: 1, avg: 9.1 }] });
  assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "no Worker requests");
  // CORS-simple: Accept only, no custom request headers
  assert.deepEqual(Object.keys(calls[0].headers), ["Accept"]);

  // Terminal static miss: 200 {} never falls back to Worker and never calls onFailure
  let failed = false;
  const missing = await catalog.fetchTitleIntel("movie", "tt9999999", { onFailure: () => { failed = true; } });
  assert.equal(missing, null);
  assert.equal(failed, false);
  assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "miss must not hit Worker");
});

test("neighbors, franchise, and browse bypass static for kidsSafe, maxAge, and includeAdult=1", async () => {
  const nbShard = shardOf("movie:155", NEIGHBOR_SHARD_BITS);
  const frtShard = shardOf("tt0468569", SHARD_BITS);
  const frShard = shardOf("tvdb:100", SHARD_BITS);
  const { catalog, calls } = makeHarness({
    [`https://static.test/s/v1/nb/${nbShard}.json`]: {
      "movie:155": {
        id: "tt0468569",
        catalogId: "movie:155",
        neighbors: [
          { id: "movie:49026", media: "movie", tmdbId: 49026, imdbId: "tt1345836", title: "TDKR", score: 840, sim: 910, why: ["franchise"] },
          { id: "tv:1399", media: "tv", tmdbId: 1399, imdbId: "tt0944947", title: "GoT", score: 910, sim: 700, why: ["tone"] },
        ],
        semantic: [
          { id: "movie:27205", media: "movie", tmdbId: 27205, imdbId: "tt1375666", title: "Inception", score: 880, sim: 850 },
        ],
        semanticGeneration: "gen-1",
      },
    },
    [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0468569": "tvdb:100" },
    [`https://static.test/s/v1/fr/${frShard}.json`]: {
      "tvdb:100": { schemaVersion: 1, collectionId: "tvdb:100", name: "TDK", items: [{ id: "tt0468569", media: "movie", tmdbId: 155, title: "TDK" }] },
    },
    "https://static.test/s/v1/browse/movie-score-p1.json": {
      schemaVersion: 1, page: 1, limit: 24, more: false, sort: "score", dir: "desc", gems: false,
      items: [{ id: "movie:155", media: "movie", tmdbId: 155, imdbId: "tt0468569", title: "TDK", score: 900 }],
    },
    _fallback: (url) => {
      if (url.includes("/v1/neighbors/")) return makeResponse(200, { neighbors: [], semantic: [] });
      if (url.includes("/v1/franchise/")) return makeResponse(200, { collectionId: "tvdb:100", name: "Worker", items: [] });
      if (url.includes("/v1/query")) return makeResponse(200, { items: [{ id: "movie:155", media: "movie", tmdbId: 155, title: "Worker" }], more: false });
      return makeResponse(404, {});
    },
  });

  // Default audience uses static for all three
  const nb = await catalog.fetchNeighborLists("movie", 155, { sameMedia: true, limit: 1 });
  assert.equal(nb.neighbors.length, 1);
  assert.equal(nb.neighbors[0].id, 49026);
  assert.equal(nb.semantic.length, 1);
  assert.equal(nb.semantic[0].id, 27205);

  const fr = await catalog.fetchFranchise("tt0468569");
  assert.equal(fr.name, "TDK");

  const br = await catalog.browsePage({ type: "movie", sort: "rated" }, 1);
  assert.equal(br.rows[0].t.title, "TDK");
  assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "default audience stays 100% static");

  // Restricted & adult audiences MUST bypass static and hit Worker
  calls.length = 0;
  await catalog.fetchNeighborLists("movie", 155, { isKids: true });
  await catalog.fetchNeighborLists("movie", 155, { kidsAge: 10 });
  await catalog.fetchNeighborLists("movie", 155, { includeAdult: true });
  await catalog.fetchFranchise("tt0468569", { isKids: true });
  await catalog.fetchFranchise("tt0468569", { kidsAge: 12 });
  await catalog.fetchFranchise("tt0468569", { includeAdult: true });
  await catalog.browsePage({ type: "movie", sort: "rated" }, 1, { isKids: true });
  await catalog.browsePage({ type: "movie", sort: "rated" }, 1, { kidsAge: 12 });
  await catalog.browsePage({ type: "movie", sort: "rated" }, 1, { includeAdult: true });
  // Custom filter & page 4 also hit Worker
  await catalog.browsePage({ type: "movie", sort: "rated", genres: { 28: 1 } }, 1);
  await catalog.browsePage({ type: "movie", sort: "rated" }, 4);
  assert.equal(calls.length, 11);
  assert.ok(calls.every((c) => c.url.startsWith("https://worker.test/")), "restricted/adult/filtered calls never touch static");
});

test("static failure fails open to Worker with independent cooldowns, and missing semantic fails open", async () => {
  const nbShard = shardOf("movie:155", NEIGHBOR_SHARD_BITS);
  const tShard = shardOf("movie:155", NEIGHBOR_SHARD_BITS);
  const { catalog, calls } = makeHarness({
    // Static title returns 500 -> should trip staticCooldown and fail open to Worker
    [`https://static.test/s/v1/t/${tShard}.json`]: () => makeResponse(500, { error: "boom" }),
    [`https://static.test/s/v1/nb/${nbShard}.json`]: {
      // Static neighbors without semantic array
      "movie:155": { id: "tt0468569", catalogId: "movie:155", neighbors: [{ id: "movie:49026", media: "movie", tmdbId: 49026, title: "TDKR" }] },
    },
    "https://worker.test/v1/title/movie:155": { title: { id: "movie:155", media: "movie", tmdbId: 155, title: "From Worker" } },
    "https://worker.test/v1/neighbors/movie:155?limit=18&semantic=1": {
      neighbors: [{ id: "movie:49026", media: "movie", tmdbId: 49026, title: "TDKR" }],
      semantic: [{ id: "movie:27205", media: "movie", tmdbId: 27205, title: "From Worker Sem" }],
    },
  });

  // Missing semantic on static fails open to Worker without tripping static cooldown
  const semRes = await catalog.fetchNeighborLists("movie", 155);
  assert.equal(semRes.semantic[0].title, "From Worker Sem");
  assert.equal(catalog.staticEnabled(), true);

  // Static 500 fails open to Worker and trips ONLY staticCooldown (Worker stays enabled)
  const title = await catalog.fetchTitleIntel("movie", 155);
  assert.equal(title.title, "From Worker");
  assert.equal(catalog.staticEnabled(), false);
  assert.equal(catalog.enabled(), true);
  assert.ok(calls.some((c) => c.url === "https://worker.test/v1/title/movie:155"));
});

test("fetchFilmYear and small enrichBatch use static shards; large enrichBatch uses single /v1/titles call", async () => {
  const s1 = shardOf("tt0468569", NEIGHBOR_SHARD_BITS);
  const s2 = shardOf("movie:155", NEIGHBOR_SHARD_BITS);
  const s3 = shardOf("tv:1399", NEIGHBOR_SHARD_BITS);
  const { catalog, calls } = makeHarness({
    [`https://static.test/s/v1/t/${s1}.json`]: { "tt0468569": { id: "movie:155", media: "movie", releaseDate: "2008-07-18" } },
    [`https://static.test/s/v1/t/${s2}.json`]: { "movie:155": { id: "movie:155", media: "movie", tmdbId: 155, imdbId: "tt0468569", year: 2008, subgenres: ["noir"], tags: ["hero"], kwIds: [1] } },
    [`https://static.test/s/v1/t/${s3}.json`]: { "tv:1399": { id: "tv:1399", media: "tv", tmdbId: 1399, imdbId: "tt0944947", year: 2011, subgenres: [], tags: ["fantasy"], kwIds: [] } },
    _fallback: () => makeResponse(200, { items: {} }),
  });

  assert.equal(await catalog.fetchFilmYear("tt0468569"), 2008);
  const small = await catalog.enrichBatch([{ type: "movie", tmdbId: 155 }, { type: "tv", tmdbId: 1399 }]);
  assert.equal(small.size, 2);
  assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "filmYear + small enrichBatch stay static");

  calls.length = 0;
  await catalog.enrichBatch([
    { type: "movie", tmdbId: 1 }, { type: "movie", tmdbId: 2 },
    { type: "movie", tmdbId: 3 }, { type: "movie", tmdbId: 4 },
  ]);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://worker.test/v1/titles?ids="));
});

test("cross-build skew where frt maps to a cid absent from fr fails open to Worker", async () => {
  const frtShard = shardOf("tt0468569", SHARD_BITS);
  const frShard = shardOf("tvdb:999", SHARD_BITS);
  const { catalog, calls } = makeHarness({
    [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0468569": "tvdb:999" },
    [`https://static.test/s/v1/fr/${frShard}.json`]: {},
    "https://worker.test/v1/franchise/tt0468569": {
      collectionId: "tvdb:999",
      name: "Recovered From Worker",
      items: [{ id: "tt0468569", media: "movie", tmdbId: 155, title: "TDK" }],
    },
  });
  const fr = await catalog.fetchFranchise("tt0468569");
  assert.equal(fr.name, "Recovered From Worker");
  assert.ok(calls.some((c) => c.url === "https://worker.test/v1/franchise/tt0468569"));
});

test("moreOf skips tmdbFind when cachedTitleIntel is warm and falls back once on stale catalog id", async () => {
  const tShard = shardOf("tt0133093", NEIGHBOR_SHARD_BITS);
  const nbShard = shardOf("movie:603", NEIGHBOR_SHARD_BITS);
  const frtShard = shardOf("tt0133093", SHARD_BITS);
  const frShard = shardOf("tmdb_col:2344", SHARD_BITS);
  const { catalog, host, calls } = makeHarness({
    [`https://static.test/s/v1/t/${tShard}.json`]: {
      "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", year: 1999 },
    },
    [`https://static.test/s/v1/nb/${nbShard}.json`]: {
      "movie:603": {
        id: "tt0133093",
        catalogId: "movie:603",
        neighbors: [{ id: "movie:604", media: "movie", tmdbId: 604, imdbId: "tt0234215", title: "Reloaded", releaseDate: "2003-05-15", posterPath: "/r.jpg", genreIds: [28], score: 720, sim: 900, why: ["tone"] }],
        semantic: [],
      },
    },
    [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tmdb_col:2344" },
    [`https://static.test/s/v1/fr/${frShard}.json`]: {
      "tmdb_col:2344": {
        schemaVersion: 1,
        collectionId: "tmdb_col:2344",
        name: "Matrix Collection",
        items: [
          { id: "tt0133093", imdbId: "tt0133093", media: "movie", tmdbId: 603, title: "The Matrix", releaseDate: "1999-03-31", posterPath: "/m1.jpg" },
          { id: "tt0234215", imdbId: "tt0234215", media: "movie", tmdbId: 604, title: "Reloaded", releaseDate: "2003-05-15", posterPath: "/m2.jpg" },
        ],
      },
    },
  }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false } } });

  let findCalls = 0;
  const search = {
    async tmdbFind() { findCalls++; return { movie_results: [{ id: 603 }] }; },
    async get(path) {
      if (path === "movie/603") {
        return {
          id: 603, title: "The Matrix", original_language: "en", genres: [{ id: 28 }],
          keywords: { keywords: [] }, credits: { crew: [] },
          recommendations: { results: [] }, similar: { results: [] },
        };
      }
      if (path === "movie/603/videos") return { results: [] };
      return {};
    },
    async imdb() { return null; },
    async libraryFlags() { return new Map(); },
    viewerStillActive() { return () => true; },
  };
  await catalog.fetchTitleIntel("movie", "tt0133093");
  const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
  const res = await ml.more("movie", "tt0133093");
  assert.equal(findCalls, 0, "warm cachedTitleIntel skips tmdbFind");
  assert.equal(res.collection.name, "Matrix Collection");
  assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "stays 100% on static host");

  // Stale cached catalog tmdbId (999999 -> detail fails) falls back once to tmdbFind (603) and reuses prestarted franchise
  const staleShard = shardOf("tt0133094", NEIGHBOR_SHARD_BITS);
  const staleFrt = shardOf("tt0133094", SHARD_BITS);
  const stale = makeHarness({
    [`https://static.test/s/v1/t/${staleShard}.json`]: {
      "tt0133094": { id: "tt0133094", catalogId: "movie:999999", media: "movie", tmdbId: 999999, imdbId: "tt0133094", title: "Stale" },
    },
    [`https://static.test/s/v1/nb/${nbShard}.json`]: {
      "movie:603": { id: "tt0133094", catalogId: "movie:603", neighbors: [], semantic: [] },
    },
    [`https://static.test/s/v1/nb/${shardOf("movie:999999", NEIGHBOR_SHARD_BITS)}.json`]: {},
    [`https://static.test/s/v1/frt/${staleFrt}.json`]: {},
  }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false } } });
  let staleFinds = 0;
  const staleSearch = {
    async tmdbFind() { staleFinds++; return { movie_results: [{ id: 603 }] }; },
    async get(path) {
      if (path === "movie/999999" || path === "movie/999999/videos") throw new Error("404");
      if (path === "movie/603") {
        return {
          id: 603, title: "Recovered", original_language: "en", genres: [{ id: 28 }],
          keywords: { keywords: [] }, credits: { crew: [] },
          recommendations: { results: [] }, similar: { results: [] },
        };
      }
      if (path === "movie/603/videos") return { results: [{ site: "YouTube", key: "vKQi3bBA1y8", name: "Trailer", type: "Trailer" }] };
      return {};
    },
    async imdb() { return null; },
    async libraryFlags() { return new Map(); },
    viewerStillActive() { return () => true; },
  };
  await stale.catalog.fetchTitleIntel("movie", "tt0133094");
  const staleMl = createMoreLike({ host: stale.host, search: staleSearch, catalog: stale.catalog, vectors: veraVectors });
  const recovered = await staleMl.more("movie", "tt0133094");
  assert.equal(staleFinds, 1, "stale catalog id falls back once to tmdbFind");
  assert.equal(recovered.videos.length, 1);
  assert.equal(stale.calls.filter((c) => c.url.includes("/s/v1/frt/")).length, 1, "prestarted franchise is reused without re-fetching");
  assert.ok(stale.calls.every((c) => c.url.startsWith("https://static.test/")), "stale fallback still uses 0 Worker calls");
});

test("Catalog Fast Path skips TMDB discover/credits/external_ids fan-out and uses direct fr via collectionId with 0 Worker calls", async () => {
  const tShard = shardOf("tt0133093", NEIGHBOR_SHARD_BITS);
  const nbShard = shardOf("movie:603", NEIGHBOR_SHARD_BITS);
  const frShard = shardOf("tvdb:3", SHARD_BITS);
  const neighbors = Array.from({ length: 14 }, (_, i) => ({
    id: `movie:${1000 + i}`, catalogId: `movie:${1000 + i}`, media: "movie",
    tmdbId: 1000 + i, imdbId: `tt00100${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2005-01-01", posterPath: `/n${i}.jpg`,
    genreIds: [28, 878], score: 820 - i * 5, sim: 860 - i * 15, why: ["Cyberpunk"], isAdult: false,
    scores: { tmdb: { r: 7.9, v: 2000 } },
  }));
  const semantic = Array.from({ length: 10 }, (_, i) => ({
    id: `movie:${2000 + i}`, catalogId: `movie:${2000 + i}`, media: "movie",
    tmdbId: 2000 + i, imdbId: `tt00200${String(i).padStart(2, "0")}`,
    title: `Semantic ${i}`, releaseDate: "2008-01-01", posterPath: `/s${i}.jpg`,
    genreIds: [28, 878], score: 800 - i * 5, sim: 870 - i * 10, isAdult: false,
    scores: { tmdb: { r: 7.8, v: 1500 } },
  }));
  const { catalog, host, calls } = makeHarness({
    [`https://static.test/s/v1/t/${tShard}.json`]: {
      "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", year: 1999, genreIds: [28, 878], collectionId: "tvdb:3" },
    },
    [`https://static.test/s/v1/nb/${nbShard}.json`]: {
      "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors, semantic, semanticGeneration: "g1" },
    },
    [`https://static.test/s/v1/fr/${frShard}.json`]: {
      "tvdb:3": {
        schemaVersion: 1, collectionId: "tvdb:3", name: "The Matrix Collection",
        items: [
          { id: "tt0133093", imdbId: "tt0133093", media: "movie", tmdbId: 603, title: "The Matrix", releaseDate: "1999-03-31", posterPath: "/m1.jpg" },
          { id: "tt0234215", imdbId: "tt0234215", media: "movie", tmdbId: 604, title: "Reloaded", releaseDate: "2003-05-15", posterPath: "/m2.jpg" },
        ],
      },
    },
  }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false } } });

  const tmdbPaths = [];
  const search = {
    async tmdbFind() { tmdbPaths.push("find"); return { movie_results: [{ id: 603 }] }; },
    async get(path) {
      tmdbPaths.push(path);
      if (path === "movie/603/videos") return { results: [{ site: "YouTube", key: "vKQi3bBA1y8", name: "Trailer", type: "Trailer" }] };
      if (path === "movie/603") return { id: 603, title: "The Matrix", genres: [{ id: 28 }, { id: 878 }], keywords: { keywords: [] }, credits: { crew: [] }, recommendations: { results: [] }, similar: { results: [] } };
      throw new Error("Catalog Fast Path must not call TMDB fan-out " + path);
    },
    async imdb() { throw new Error("Catalog Fast Path must not call external_ids"); },
    async libraryFlags() { return new Map(); },
    viewerStillActive() { return () => true; },
  };
  await catalog.fetchTitleIntel("movie", "tt0133093");
  const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
  const res = await ml.more("movie", "tt0133093");
  assert.equal(res.like.length, 20);
  assert.equal(res.collection.name, "The Matrix Collection");
  assert.equal(res.videos.length, 1);
  assert.ok(tmdbPaths.every((p) => p === "movie/603" || p === "movie/603/videos"), "no discover/person/external_ids TMDB calls");
  assert.equal(calls.filter((c) => c.url.includes("/s/v1/frt/")).length, 0, "canonical collectionId skips frt hop");
  assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "0 Worker calls");
});

test("Catalog Fast Path falls back on restricted audience, AI on, <12 eligible, keeps live collections, and tmdb_col alias uses frt", async () => {
  const tShard = shardOf("tt0133093", NEIGHBOR_SHARD_BITS);
  const nbShard = shardOf("movie:603", NEIGHBOR_SHARD_BITS);
  const frShard = shardOf("tvdb:3", SHARD_BITS);
  const strongNeighbors = Array.from({ length: 14 }, (_, i) => ({
    id: `movie:${1000 + i}`, catalogId: `movie:${1000 + i}`, media: "movie",
    tmdbId: 1000 + i, imdbId: `tt00100${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2005-01-01", posterPath: `/n${i}.jpg`,
    genreIds: [28, 878], score: 820 - i * 5, sim: 860 - i * 15, why: ["Cyberpunk"], isAdult: false,
    scores: { tmdb: { r: 7.9, v: 2000 } },
  }));
  const fullDetail = (id = 603, media = "movie") => ({
    id, title: "Title", name: "Title", original_language: "en", genres: [{ id: 28 }],
    keywords: { keywords: [], results: [] }, credits: { crew: [] },
    recommendations: { results: [] }, similar: { results: [] },
  });

  // 1. Restricted audience (kidsSafe) must NOT take fast path or touch static host
  {
    const { catalog, host, calls } = makeHarness({
      [`https://static.test/s/v1/t/${tShard}.json`]: {
        "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", genreIds: [28, 878], collectionId: "tvdb:3" },
      },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: {
        "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: strongNeighbors, semantic: [] },
      },
      [`https://worker.test/v1/neighbors/movie:603?limit=18&media=movie&kidsSafe=1&semantic=1`]: { neighbors: [], semantic: [] },
      [`https://worker.test/v1/franchise/tt0133093?kidsSafe=1`]: { collectionId: null, items: [] },
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false }, viewer: { id: "kid1", kids: true } } });
    let detailCalled = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") { detailCalled++; return fullDetail(603); }
        if (path === "movie/603/videos") return { results: [] };
        return {};
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    await ml.more("movie", "tt0133093");
    assert.equal(detailCalled, 1, "kids profile must skip Catalog Fast Path and run full TMDB detail");
    assert.equal(calls.filter((c) => c.url.includes("/s/v1/t/")).length, 0, "kids profile never prestarts fast-path static title shard");
  }

  // 1a. 18+ profile must skip Catalog Fast Path AND never touch static shards
  {
    const { catalog, host, calls } = makeHarness({
      [`https://static.test/s/v1/t/${tShard}.json`]: {
        "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", genreIds: [28, 878], collectionId: "tvdb:3" },
      },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: {
        "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: strongNeighbors, semantic: [] },
      },
      [`https://worker.test/v1/neighbors/movie:603?limit=18&media=movie&includeAdult=1&semantic=1`]: { neighbors: [], semantic: [] },
      [`https://worker.test/v1/franchise/tt0133093?includeAdult=1`]: { collectionId: null, items: [] },
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false }, viewer: { id: "adult1", kids: false } } });
    host.viewer.setAllowAdult(true);
    let detailCalled = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") { detailCalled++; return fullDetail(603); }
        if (path === "movie/603/videos") return { results: [] };
        return {};
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    await ml.more("movie", "tt0133093");
    assert.equal(detailCalled, 1, "18+ profile must skip Catalog Fast Path and run full TMDB detail");
    assert.equal(calls.filter((c) => c.url.startsWith("https://static.test/")).length, 0, "18+ profile never reads static shards");
  }

  // 1b. AI rerank on takes C2 fast path (runs TMDB detail + AI rerank, skips discover/credits fan-out)
  {
    const { catalog, host } = makeHarness({
      [`https://static.test/s/v1/t/${tShard}.json`]: {
        "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", genreIds: [28, 878], collectionId: "tvdb:3" },
      },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: {
        "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: strongNeighbors, semantic: [] },
      },
      [`https://static.test/s/v1/fr/${frShard}.json`]: {
        "tvdb:3": { schemaVersion: 1, collectionId: "tvdb:3", name: "The Matrix", items: [
          { id: "tt0133093", imdbId: "tt0133093", media: "movie", tmdbId: 603, title: "The Matrix", releaseDate: "1999-03-31", posterPath: "/m1.jpg" },
          { id: "tt0234215", imdbId: "tt0234215", media: "movie", tmdbId: 604, title: "Reloaded", releaseDate: "2003-05-15", posterPath: "/m2.jpg" },
        ] },
      },
      [`https://static.test/s/v1/frt/${shardOf("tt0133093", SHARD_BITS)}.json`]: { "tt0133093": "tvdb:3" },
    }, { hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true } } });
    let detailCalled = 0;
    let discoverCalled = 0;
    let aiRefineDone;
    const aiRefineP = new Promise((r) => { aiRefineDone = r; });
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") { detailCalled++; return fullDetail(603); }
        if (path === "movie/603/videos") return { results: [] };
        if (path.startsWith("discover/") || path.startsWith("person/")) { discoverCalled++; return { total_results: 0, results: [], crew: [] }; }
        return {};
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = {
      key: () => "or-key",
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai1",
      cachedMoreLike: () => null,
      rerankMoreLike: async (target, cands) => {
        aiRefineDone({ target, count: cands.length });
        return { list: [...cands].reverse(), applied: true, aiFailed: false };
      },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    const res = await ml.more("movie", "tt0133093");
    const aiCall = await aiRefineP;
    assert.equal(detailCalled, 1, "C2 + AI must fetch parallel TMDB detail");
    assert.equal(discoverCalled, 0, "C2 + AI must skip TMDB discover/credits fan-out");
    assert.ok(res.like.length >= 12, "C2 + AI returns fast list immediately");
    assert.ok(aiCall.count >= 12, "background AI reranker receives C2 candidate pool");
  }

  // 2. Weak neighbors (<0.45 sim, no shared genre, low votes) fail eligibility filter (<12) -> falls back to TMDB detail
  {
    const weakNeighbors = Array.from({ length: 14 }, (_, i) => ({
      id: `movie:${3000 + i}`, catalogId: `movie:${3000 + i}`, media: "movie",
      tmdbId: 3000 + i, imdbId: `tt00300${String(i).padStart(2, "0")}`,
      title: `Weak ${i}`, releaseDate: "2005-01-01", posterPath: `/w${i}.jpg`,
      genreIds: [99], score: 500, sim: 250, why: [], isAdult: false,
      scores: { tmdb: { r: 6.0, v: 10 } },
    }));
    const { catalog, host } = makeHarness({
      [`https://static.test/s/v1/t/${tShard}.json`]: {
        "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", genreIds: [28, 878], collectionId: "tvdb:3" },
      },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: {
        "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: weakNeighbors, semantic: [] },
      },
      [`https://static.test/s/v1/fr/${frShard}.json`]: { "tvdb:3": { schemaVersion: 1, collectionId: "tvdb:3", name: "The Matrix", items: [] } },
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    let detailCalled = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") { detailCalled++; return fullDetail(603); }
        if (path === "movie/603/videos") return { results: [] };
        return {};
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    await ml.more("movie", "tt0133093");
    assert.equal(detailCalled, 1, "weak neighbors failing eligibility filter must fall back to full TMDB path");
  }

  // 3. Series without catalog collectionId: C2 supplies the candidates (0 discover) while its creators are still asked for siblings
  {
    const sId = "tt0944947";
    const stShard = shardOf(sId, NEIGHBOR_SHARD_BITS);
    const snbShard = shardOf("tv:1399", NEIGHBOR_SHARD_BITS);
    const sfrtShard = shardOf(sId, SHARD_BITS);
    const tvNeighbors = Array.from({ length: 14 }, (_, i) => ({
      id: `tv:${4000 + i}`, catalogId: `tv:${4000 + i}`, media: "tv",
      tmdbId: 4000 + i, imdbId: `tt00400${String(i).padStart(2, "0")}`,
      title: `Show ${i}`, releaseDate: "2012-01-01", posterPath: `/tv${i}.jpg`,
      genreIds: [18, 10765], score: 850, sim: 800, why: ["Fantasy"], isAdult: false,
      scores: { tmdb: { r: 8.1, v: 1500 } },
    }));
    const { catalog, host } = makeHarness({
      [`https://static.test/s/v1/t/${stShard}.json`]: {
        [sId]: { id: sId, catalogId: "tv:1399", media: "tv", tmdbId: 1399, imdbId: sId, title: "Example Series", genreIds: [18, 10765], collectionId: null },
      },
      [`https://static.test/s/v1/nb/${snbShard}.json`]: {
        "tv:1399": { id: sId, catalogId: "tv:1399", neighbors: tvNeighbors, semantic: [] },
      },
      [`https://static.test/s/v1/frt/${sfrtShard}.json`]: {},
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false } } });
    const paths = [];
    const search = {
      async tmdbFind() { return { tv_results: [{ id: 1399 }] }; },
      async get(path) {
        paths.push(path);
        if (path === "tv/1399") return { ...fullDetail(1399, "tv"), ...FAN_OUT_BAIT, created_by: [{ id: 9813 }] };
        if (path === "person/9813/tv_credits") return { crew: [] };
        if (path === "tv/1399/videos") return { results: [] };
        return {};
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    const res = await ml.more("series", sId);
    assert.equal(res.like.length, 14, "C2 supplies the candidates");
    assert.deepEqual(paths.filter((x) => x.startsWith("discover/")), [], "0 discover calls");
    assert.ok(paths.includes("person/9813/tv_credits"), "creators are still asked for sibling series");
  }

  // 4. `tmdb_col:` alias in cached title intel still resolves via `/s/v1/frt/` (never skips frt)
  {
    const aliasId = "tt0120737";
    const atShard = shardOf(aliasId, NEIGHBOR_SHARD_BITS);
    const afrtShard = shardOf(aliasId, SHARD_BITS);
    const afrShard = shardOf("tvdb:119", SHARD_BITS);
    const { catalog, calls } = makeHarness({
      [`https://static.test/s/v1/t/${atShard}.json`]: {
        [aliasId]: { id: aliasId, catalogId: "movie:120", media: "movie", tmdbId: 120, imdbId: aliasId, title: "LOTR", genreIds: [12, 14], collectionId: "tmdb_col:119" },
      },
      [`https://static.test/s/v1/frt/${afrtShard}.json`]: { [aliasId]: "tvdb:119" },
      [`https://static.test/s/v1/fr/${afrShard}.json`]: {
        "tvdb:119": { schemaVersion: 1, collectionId: "tvdb:119", name: "LOTR", items: [{ imdbId: aliasId, media: "movie", tmdbId: 120, title: "LOTR" }] },
      },
    });
    await catalog.fetchTitleIntel("movie", aliasId);
    const fr = await catalog.fetchFranchise(aliasId);
    assert.equal(fr.name, "LOTR");
    assert.equal(calls.filter((c) => c.url.includes("/s/v1/frt/")).length, 1, "tmdb_col alias must still resolve through frt");
  }

  // 5. Fast-path miss starts TMDB detail in parallel with slow static `nb` (zero added wait)
  {
    let nbResolvedAt = 0;
    let detailStartedAt = 0;
    const { catalog, host } = makeHarness({
      [`https://static.test/s/v1/t/${tShard}.json`]: {
        "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", genreIds: [28, 878], collectionId: null },
      },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: async () => {
        await new Promise((r) => setTimeout(r, 150));
        nbResolvedAt = Date.now();
        return makeResponse(200, { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: [], semantic: [] } });
      },
      [`https://static.test/s/v1/frt/${shardOf("tt0133093", SHARD_BITS)}.json`]: {},
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    await catalog.fetchTitleIntel("movie", "tt0133093");
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") { detailStartedAt = Date.now(); return fullDetail(603); }
        if (path === "movie/603/videos") return { results: [] };
        return {};
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    await ml.more("movie", "tt0133093");
    assert.ok(detailStartedAt > 0 && nbResolvedAt > 0 && detailStartedAt < nbResolvedAt, "TMDB detail must start before slow nb finishes");
  }

  // 6. Movie with catalog `collectionId: null` but TMDB `belongs_to_collection` keeps its Collection with 0 discover calls
  {
    const { catalog, host } = makeHarness({
      [`https://static.test/s/v1/t/${tShard}.json`]: {
        "tt0133093": { id: "tt0133093", catalogId: "movie:603", media: "movie", tmdbId: 603, imdbId: "tt0133093", title: "The Matrix", genreIds: [28, 878], collectionId: null },
      },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: {
        "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: strongNeighbors, semantic: [] },
      },
      [`https://static.test/s/v1/frt/${shardOf("tt0133093", SHARD_BITS)}.json`]: {},
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    await catalog.fetchTitleIntel("movie", "tt0133093");
    const paths = [];
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        paths.push(path);
        if (path === "movie/603") return { ...fullDetail(603), ...FAN_OUT_BAIT, belongs_to_collection: { id: 2344, name: "TMDB Matrix" } };
        if (path === "collection/2344") {
          return {
            name: "TMDB Matrix",
            parts: [
              { id: 603, title: "The Matrix", release_date: "1999-03-31", poster_path: "/m1.jpg" },
              { id: 604, title: "Reloaded", release_date: "2003-05-15", poster_path: "/m2.jpg" },
            ],
          };
        }
        if (path === "movie/603/videos") return { results: [] };
        return {};
      },
      async imdb(media, tid) { return tid === 604 ? "tt0234215" : "tt0133093"; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    const res = await ml.more("movie", "tt0133093");
    assert.equal(res.collection?.name, "TMDB Matrix", "movie with TMDB belongs_to_collection must not drop its Collection row");
    assert.equal(res.like.length, 14);
    assert.deepEqual(paths.filter((x) => x.startsWith("discover/")), [], "0 discover calls");
  }
});

// A title the static catalog has neighbors for but no franchise (`frt: MISS`), so C2 has the candidates and the
// collection has to be looked up live.
function standaloneTitle({ type, imdbId, tmdbId, detail, get = {}, imdb = {}, anilist = null, tvdbKey = "", neighborCount = 14,
  title = {}, semanticOnly = false, routes = {}, ai = null }) {
  const media = type === "movie" ? "movie" : "tv";
  const neighbors = Array.from({ length: neighborCount }, (_, i) => ({
    id: `${media}:${7000 + i}`, catalogId: `${media}:${7000 + i}`, media,
    tmdbId: 7000 + i, imdbId: `tt00700${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2019-01-01", posterPath: `/k${i}.jpg`,
    genreIds: [16], score: 850, sim: 800, why: ["Action"], isAdult: false,
    scores: { tmdb: { r: 8.1, v: 1500 } },
  }));
  const { catalog, host, calls } = makeHarness({
    "https://static.test/s/v1/ids.json": { v: 1, m: [], t: [] },
    [`https://static.test/s/v1/nb/${shardOf(`${media}:${tmdbId}`, NEIGHBOR_SHARD_BITS)}.json`]: {
      [`${media}:${tmdbId}`]: { id: imdbId, catalogId: `${media}:${tmdbId}`, neighbors: semanticOnly ? [] : neighbors, semantic: semanticOnly ? neighbors : [] },
    },
    [`https://static.test/s/v1/t/${shardOf(imdbId, NEIGHBOR_SHARD_BITS)}.json`]: {
      [imdbId]: { id: imdbId, catalogId: `${media}:${tmdbId}`, media, tmdbId, imdbId, collectionId: null, ...title },
    },
    ...routes,
    _fallback: (url) => (url.startsWith("https://static.test/s/v1/frt/") ? makeResponse(200, {}) : makeResponse(404, {})),
  }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: semanticOnly, veraAiRerank: false } } });
  const paths = [];
  const aniQueries = [];
  const search = {
    async tmdbFind() { return { movie_results: [{ id: tmdbId }], tv_results: [{ id: tmdbId }] }; },
    async get(path) {
      paths.push(path);
      if (path === `${media}/${tmdbId}`) {
        return {
          id: tmdbId, genres: [{ id: 16 }], poster_path: "/self.jpg", credits: { crew: [] },
          recommendations: { results: [] }, similar: { results: [] }, ...FAN_OUT_BAIT, ...detail,
        };
      }
      if (path === `${media}/${tmdbId}/videos`) return { results: [] };
      if (get[path]) return get[path];
      if (path.startsWith("discover/")) return { total_results: 0, results: [] };
      throw new Error("unexpected TMDB call " + path);
    },
    async imdb(m, id) { return imdb[`${m}:${id}`] || null; },
    async libraryFlags() { return new Map(); },
    viewerStillActive() { return () => true; },
  };
  const ml = createMoreLike({
    host, search, catalog, vectors: veraVectors, ...(ai ? { ai } : {}),
    tags: { tvdbKey: () => tvdbKey, warm() {} },
    anilist: { async query(q, vars) { aniQueries.push(vars.search); return anilist ? anilist() : { ok: false, notFound: true }; } },
  });
  const discover = () => paths.filter((x) => x.startsWith("discover/")).length;
  const worker = () => calls.filter((c) => c.url.startsWith("https://worker.test/")).length;
  // (`more()` leaves `complete` out of what the page gets)
  const run = () => ml.moreOf(type, imdbId);
  return { ml, run, paths, aniQueries, discover, worker, calls, catalog };
}

const soloLeveling = (opts = {}) => standaloneTitle({
  type: "series", imdbId: "tt21209876", tmdbId: 127532,
  detail: { name: "Solo Leveling", original_language: "ja", first_air_date: "2024-01-07", created_by: [] },
  anilist: () => ({
    ok: true,
    data: {
      Media: {
        id: 1, title: { english: "Solo Leveling" }, startDate: { year: 2024, month: 1, day: 7 },
        relations: {
          edges: [{
            relationType: "SUMMARY",
            node: { id: 2, title: { english: "Solo Leveling: ReAwakening" }, startDate: { year: 2024, month: 11, day: 26 }, format: "MOVIE", isAdult: false },
          }],
        },
      },
    },
  }),
  get: {
    "search/movie": { results: [{ id: 1184918, title: "Solo Leveling: ReAwakening", release_date: "2024-11-26", poster_path: "/re.jpg" }] },
  },
  imdb: { "movie:1184918": "tt33428606" },
  ...opts,
});

test("decoupled C2: a standalone anime series keeps its AniList collection with 0 discover and 0 Worker calls", async () => {
  const t = soloLeveling();
  const res = await t.run();
  assert.equal(t.discover(), 0);
  assert.equal(t.worker(), 0);
  assert.equal(t.calls.filter((c) => c.url.includes("/s/v1/frt/")).length, 1, "the static franchise is asked once");
  assert.equal(res.like.length, 14);
  assert.deepEqual(t.aniQueries, ["Solo Leveling"]);
  assert.equal(res.collection.name, "Solo Leveling Collection");
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt21209876", "tt33428606"]);
  assert.equal(res.complete, true);
});

test("decoupled C2: a standalone anime movie still asks TVDB and AniList, with 0 discover calls", async () => {
  const t = standaloneTitle({
    type: "movie", imdbId: "tt5311514", tmdbId: 372058, tvdbKey: "tv",
    detail: { title: "Your Name.", original_language: "ja", release_date: "2016-08-26" },
  });
  let tvdbAsked = 0;
  t.ml.tvdbCollection = async () => { tvdbAsked++; return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: true }; };
  const res = await t.run();
  assert.equal(t.discover(), 0);
  assert.equal(tvdbAsked, 1);
  assert.deepEqual(t.aniQueries, ["Your Name."]);
  assert.equal(res.like.length, 14);
  assert.equal(res.collection, undefined);
  assert.equal(res.complete, true);
});

const toBeHeroX = (opts = {}) => standaloneTitle({
  type: "series", imdbId: "tt32252772", tmdbId: 261343,
  detail: { name: "To Be Hero X", original_language: "zh", first_air_date: "2025-04-06", created_by: [{ id: 77 }] },
  get: {
    "person/77/tv_credits": {
      crew: [{ id: 67063, name: "To Be Hero", job: "Creator", first_air_date: "2016-09-29", poster_path: "/tbh.jpg", genre_ids: [16], vote_count: 40 }],
    },
    "tv/67063": { id: 67063, created_by: [{ id: 77 }] },
  },
  imdb: { "tv:67063": "tt6148226" },
  ...opts,
});

test("decoupled C2: a series keeps the collection its creator's earlier series makes, with 0 discover calls", async () => {
  const t = toBeHeroX();
  const res = await t.run();
  assert.equal(t.discover(), 0);
  assert.equal(t.paths.filter((x) => x === "person/77/tv_credits").length, 1);
  assert.equal(res.like.length, 14);
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt6148226", "tt32252772"]);
  assert.equal(res.complete, true);
});

test("decoupled C2: a collection lookup that failed keeps the answer from counting as complete", async () => {
  const ani = soloLeveling({ anilist: () => ({ ok: false }) });
  const a = await ani.run();
  assert.equal(ani.discover(), 0);
  assert.equal(a.like.length, 14, "the picks are still shown");
  assert.equal(a.complete, false);

  const tvdb = soloLeveling({ tvdbKey: "tv", anilist: () => ({ ok: false, notFound: true }) });
  tvdb.ml.tvdbCollection = async () => { throw new Error("TVDB down"); };
  assert.equal((await tvdb.run()).complete, false);

  const credits = toBeHeroX({ get: {} });
  const c = await credits.run();
  assert.equal(credits.discover(), 0);
  assert.equal(c.like.length, 14);
  assert.equal(c.complete, false, "creators that couldn't be read may hide a sibling");
});

test("decoupled C2: too few picks left beside the collection falls back to discover without asking anything twice", async () => {
  // 12 neighbors, one of them the sibling the collection takes: 11 are left.
  const t = toBeHeroX({ neighborCount: 12, imdb: { "tv:7000": "tt0070000" }, get: {
    "person/77/tv_credits": {
      crew: [{ id: 7000, name: "To Be Hero", job: "Creator", first_air_date: "2016-09-29", poster_path: "/tbh.jpg", genre_ids: [16], vote_count: 40 }],
    },
    "tv/7000": { id: 7000, created_by: [{ id: 77 }] },
  } });
  const res = await t.run();
  assert.ok(t.discover() > 0);
  assert.equal(t.paths.filter((x) => x === "person/77/tv_credits").length, 1, "the creators' credits are reused");
  assert.equal(t.calls.filter((c) => c.url.includes("/s/v1/nb/")).length, 1, "the neighbors are reused");
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt0070000", "tt32252772"]);
  assert.equal(res.like.length, 11);
  assert.ok(!res.like.some((x) => x.id === "tt0070000"), "the collection isn't repeated in More Like This");
});

test("an anime's TVDB and AniList collections are asked together, and TVDB wins", async () => {
  const col = (name) => ({
    collection: { name, items: [
      { id: "tt21209876", type: "series", name: "Solo Leveling", year: "2024", releaseDate: "2024-01-07" },
      { id: "tt33428606", type: "movie", name: "ReAwakening", year: "2024", releaseDate: "2024-11-26" },
    ] },
    tmdbIds: new Set(), tmdbByImdb: new Map(), complete: true,
  });
  const none = (complete = true) => ({ collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete });
  // Each one answers only once the other has been asked: one after the other, this would never finish.
  const together = (tvdbAnswer, aniAnswer) => {
    const t = soloLeveling({ tvdbKey: "tv" });
    let tvdbAsked, aniAsked;
    const tvdbStarted = new Promise((r) => { tvdbAsked = r; });
    const aniStarted = new Promise((r) => { aniAsked = r; });
    t.ml.tvdbCollection = async () => { tvdbAsked(); await aniStarted; return tvdbAnswer(); };
    t.ml.anilistCollection = async (...args) => { aniAsked(); await tvdbStarted; return aniAnswer(...args); };
    return t.run();
  };

  const both = await together(() => col("TVDB"), () => col("AniList"));
  assert.equal(both.collection.name, "TVDB");

  const aniFails = await together(() => col("TVDB"), () => { throw new Error("AniList down"); });
  assert.equal(aniFails.collection.name, "TVDB");
  assert.equal(aniFails.complete, true, "an AniList failure says nothing when TVDB has the list");

  // TVDB doesn't wait for an AniList that never answers, and what AniList would ask next is called off.
  let aniValid;
  const aniHangs = await together(() => col("TVDB"), (type, id, d, today, valid) => { aniValid = valid; return new Promise(() => {}); });
  assert.equal(aniHangs.collection.name, "TVDB");
  assert.equal(aniValid(), false);

  const aniOnly = await together(() => none(), () => col("AniList"));
  assert.equal(aniOnly.collection.name, "AniList");
  assert.equal(aniOnly.complete, true);

  const tvdbFails = await together(() => { throw new Error("TVDB down"); }, () => col("AniList"));
  assert.equal(tvdbFails.collection.name, "AniList");
  assert.equal(tvdbFails.complete, false);

  const neither = await together(() => none(), () => none(false));
  assert.equal(neither.collection, undefined);
  assert.equal(neither.complete, false);
});

test("decoupled C2 with AI reranking on: the order is asked for in the background, and only once the collection is known", async () => {
  const pools = [];
  const ai = {
    rerankEnabled: () => true, enabled: () => true, cacheTag: () => "t", cachedMoreLike: () => null,
    async rerankMoreLike(target, pool, opts) {
      pools.push({ tag: opts.poolTag, size: pool.length });
      return { applied: true, list: [...pool].reverse() };
    },
  };
  const t = soloLeveling({ ai });
  const res = await t.run();
  assert.equal(t.discover(), 0);
  assert.equal(res.complete, true);
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt21209876", "tt33428606"]);
  assert.deepEqual(pools, [], "the page doesn't wait for the AI");
  const better = await res.refine();
  assert.deepEqual(pools, [{ tag: "c2", size: 14 }]);
  assert.deepEqual(better.map((x) => x.id), res.like.map((x) => x.id).reverse());

  const failed = await soloLeveling({ ai, anilist: () => ({ ok: false }) }).run();
  assert.equal(failed.complete, false);
  assert.equal(failed.refine, undefined, "no AI order for an answer whose collection failed");
});

// Counts the live TVDB lookups of a `standaloneTitle` and answers "no list" to each.
function countTvdb(t) {
  t.tvdbAsked = 0;
  t.ml.tvdbCollection = async () => {
    t.tvdbAsked++;
    return { collection: null, tmdbIds: new Set(), tmdbByImdb: new Map(), complete: true };
  };
  return t;
}

test("Step 5: a checked standalone anime skips AniList while still asking TVDB when a TVDB key is configured", async () => {
  for (const [type, extra] of [
    ["series", { imdbId: "tt21209876", tmdbId: 127532, detail: { name: "Solo Show", original_language: "ja", first_air_date: "2024-01-07", created_by: [] } }],
    ["movie", { imdbId: "tt5311514", tmdbId: 372058, detail: { title: "Your Name.", original_language: "ja", release_date: "2016-08-26" } }],
  ]) {
    // With no TVDB key: 0 AniList, 0 TVDB, 0 discover, 0 Worker
    const noTvdb = standaloneTitle({ type, tvdbKey: "", title: { franchiseChecked: true }, ...extra });
    const res0 = await noTvdb.run();
    assert.deepEqual(noTvdb.aniQueries, [], `${type} (no TVDB key): 0 AniList calls`);
    assert.equal(noTvdb.discover(), 0);
    assert.equal(noTvdb.worker(), 0);
    assert.equal(res0.like.length, 14);
    assert.equal(res0.collection, undefined);
    assert.equal(res0.complete, true);
    assert.equal(noTvdb.catalog.franchiseEvidence(extra.imdbId), "staticMiss");

    // With a TVDB key: 0 AniList, but TVDB STILL runs (preserves unofficial TVDB fan lists!)
    const withTvdb = countTvdb(standaloneTitle({ type, tvdbKey: "tv", title: { franchiseChecked: true }, ...extra }));
    const res1 = await withTvdb.run();
    assert.deepEqual(withTvdb.aniQueries, [], `${type} (with TVDB key): 0 AniList calls`);
    assert.equal(withTvdb.tvdbAsked, 1, `${type} (with TVDB key): TVDB still runs for unofficial lists`);
    assert.equal(withTvdb.discover(), 0);
    assert.equal(res1.complete, true);
  }
});

test("Step 5: an unchecked anime still asks AniList and finds its film", async () => {
  for (const title of [{}, { franchiseChecked: false }, { franchiseChecked: 1 }]) {
    const t = countTvdb(soloLeveling({ tvdbKey: "tv", title }));
    const res = await t.run();
    assert.equal(t.tvdbAsked, 1);
    assert.deepEqual(t.aniQueries, ["Solo Leveling"]);
    assert.deepEqual(res.collection.items.map((x) => x.id), ["tt21209876", "tt33428606"], "ReAwakening is found");
  }
});

test("Step 5: a checked anime still asks AniList unless the miss is the static catalog's own and it has Layer 2 neighbors", async () => {
  const id = "tt21209876";
  const frt = `https://static.test/s/v1/frt/${shardOf(id, SHARD_BITS)}.json`;
  const fr = (cid) => `https://static.test/s/v1/fr/${shardOf(cid, SHARD_BITS)}.json`;
  const down = () => makeResponse(500, {});
  const cases = {
    "semantic neighbors only": [{ semanticOnly: true }, "staticMiss"],
    "Worker 404": [{ routes: { [frt]: down } }, "notFoundByWorker"],
    "Worker down too": [{ routes: { [frt]: down, [`https://worker.test/v1/franchise/${id}`]: down } }, "unavailable"],
    "Worker answer without items": [{ routes: { [frt]: down, [`https://worker.test/v1/franchise/${id}`]: { collectionId: null } } }, "unbuildable"],
    "a franchise that can't be built": [{ routes: { [frt]: { [id]: "ani:x" }, [fr("ani:x")]: { "ani:x": { name: "X", items: [] } } } }, "built"],
    "its shard names a collection the others don't have (warm)": [{ warm: true, title: { franchiseChecked: true, collectionId: "ani:gone" }, routes: { [fr("ani:gone")]: {} } }, "unbuildable"],
    "its shard names a collection the others don't have (cold)": [{ warm: false, title: { franchiseChecked: true, collectionId: "ani:gone" }, routes: { [fr("ani:gone")]: {} } }, "staticMiss"],
  };
  for (const [name, [{ warm = false, ...opts }, evidence]] of Object.entries(cases)) {
    const t = soloLeveling({ title: { franchiseChecked: true }, ...opts });
    if (warm) await t.catalog.fetchTitleIntelStatic("tv", id);
    const res = await t.run();
    assert.equal(t.catalog.franchiseEvidence(id), evidence, name);
    assert.deepEqual(t.aniQueries, ["Solo Leveling"], name);
    assert.ok(res.collection, `${name}: the collection is found live`);
  }
});

test("Step 5: a checked movie with a TMDB collection still asks for it", async () => {
  const t = countTvdb(standaloneTitle({
    type: "movie", imdbId: "tt5311514", tmdbId: 372058, tvdbKey: "tv", title: { franchiseChecked: true },
    detail: { title: "Your Name.", original_language: "ja", release_date: "2016-08-26", belongs_to_collection: { id: 9, name: "Names" } },
    get: { "collection/9": { name: "Names", parts: [
      { id: 372058, title: "Your Name.", release_date: "2016-08-26", poster_path: "/a.jpg" },
      { id: 372059, title: "My Name.", release_date: "2018-08-26", poster_path: "/b.jpg" },
    ] } },
    imdb: { "movie:372059": "tt5311515" },
  }));
  const res = await t.run();
  assert.equal(t.tvdbAsked, 1);
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt5311514", "tt5311515"]);
});

test("Step 5: a checked series still finds its creator's earlier series", async () => {
  const t = countTvdb(toBeHeroX({ tvdbKey: "tv", title: { franchiseChecked: true } }));
  const own = [];
  const ask = t.ml.tvdbCollection;
  t.ml.tvdbCollection = async (type, id) => { own.push(id); return ask(); };
  const res = await t.run();
  assert.ok(own.includes("tt32252772"), "TVDB still runs when configured (unofficial fan lists)");
  assert.equal(t.paths.filter((x) => x === "person/77/tv_credits").length, 1);
  assert.equal(t.discover(), 0);
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt6148226", "tt32252772"]);
  assert.equal(res.complete, true);
});

test("title intelligence keeps mainStudios and franchiseChecked from the static shard", async () => {
  const id = "tt1355642";
  const make = () => makeHarness({
    [`https://static.test/s/v1/t/${shardOf(id, NEIGHBOR_SHARD_BITS)}.json`]: {
      [id]: { id, media: "tv", tmdbId: 31911, imdbId: id, mainStudios: ["Bones"], franchiseChecked: true },
    },
  }).catalog;
  for (const read of ["fetchTitleIntel", "fetchTitleIntelStatic"]) {
    const catalog = make();
    for (const title of [await catalog[read]("tv", id), catalog.cachedTitleIntel("tv", id)]) {
      assert.deepEqual(title.mainStudios, ["Bones"]);
      assert.equal(title.franchiseChecked, true);
    }
  }
});

test("decoupled C2: hanging external_ids with <12 catalog neighbors never exhausts deadline or drops resolved collection", async () => {
  const timers = [];
  const track = (fn, ms) => { const t = setTimeout(fn, ms); timers.push(t); return t; };
  const hang = () => new Promise((r) => { track(r, 30_000); });
  try {
  const recs = Array.from({ length: 4 }, (_, i) => ({
    id: 8100 + i, name: `Rec ${i}`, first_air_date: "2021-01-01", poster_path: `/r${i}.jpg`,
    genre_ids: [16], vote_average: 8.0, vote_count: 1000,
  }));
  const neighbors = Array.from({ length: 10 }, (_, i) => ({
    id: `tv:${7000 + i}`, catalogId: `tv:${7000 + i}`, media: "tv",
    tmdbId: 7000 + i, imdbId: `tt00700${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2019-01-01", posterPath: `/k${i}.jpg`,
    genreIds: [16], score: 850, sim: 800, why: ["Action"], isAdult: false,
    scores: { tmdb: { r: 8.1, v: 1500 } },
  }));
  const { catalog, host } = makeHarness({
    "https://static.test/s/v1/ids.json": { v: 1, m: [], t: [] },
    [`https://static.test/s/v1/nb/${shardOf("tv:127532", NEIGHBOR_SHARD_BITS)}.json`]: {
      "tv:127532": { id: "tt21209876", catalogId: "tv:127532", neighbors, semantic: [] },
    },
    _fallback: (url) => (url.startsWith("https://static.test/s/v1/frt/") ? makeResponse(200, {}) : makeResponse(404, {})),
  }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
  const search = {
    async tmdbFind() { return { movie_results: [], tv_results: [{ id: 127532 }] }; },
    async get(path) {
      if (path === "tv/127532") {
        return {
          id: 127532, name: "Solo Leveling", original_language: "ja", first_air_date: "2024-01-07",
          genres: [{ id: 16 }], poster_path: "/self.jpg", credits: { crew: [] }, created_by: [],
          recommendations: { results: recs }, similar: { results: [] }, ...FAN_OUT_BAIT,
        };
      }
      if (path === "tv/127532/videos") return { results: [{ site: "YouTube", key: "abc123", name: "Trailer", type: "Trailer", official: true }] };
      if (path === "search/movie") return { results: [{ id: 1357633, title: "Solo Leveling -ReAwakening-", release_date: "2024-11-26", poster_path: "/rw.jpg" }] };
      if (path.startsWith("discover/")) {
        // Outlast the remaining deadline so fallback discover times out and must preserve the collection.
        await new Promise((r) => track(r, 6000));
        return { total_results: 0, results: [] };
      }
      return { results: [] };
    },
    async imdb(media, id) {
      if (media === "movie" && id === 1357633) return "tt33428606";
      // Hang TMDB /external_ids for the 4 recs (ref'd timer keeps Node 22 event loop alive until cleared)
      return hang();
    },
    async libraryFlags() { return new Map(); },
    viewerStillActive() { return () => true; },
  };
  const ml = createMoreLike({
    host, search, catalog, vectors: veraVectors,
    tags: { tvdbKey: () => "", warm() {} },
    anilist: {
      async query() {
        return {
          ok: true,
          data: {
            Media: {
              id: 1, title: { english: "Solo Leveling" }, startDate: { year: 2024, month: 1, day: 7 },
              relations: { edges: [{ relationType: "SUMMARY", node: { id: 2, format: "MOVIE", isAdult: false, title: { english: "Solo Leveling -ReAwakening-" }, startDate: { year: 2024, month: 11, day: 26 } } }] },
            },
          },
        };
      },
    },
  });
  ml.MORE_DEADLINE = 3500;
  const res = await ml.moreOf("series", "tt21209876");
  assert.ok(res.collection, "resolved AniList collection must survive hanging external_ids");
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt21209876", "tt33428606"]);
  assert.ok(res.like.length >= 10, `expected >= 10 catalog picks preserved, got ${res.like.length}`);
  assert.equal(res.videos.length, 1);
  assert.equal(res.complete, false);
  } finally {
    timers.forEach(clearTimeout);
  }
});

test("catalog collection survives c2EarlyFallback even when details + ID wait leave under 5s budget and /videos hangs", async () => {
  const timers = [];
  const track = (fn, ms) => { const t = setTimeout(fn, ms); timers.push(t); return t; };
  const hang = () => new Promise((r) => { track(r, 30_000); });
  try {
  const recs = Array.from({ length: 4 }, (_, i) => ({
    id: 8200 + i, name: `Rec ${i}`, first_air_date: "2021-01-01", poster_path: `/r${i}.jpg`,
    genre_ids: [16], vote_average: 8.0, vote_count: 1000,
  }));
  const neighbors = Array.from({ length: 10 }, (_, i) => ({
    id: `tv:${7200 + i}`, catalogId: `tv:${7200 + i}`, media: "tv",
    tmdbId: 7200 + i, imdbId: `tt00720${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2019-01-01", posterPath: `/k${i}.jpg`,
    genreIds: [16], score: 850, sim: 800, why: ["Action"], isAdult: false,
    scores: { tmdb: { r: 8.1, v: 1500 } },
  }));
  const frtShard = shardOf("tt2560140", 10);
  const frShard = shardOf("ani:tt2560140", 10);
  const { catalog, host } = makeHarness({
    "https://static.test/s/v1/ids.json": { v: 1, m: [], t: [] },
    [`https://static.test/s/v1/nb/${shardOf("tv:1429", NEIGHBOR_SHARD_BITS)}.json`]: {
      "tv:1429": { id: "tt2560140", catalogId: "tv:1429", neighbors, semantic: [] },
    },
    [`https://static.test/s/v1/frt/${frtShard}.json`]: { tt2560140: "ani:tt2560140" },
    [`https://static.test/s/v1/fr/${frShard}.json`]: {
      "ani:tt2560140": {
        schemaVersion: 1, collectionId: "ani:tt2560140", name: "Attack on Titan Collection",
        items: [
          { id: "tt2560140", imdbId: "tt2560140", media: "tv", tmdbId: 1429, title: "Attack on Titan", releaseDate: "2013-04-07", posterPath: "/aot.jpg" },
          { id: "tt33175825", imdbId: "tt33175825", media: "movie", tmdbId: 1299652, title: "Attack on Titan: The Last Attack", releaseDate: "2024-11-08", posterPath: "/la.jpg" },
        ],
      },
    },
  }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
  const search = {
    async tmdbFind() { return { movie_results: [], tv_results: [{ id: 1429 }] }; },
    async get(path) {
      if (path === "tv/1429") {
        await new Promise((r) => track(r, 1200));
        return {
          id: 1429, name: "Attack on Titan", original_language: "ja", first_air_date: "2013-04-07",
          genres: [{ id: 16 }], poster_path: "/self.jpg", credits: { crew: [] }, created_by: [],
          recommendations: { results: recs }, similar: { results: [] }, ...FAN_OUT_BAIT,
        };
      }
      if (path === "tv/1429/videos") return hang(); // hanging /videos
      if (path.startsWith("discover/")) return { total_results: 0, results: [] };
      return { results: [] };
    },
    async imdb() { return hang(); }, // hanging /external_ids
    async libraryFlags() { return new Map(); },
    viewerStillActive() { return () => true; },
  };
  const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, tags: { tvdbKey: () => "", warm() {} } });
  ml.MORE_DEADLINE = 4000;
  const res = await ml.moreOf("series", "tt2560140");
  assert.ok(res.collection, "already-resolved static catalog collection must survive c2EarlyFallback under tight budget");
  assert.equal(res.collection.name, "Attack on Titan Collection");
  assert.deepEqual(res.collection.items.map((x) => x.id), ["tt2560140", "tt33175825"]);
  assert.ok(res.like.length >= 10, `expected >= 10 catalog picks preserved, got ${res.like.length}`);
  assert.equal(res.complete, false);
  } finally {
    timers.forEach(clearTimeout);
  }
});

test("C2 fast path blends TMDB recs/similar via /s/v1/ids.json with 0 external_ids, falls back on missing IDs, and isolates ids.json 404", async () => {
  const nbShard = shardOf("movie:603", NEIGHBOR_SHARD_BITS);
  const frtShard = shardOf("tt0133093", SHARD_BITS);
  const frShard = shardOf("tvdb:3", SHARD_BITS);
  const neighbors = Array.from({ length: 12 }, (_, i) => ({
    id: `movie:${1000 + i}`, catalogId: `movie:${1000 + i}`, media: "movie",
    tmdbId: 1000 + i, imdbId: `tt00100${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2005-01-01", posterPath: `/n${i}.jpg`,
    genreIds: [28, 878], score: 820 - i * 5, sim: 860 - i * 15, why: ["Cyberpunk"], isAdult: false,
    scores: { tmdb: { r: 7.9, v: 2000 } },
  }));
  const tmdbRecs = [
    { id: 76341, title: "Mad Max: Fury Road", release_date: "2015-05-15", poster_path: "/mm.jpg", genre_ids: [28, 878], vote_average: 7.6, vote_count: 22000 },
    { id: 88888, title: "Brand New Rec", release_date: "2026-01-10", poster_path: "/bn.jpg", genre_ids: [28, 878], vote_average: 8.1, vote_count: 4000 },
    { id: 99991, title: "Adult Rec", adult: true, release_date: "2020-01-01", poster_path: "/ad.jpg", genre_ids: [28, 878], vote_average: 9.0, vote_count: 9000 },
  ];
  const matrixDetail = {
    id: 603, title: "The Matrix", original_language: "en",
    genres: [{ id: 28 }, { id: 878 }],
    keywords: { keywords: [{ id: 1, name: "simulation" }] },
    credits: { crew: [{ id: 9001, job: "Director", name: "Lana Wachowski" }] },
    recommendations: { results: tmdbRecs },
    similar: { results: [] },
  };
  const frBody = {
    "tvdb:3": {
      schemaVersion: 1, collectionId: "tvdb:3", name: "The Matrix Collection",
      items: [
        { id: "tt0133093", imdbId: "tt0133093", media: "movie", tmdbId: 603, title: "The Matrix", releaseDate: "1999-03-31", posterPath: "/m1.jpg" },
        { id: "tt0234215", imdbId: "tt0234215", media: "movie", tmdbId: 604, title: "Reloaded", releaseDate: "2003-05-15", posterPath: "/m2.jpg" },
      ],
    },
  };

  // 1. Both TMDB-only recs present in /s/v1/ids.json -> merged into C2 with 0 external_ids, 0 discover, 0 Worker calls
  {
    const { catalog, host, calls } = makeHarness({
      "https://static.test/s/v1/ids.json": { v: 1, m: [603, 133093, 76341, 1392190, 88888, 9988888], t: [] },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors, semantic: [] } },
      [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tvdb:3" },
      [`https://static.test/s/v1/fr/${frShard}.json`]: frBody,
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false } } });
    let findCalls = 0;
    let extCalls = 0;
    const tmdbPaths = [];
    const search = {
      async tmdbFind() { findCalls++; return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        tmdbPaths.push(path);
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 must not call TMDB fan-out " + path);
      },
      async imdb() { extCalls++; throw new Error("C2 must resolve mapped recs via ids.json without external_ids"); },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    let warmCalls = 0;
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, tags: { warm() { warmCalls++; } } });
    const res = await ml.more("movie", "tt0133093");
    assert.equal(extCalls, 0, "0 /external_ids calls when recs are in ids.json");
    assert.equal(warmCalls, 0, "AI-off C2 must NOT call veraTags.warm (keeps 0 Worker calls)");
    assert.ok(res.like.some((x) => x.id === "tt1392190"), "TMDB rec Mad Max merged via ids.json");
    assert.ok(res.like.some((x) => x.id === "tt9988888"), "TMDB rec Brand New merged via ids.json");
    assert.ok(!res.like.some((x) => x.name === "Adult Rec"), "adult:true TMDB rec must never appear in C2");
    assert.ok(tmdbPaths.every((p) => p === "movie/603" || p === "movie/603/videos"), "0 discover/person fan-out");
    assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "0 Worker calls");

    // Second open (different cache key cleared) skips tmdbFind via already-loaded ids.json!
    findCalls = 0;
    const ml2 = createMoreLike({ host, search, catalog, vectors: veraVectors });
    const res2 = await ml2.more("movie", "tt0133093");
    assert.equal(findCalls, 0, "warm ids.json skips TMDB /find on cold title open");
    assert.ok(res2.like.some((x) => x.id === "tt1392190"));
  }

  // 2. Partial miss in ids.json (88888 missing) -> 1 fallback /external_ids call ONLY for 88888, 0 for 76341
  {
    const { catalog, host } = makeHarness({
      "https://static.test/s/v1/ids.json": { v: 1, m: [603, 133093, 76341, 1392190], t: [] },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors, semantic: [] } },
      [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tvdb:3" },
      [`https://static.test/s/v1/fr/${frShard}.json`]: frBody,
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    const extLookups = [];
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 must not call " + path);
      },
      async imdb(media, tid) { extLookups.push(tid); return tid === 88888 ? "tt9988888" : null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    const res = await ml.more("movie", "tt0133093");
    assert.deepEqual(extLookups, [88888], "only unmapped TMDB rec hits /external_ids");
    assert.ok(res.like.some((x) => x.id === "tt1392190"));
    assert.ok(res.like.some((x) => x.id === "tt9988888"));
  }

  // 3. 404 on /s/v1/ids.json uses isolated backoff -> staticEnabled() stays true, 0 Worker calls, C2 still works via fallback
  {
    const { catalog, host, calls } = makeHarness({
      [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors, semantic: [] } },
      [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tvdb:3" },
      [`https://static.test/s/v1/fr/${frShard}.json`]: frBody,
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 must not call " + path);
      },
      async imdb(media, tid) { return tid === 76341 ? "tt1392190" : tid === 88888 ? "tt9988888" : null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    const res = await ml.more("movie", "tt0133093");
    assert.equal(catalog.staticEnabled(), true, "404 on /s/v1/ids.json must NEVER trip main staticCooldownUntil");
    assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "404 on ids.json makes 0 Worker calls");
    assert.ok(res.like.some((x) => x.id === "tt1392190"));
    const idsCallsBefore = calls.filter((c) => c.url.endsWith("/s/v1/ids.json")).length;
    assert.equal(idsCallsBefore, 1, "ids.json fetched once before backoff");
    await catalog.ensureStaticIdMap();
    assert.equal(calls.filter((c) => c.url.endsWith("/s/v1/ids.json")).length, 1, "10-min backoff prevents immediate ids.json refetch");
  }

  // 3b. Restricted audiences (kids, maxAge, 18+) NEVER request /s/v1/ids.json
  for (const [label, extraHostOpts, setAdult] of [
    ["kids", { viewer: { id: "k1", kids: true } }, false],
    ["maxAge", { viewer: { id: "t1", kids: false }, kidsAge: 13 }, false],
    ["18+", { viewer: { id: "a1", kids: false } }, true],
  ]) {
    const { catalog, host, calls } = makeHarness({
      "https://static.test/s/v1/ids.json": { v: 1, m: [603, 133093, 76341, 1392190], t: [] },
      [`https://worker.test/v1/neighbors/movie:603?limit=18&media=movie&${label === "kids" ? "kidsSafe=1" : label === "maxAge" ? "maxAge=13" : "includeAdult=1"}&semantic=1`]: { neighbors: [], semantic: [] },
      [`https://worker.test/v1/franchise/tt0133093?${label === "kids" ? "kidsSafe=1" : label === "maxAge" ? "maxAge=13" : "includeAdult=1"}`]: { collectionId: null, items: [] },
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: true, veraAiRerank: false }, ...extraHostOpts } });
    if (setAdult) host.viewer.setAllowAdult(true);
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        return { total_results: 0, results: [], crew: [] };
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    await ml.more("movie", "tt0133093");
    assert.equal(calls.filter((c) => c.url.endsWith("/s/v1/ids.json")).length, 0, `${label} viewer must NEVER fetch /s/v1/ids.json`);
  }

  // 3c. Anime standalone movie without catalog collection still asks AniList for one, with C2 supplying the candidates
  {
    const { catalog, host } = makeHarness({
      "https://static.test/s/v1/ids.json": { v: 1, m: [603, 133093, 76341, 1392190], t: [] },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors, semantic: [] } },
      [`https://static.test/s/v1/frt/${frtShard}.json`]: {},
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    let discoverCalls = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return { ...matrixDetail, original_language: "ja", genres: [{ id: 16 }, { id: 28 }] };
        if (path === "movie/603/videos") return { results: [] };
        if (path === "discover/movie") { discoverCalls++; return { total_results: 50, results: [] }; }
        return { crew: [] };
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    let aniAsked = 0;
    const ml = createMoreLike({
      host, search, catalog, vectors: veraVectors,
      anilist: { async query() { aniAsked++; return { ok: false, notFound: true }; } },
    });
    await ml.more("movie", "tt0133093");
    assert.equal(aniAsked, 1, "an anime movie without a catalog collection must still ask AniList");
    assert.equal(discoverCalls, 0, "its candidates come from C2");
  }

  // 4. Empty catalog neighbors (unindexed brand-new title) must NOT take C2 even with 12+ TMDB recs -> falls through to discover
  {
    const manyRecs = Array.from({ length: 14 }, (_, i) => ({
      id: 5000 + i, title: `TMDB Rec ${i}`, release_date: "2020-01-01", poster_path: `/r${i}.jpg`,
      genre_ids: [28, 878], vote_average: 7.5, vote_count: 2000,
    }));
    const { catalog, host } = makeHarness({
      "https://static.test/s/v1/ids.json": { v: 1, m: [603, 133093], t: [] },
      [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: [], semantic: [] } },
      [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tvdb:3" },
      [`https://static.test/s/v1/fr/${frShard}.json`]: frBody,
    }, { hostOpts: { apiKeys: { tmdbKey: "k" }, settings: { veraVectorMoreLike: false, veraAiRerank: false } } });
    let discoverCalls = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return { ...matrixDetail, recommendations: { results: manyRecs } };
        if (path === "movie/603/videos") return { results: [] };
        if (path === "discover/movie") { discoverCalls++; return { total_results: 50, results: [] }; }
        return { crew: [] };
      },
      async imdb(media, tid) { return `tt00${tid}`; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors });
    await ml.more("movie", "tt0133093");
    assert.ok(discoverCalls >= 1, "unindexed title with empty catalog neighbors must fall through to full TMDB discover");
  }
});

test("C2 fast path layers AI reranking (cached hit, background refine, full pool, incomplete guard, settings change, restricted negative control)", async () => {
  const nbShard = shardOf("movie:603", NEIGHBOR_SHARD_BITS);
  const frtShard = shardOf("tt0133093", SHARD_BITS);
  const frShard = shardOf("tvdb:3", SHARD_BITS);
  const neighbors = Array.from({ length: 18 }, (_, i) => ({
    id: `movie:${1000 + i}`, catalogId: `movie:${1000 + i}`, media: "movie",
    tmdbId: 1000 + i, imdbId: `tt00100${String(i).padStart(2, "0")}`,
    title: `Neighbor ${i}`, releaseDate: "2005-01-01", posterPath: `/n${i}.jpg`,
    genreIds: [28, 878], score: 860 - i * 5, sim: 880 - i * 10, why: ["Cyberpunk"], isAdult: false,
    scores: { tmdb: { r: 8.0, v: 3000 } },
  }));
  // 22 TMDB recs so total fastRanked pool is 40 (> MORE_KEPT + 6 = 36), testing deep candidate promotion
  const tmdbRecs = Array.from({ length: 22 }, (_, i) => ({
    id: 95000 + i,
    title: i === 21 ? "Deep Soulmate" : `TMDB Rec ${i}`,
    release_date: "2016-05-01",
    poster_path: `/r${i}.jpg`,
    genre_ids: [28, 878],
    vote_average: i === 21 ? 6.1 : 7.5 - i * 0.05,
    vote_count: i === 21 ? 500 : 5000 - i * 100,
    overview: `Overview for rec ${i}`,
  }));
  const idsPayload = {
    v: 1,
    m: [603, 133093, ...tmdbRecs.flatMap((r) => [r.id, r.id * 100])],
    t: [],
  };
  const matrixDetail = {
    id: 603,
    title: "The Matrix",
    release_date: "1999-03-31",
    original_language: "en",
    tagline: "Welcome to the Real World.",
    overview: "A computer hacker learns the true nature of reality.",
    genres: [{ id: 28, name: "Action" }, { id: 878, name: "Science Fiction" }],
    production_companies: [{ id: 174, name: "Warner Bros." }],
    keywords: { keywords: [{ id: 1, name: "simulation" }, { id: 2, name: "cyberpunk" }] },
    credits: {
      crew: [{ id: 9001, job: "Director", name: "Lana Wachowski" }],
      cast: [{ id: 6384, name: "Keanu Reeves" }, { id: 2975, name: "Laurence Fishburne" }],
    },
    recommendations: { results: tmdbRecs },
    similar: { results: [] },
  };
  const frBody = {
    "tvdb:3": {
      schemaVersion: 1, collectionId: "tvdb:3", name: "The Matrix Collection",
      items: [
        { id: "tt0133093", imdbId: "tt0133093", media: "movie", tmdbId: 603, title: "The Matrix", releaseDate: "1999-03-31", posterPath: "/m1.jpg" },
        { id: "tt0234215", imdbId: "tt0234215", media: "movie", tmdbId: 604, title: "Reloaded", releaseDate: "2003-05-15", posterPath: "/m2.jpg" },
      ],
    },
  };
  const baseRoutes = {
    "https://static.test/s/v1/ids.json": idsPayload,
    [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors, semantic: [] } },
    [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tvdb:3" },
    [`https://static.test/s/v1/fr/${frShard}.json`]: frBody,
  };

  // 1. Uncached AI: returns fast C2 immediately (0 discover, 0 external_ids, 0 Worker), refines in background with full pool + rich target, next open gets AI order
  {
    const { catalog, host, calls } = makeHarness(baseRoutes, {
      hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true } },
    });
    let releaseAi;
    let aiTargetSeen = null;
    let aiPoolLen = 0;
    let aiFinished = false;
    let extCalls = 0;
    const tmdbPaths = [];
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        tmdbPaths.push(path);
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 + AI must not call TMDB fan-out " + path);
      },
      async imdb() { extCalls++; throw new Error("C2 + AI should resolve mapped recs via ids.json"); },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = {
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai-jev",
      cachedMoreLike: () => null,
      async rerankMoreLike(target, candidates) {
        aiTargetSeen = target;
        aiPoolLen = candidates.length;
        await new Promise((r) => { releaseAi = r; });
        aiFinished = true;
        // Promote deep candidate #40 (id=95021 -> tt9502100, outside initial top 36) to #1
        const deep = candidates.find((c) => c.x.id === 95021);
        assert.ok(deep, "deep candidate beyond MORE_KEPT+6 must be present in C2 AI pool");
        return { list: [deep, ...candidates.filter((c) => c.x.id !== 95021)], applied: true, aiFailed: false };
      },
    };
    let warmCalls = 0;
    const fakeTags = { warm() { warmCalls++; } };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi, tags: fakeTags });
    const first = await ml.more("movie", "tt0133093");
    assert.equal(aiFinished, false, "page must receive C2 list immediately without waiting for OpenRouter");
    assert.ok(first.like.length >= 12, "first open returns fast C2 list");
    assert.notEqual(first.like[0].id, "tt9502100", "deep candidate is not #1 before AI refine");
    assert.equal(extCalls, 0, "0 /external_ids calls on first open");
    assert.equal(warmCalls, 0, "C2 must NOT trigger background veraTags.warm (which calls /v1/titles on Worker for >3 titles)");
    assert.ok(tmdbPaths.every((p) => p === "movie/603" || p === "movie/603/videos"), "0 discover/person fan-out");
    assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "0 Worker calls");

    // Let background refine() finish and settle into moreCache + savedAnswers
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(typeof releaseAi, "function", "background refine() must invoke rerankMoreLike");
    assert.equal(aiPoolLen, 40, "AI reranker receives full C2 candidate pool (not truncated to MORE_KEPT+6)");
    assert.deepEqual(aiTargetSeen.makers, ["Lana Wachowski"]);
    assert.deepEqual(aiTargetSeen.cast, ["Keanu Reeves", "Laurence Fishburne"]);
    assert.equal(aiTargetSeen.studio, "Warner Bros.");
    assert.deepEqual(aiTargetSeen.keywords, ["simulation", "cyberpunk"]);
    assert.equal(aiTargetSeen.tagline, "Welcome to the Real World.");
    releaseAi();
    await new Promise((r) => setTimeout(r, 25));

    const second = await ml.more("movie", "tt0133093");
    assert.equal(second.like[0].id, "tt9502100", "next open gets AI-reranked order from moreCache");
    assert.equal(extCalls, 0, "refine() also resolves deep candidate via ids.json with 0 /external_ids calls");

    // Fresh instance (simulating app restart) reads refined AI order from savedAnswers without hitting TMDB
    const mlRestart = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    const third = await mlRestart.more("movie", "tt0133093");
    assert.equal(third.like[0].id, "tt9502100", "savedAnswers persists refined C2 AI order across restarts");
  }

  // 2. Warm 14-day vera.moreLikeAi cache hit applies synchronously on C2 with 0 rerankMoreLike calls
  {
    const { catalog, host, calls } = makeHarness(baseRoutes, {
      hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true } },
    });
    let aiLiveCalls = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 + cached AI must not call " + path);
      },
      async imdb() { throw new Error("should use ids.json"); },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = {
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai-jev",
      cachedMoreLike(_target, candidates) {
        const deep = candidates.find((c) => c.x.id === 95021);
        return { list: [deep, ...candidates.filter((c) => c.x.id !== 95021)], applied: true, cached: true };
      },
      async rerankMoreLike() { aiLiveCalls++; return null; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    const res = await ml.more("movie", "tt0133093");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(res.like[0].id, "tt9502100", "cached AI order applied synchronously on first open before slicing");
    assert.equal(aiLiveCalls, 0, "cached AI hit must NOT schedule redundant background OpenRouter call");
    assert.ok(calls.every((c) => c.url.startsWith("https://static.test/")), "0 Worker calls");
  }

  // 3. Incomplete TMDB detail (missing credits/keywords) must NOT schedule AI refine or poison cache
  {
    const { catalog, host } = makeHarness(baseRoutes, {
      hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true } },
    });
    let aiLiveCalls = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return { ...matrixDetail, credits: { success: false } };
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 must not call " + path);
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = {
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai-jev",
      cachedMoreLike: () => null,
      async rerankMoreLike() { aiLiveCalls++; return null; },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    const res = await ml.more("movie", "tt0133093");
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(res.like.length >= 12, "still returns fast C2 list when credits failed");
    assert.equal(aiLiveCalls, 0, "incomplete TMDB credits/keywords must NEVER invoke AI reranker");
    assert.equal(ml.moreCache.size, 0, "incomplete answer is not kept in moreCache");
  }

  // 4. Toggling veraAiRerank OFF mid-flight aborts background refine() before writing cache
  {
    let rerankOn = true;
    const { catalog, host } = makeHarness(baseRoutes, {
      hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true } },
    });
    let releaseAi;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 must not call " + path);
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = {
      enabled: () => true,
      rerankEnabled: () => rerankOn,
      cacheTag: () => "ai-jev",
      cachedMoreLike: () => null,
      async rerankMoreLike(_t, candidates) {
        await new Promise((r) => { releaseAi = r; });
        const deep = candidates.find((c) => c.x.id === 95021);
        return { list: [deep, ...candidates.filter((c) => c.x.id !== 95021)], applied: true, aiFailed: false };
      },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    const first = await ml.more("movie", "tt0133093");
    await new Promise((r) => setTimeout(r, 15));
    rerankOn = false; // User turns AI reranking off while refine() is in flight
    releaseAi();
    await new Promise((r) => setTimeout(r, 25));
    // Re-check original cache slot: refine() must NOT have overwritten it with tt9502100
    const slot = [...ml.moreCache.values()][0];
    const cached = await slot.p;
    assert.notEqual(cached.like[0].id, "tt9502100", "toggling AI off mid-flight must discard refine() result");
    assert.equal(cached.like[0].id, first.like[0].id);
  }

  // 4b. AI failure inside refine() keeps plain C2 answer on screen and marks slot for retry
  {
    const { catalog, host } = makeHarness(baseRoutes, {
      hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true } },
    });
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        throw new Error("C2 must not call " + path);
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = {
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai-jev",
      cachedMoreLike: () => null,
      async rerankMoreLike(_t, candidates) {
        return { list: candidates, applied: false, aiFailed: true };
      },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    const first = await ml.more("movie", "tt0133093");
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(first.like.length >= 12, "plain C2 answer still served on AI failure");
    const slot = [...ml.moreCache.values()][0];
    assert.ok(slot && slot.expiresAt > Date.now(), "failed refine() marks slot with retry expiry");
  }

  // 4c. Real createMoreLikeAi isolates C2 (`poolTag: "c2"`) from full-path `vera.moreLikeAi` cache entries in both directions
  {
    const store = { items: {} };
    const fakeClient = {
      rerankEnabled: () => true,
      enabled: () => true,
      key: () => "or-key",
      model: () => "typesafe/jev-1.14",
      cacheTag: () => "jev",
      finiteNum: (n) => typeof n === "number" && Number.isFinite(n),
      cleanText: (s) => String(s || ""),
      readStore: () => store,
      writeStore: (_k, v) => { store.items = v.items; },
      saveStatus: () => {},
      isDecisionModel: async () => true,
      decide: async () => ({ ok: true, answers: {} }),
    };
    const realAi = createMoreLikeAi({ client: fakeClient });
    const target = { type: "movie", tmdbId: 603, name: "The Matrix" };
    const cands = [
      { x: { id: 1000, title: "A" }, why: {} },
      { x: { id: 1001, title: "B" }, why: {} },
    ];
    // Seed a full-path 14-day AI cache entry (no poolTag)
    const fullKey = realAi.moreCacheKey(target, { semanticOn: true, allowAdult: false });
    const c2Key = realAi.moreCacheKey(target, { semanticOn: true, allowAdult: false, poolTag: "c2" });
    assert.notEqual(c2Key, fullKey, "C2 and full-path AI cache keys must be distinct");
    store.items[fullKey] = { at: Date.now(), scores: [[1001, 3.0, 0, 0.9], [1000, 1.0, 0, 0.9]] };
    assert.ok(realAi.cachedMoreLike(target, cands, { semanticOn: true, allowAdult: false }), "full-path reads its own cache entry");
    assert.equal(realAi.cachedMoreLike(target, cands, { semanticOn: true, allowAdult: false, poolTag: "c2" }), null, "full-path cache entry must NOT match or block C2");

    // Reverse direction: C2 cache entry must NOT match or block full-path
    delete store.items[fullKey];
    store.items[c2Key] = { at: Date.now(), scores: [[1001, 3.0, 0, 0.9], [1000, 1.0, 0, 0.9]] };
    assert.ok(realAi.cachedMoreLike(target, cands, { semanticOn: true, allowAdult: false, poolTag: "c2" }), "C2 reads its own cache entry");
    assert.equal(realAi.cachedMoreLike(target, cands, { semanticOn: true, allowAdult: false }), null, "C2 cache entry must NOT match or block full-path");
  }

  // 4d. C2 fallback to full path when AI is ON (C2 fails to resolve >=12 IDs -> falls through to full path with empty poolTag, reusing preAwaited catalog)
  {
    const unmappedNeighbors = Array.from({ length: 12 }, (_, i) => ({
      id: `movie:${4000 + i}`, catalogId: `movie:${4000 + i}`, media: "movie",
      tmdbId: 4000 + i, imdbId: "", // missing imdbId so C2 must resolve via external_ids
      title: `Unmapped ${i}`, releaseDate: "2005-01-01", posterPath: `/u${i}.jpg`,
      genreIds: [28, 878], score: 820 - i * 5, sim: 850 - i * 10, why: ["Cyberpunk"], isAdult: false,
      scores: { tmdb: { r: 7.9, v: 2000 } },
    }));
    const fullDiscoverRecs = Array.from({ length: 14 }, (_, i) => ({
      id: 7000 + i, title: `Discover ${i}`, release_date: "2018-01-01", poster_path: `/d${i}.jpg`,
      genre_ids: [28, 878], vote_average: 7.8, vote_count: 3000,
    }));
    const { catalog, host, calls } = makeHarness({
      [`https://static.test/s/v1/nb/${nbShard}.json`]: { "movie:603": { id: "tt0133093", catalogId: "movie:603", neighbors: unmappedNeighbors, semantic: [] } },
      [`https://static.test/s/v1/frt/${frtShard}.json`]: { "tt0133093": "tvdb:3" },
      [`https://static.test/s/v1/fr/${frShard}.json`]: frBody,
    }, { hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: false, veraAiRerank: true } } });
    let discoverCalls = 0;
    const seenPoolTags = [];
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return { ...matrixDetail, recommendations: { results: [] }, similar: { results: [] } };
        if (path === "movie/603/videos") return { results: [] };
        if (path === "discover/movie") { discoverCalls++; return { total_results: 40, results: fullDiscoverRecs }; }
        return { crew: [] };
      },
      async imdb(_media, tid) { return tid >= 7000 ? `tt00${tid}` : null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    let fullRefineDone;
    const fullRefineP = new Promise((r) => { fullRefineDone = r; });
    const fakeAi = {
      enabled: () => true,
      rerankEnabled: () => true,
      cacheTag: () => "ai-jev",
      cachedMoreLike(_t, _c, opts) { seenPoolTags.push(opts && opts.poolTag ? opts.poolTag : ""); return null; },
      async rerankMoreLike(_t, cands, opts) {
        fullRefineDone(opts && opts.poolTag ? opts.poolTag : "");
        return { list: [...cands].reverse(), applied: true, aiFailed: false };
      },
    };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi, recs: { viewerTaste: () => ({}) } });
    const res = await ml.more("movie", "tt0133093");
    const refinePoolTag = await fullRefineP;
    assert.ok(discoverCalls >= 1, "C2 resolving <12 IDs with AI ON must fall through to full path");
    assert.ok(res.like.length >= 12, "full path fallback returns valid picks");
    assert.deepEqual(seenPoolTags, ["c2", ""], "C2 checks poolTag 'c2' while full-path fallback checks empty poolTag");
    assert.equal(refinePoolTag, "", "full-path fallback refine() writes under empty poolTag (never 'c2')");
    assert.equal(calls.filter((c) => c.url.includes(`/s/v1/nb/${nbShard}.json`)).length, 1, "fallback reuses preAwaited nb shard");
  }

  // 5. Negative control: restricted audiences (kids, maxAge, 18+) with AI ON still never use C2 or /s/v1/ids.json
  for (const [label, extraHostOpts, setAdult] of [
    ["kids", { viewer: { id: "k1", kids: true } }, false],
    ["maxAge", { viewer: { id: "t1", kids: false }, kidsAge: 13 }, false],
    ["18+", { viewer: { id: "a1", kids: false } }, true],
  ]) {
    const { catalog, host, calls } = makeHarness({
      ...baseRoutes,
      [`https://worker.test/v1/neighbors/movie:603?limit=18&media=movie&${label === "kids" ? "kidsSafe=1" : label === "maxAge" ? "maxAge=13" : "includeAdult=1"}&semantic=1`]: { neighbors: [], semantic: [] },
      [`https://worker.test/v1/franchise/tt0133093?${label === "kids" ? "kidsSafe=1" : label === "maxAge" ? "maxAge=13" : "includeAdult=1"}`]: { collectionId: null, items: [] },
    }, { hostOpts: { apiKeys: { tmdbKey: "k", openrouterKey: "or-key" }, settings: { veraVectorMoreLike: true, veraAiRerank: true }, ...extraHostOpts } });
    if (setAdult) host.viewer.setAllowAdult(true);
    let discoverCalls = 0;
    const search = {
      async tmdbFind() { return { movie_results: [{ id: 603 }] }; },
      async get(path) {
        if (path === "movie/603") return matrixDetail;
        if (path === "movie/603/videos") return { results: [] };
        if (path === "discover/movie") { discoverCalls++; return { total_results: 0, results: [] }; }
        return { crew: [] };
      },
      async imdb() { return null; },
      async libraryFlags() { return new Map(); },
      viewerStillActive() { return () => true; },
    };
    const fakeAi = { enabled: () => true, rerankEnabled: () => true, cacheTag: () => "ai-jev", cachedMoreLike: () => null, rerankMoreLike: async () => null };
    const ml = createMoreLike({ host, search, catalog, vectors: veraVectors, ai: fakeAi });
    await ml.more("movie", "tt0133093");
    assert.ok(discoverCalls >= 1, `${label} with AI ON must stay on full path`);
    assert.equal(calls.filter((c) => c.url.endsWith("/s/v1/ids.json")).length, 0, `${label} with AI ON must NEVER fetch /s/v1/ids.json`);
    if (setAdult) {
      assert.equal(calls.filter((c) => c.url.startsWith("https://static.test/")).length, 0, "18+ with AI ON must NEVER touch static host");
    }
  }
});
