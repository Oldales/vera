import test from "node:test";
import assert from "node:assert/strict";

import { createCatalog } from "../../reco/catalog.js";
import { createMoreLike } from "../../reco/more-like.js";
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
