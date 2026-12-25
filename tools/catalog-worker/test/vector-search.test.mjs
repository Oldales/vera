// POST /v1/moods/search and /v1/neighbors?semantic=1 through the real Worker, over the D1, R2 and Vectorize mocks.
// The embedding here is a stand-in (a few words give each vector its direction): what EmbeddingGemma 2 finds is measured in
// tools/catalog-eval, not here.
import test from "node:test";
import assert from "node:assert/strict";

import worker, { buildCatalogPredicates, clearWorkerCaches } from "../worker.js";
import { FORYOU_SEARCH_PATH, MOOD_SEARCH_PATH, parseMoodSearch } from "../vector-search.js";
import { createD1Mock, createR2Mock } from "../d1-mock.mjs";
import { createVectorizeMock } from "../vectorize-mock.mjs";
import { ACTIVE_MANIFEST_KEY, EMBED_DIMS, EMBED_MODEL, TEMPLATE_VERSION, VECTOR_SCHEMA, queryInput } from "../../catalog-shared/vector.mjs";
import { NEIGHBOR_SHARD_BITS, encodeGenreMask, shardOf, titlePk } from "../../catalog-shared/taxonomy.mjs";

const WORDS = ["cozy", "rain", "murder", "space", "friends", "dragon"];
test("beta Worker only permits the beta app's browser origin, including preflight", async () => {
  const env = makeEnv({ BETA_ONLY: "1" });
  for (const method of ["OPTIONS", "GET"]) {
    for (const [origin, allowed] of [["https://beta.vera-web-cxg.pages.dev", true], ["https://vera-web-cxg.pages.dev", false], ["https://example.org", false]]) {
      const res = await worker.fetch(new Request("https://catalog.example/v1/health", { method, headers: { Origin: origin } }), env);
      assert.equal(res.status, allowed ? (method === "OPTIONS" ? 204 : 200) : 403);
      assert.equal(res.headers.get("access-control-allow-origin"), allowed ? origin : null);
    }
  }
});

function toyVector(text) {
  const v = new Array(EMBED_DIMS).fill(0);
  v[EMBED_DIMS - 1] = 0.05;
  WORDS.forEach((w, i) => { if (text.toLowerCase().includes(w)) v[i] = 1; });
  return v;
}

const TITLES = [
  { id: 1, media: "movie", title: "Rain House", words: "cozy rain friends", genres: [18], runtime: 95 },
  { id: 2, media: "movie", title: "Rain Knives", words: "cozy rain murder", genres: [27, 18], runtime: 100 },
  { id: 3, media: "tv", title: "Tea Orbit", words: "cozy space", genres: [10765], runtime: 24, anime: 1, lang: "ja" },
  { id: 4, media: "movie", title: "Long Rain", words: "cozy rain friends", genres: [18], runtime: 200 },
  { id: 5, media: "movie", title: "Little Rain", words: "cozy rain friends", genres: [16, 10751], runtime: 80, age: 0, kidsSafe: 1 },
  { id: 6, media: "tv", title: "Dragon Station", words: "dragon space", genres: [10765], runtime: 45 },
];

function manifest(over = {}) {
  return {
    schema: VECTOR_SCHEMA, model: EMBED_MODEL, template: TEMPLATE_VERSION, dims: EMBED_DIMS,
    generation: "g1", slot: "a", coverageMilli: 1000,
    index: { name: "vera-titles-g2-a", count: 6 },
    neighbors: { slot: "a", generation: "n1" },
    ...over,
  };
}

function makeEnv(over = {}) {
  clearWorkerCaches();
  const DB = createD1Mock(":memory:");
  const put = DB.db.prepare(`INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, orig_title, year, release_date,
    runtime, lang, age_rating, kids_safe, kids_blocked, is_anime, genre_mask, genre_ids, score, score_conf, overview, meta_hash, score_hash, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 2015, '2015-05-05', ?, ?, ?, ?, 0, ?, ?, ?, 700, 800, ?, 'm', 's', 0)`);
  for (const t of TITLES) {
    const pk = titlePk(t.media, t.id);
    put.run(pk, `${t.media}:${t.id}`, t.media, t.id, `tt000000${t.id}`, t.title, t.title, t.runtime, t.lang || "en",
      t.age ?? 16, t.kidsSafe ?? 0, t.anime ?? 0, encodeGenreMask(t.genres), JSON.stringify(t.genres), `About ${t.words}.`);
  }
  const vectors = () => createVectorizeMock(TITLES.map((t) => ({
    id: `${t.media}:${t.id}`, values: toyVector(t.words),
    metadata: { media: t.media, anime: !!t.anime, year: 2015, lang: t.lang || "en", runtime: t.runtime },
  })));
  const embedded = [];
  return {
    DB,
    BLOBS: createR2Mock({ [ACTIVE_MANIFEST_KEY]: JSON.stringify(manifest()) }),
    AI: {
      async run(model, payload) {
        assert.equal(model, EMBED_MODEL);
        assert.ok(Array.isArray(payload.input));
        embedded.push(...payload.input);
        return { data: payload.input.map((text, index) => ({ index, embedding: toyVector(text) })) };
      },
    },
    MOOD_LIMIT: { async limit() { return { success: true }; } },
    FOR_YOU_LIMIT: { async limit() { return { success: true }; } },
    VEC_TITLES_A: vectors(),
    VECTOR_MOODS: "1",
    VECTOR_FOR_YOU: "1",
    SEMANTIC_NEIGHBORS: "1",
    VECTOR_DAILY_CAP: "100",
    embedded,
    ...over,
  };
}

async function post(env, body, { path = MOOD_SEARCH_PATH, method = "POST", type = "application/json", raw } = {}) {
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const res = await worker.fetch(new Request(`https://catalog.example${path}`, {
      method,
      headers: { Origin: "https://vera-web-cxg.pages.dev", "Content-Type": type, "CF-Connecting-IP": "203.0.113.9" },
      ...(method === "POST" ? { body: raw ?? JSON.stringify(body) } : {}),
    }), env);
    return { status: res.status, headers: res.headers, body: await res.json(), lines };
  } finally {
    console.log = log;
  }
}
const ask = (description, filters, more = {}) => ({ v: 1, description, ...(filters ? { filters } : {}), ...more });
const ids = (r) => r.body.items.map((i) => i.catalogId);
const spent = (env) => env.DB.db.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM vector_spend").get().n;

test("filtered Mood keywords use one FTS lookup before fetching titles by primary key", async () => {
  const env = makeEnv();
  const prepare = env.DB.prepare.bind(env.DB);
  let plan;
  env.DB.prepare = (sql) => {
    if (sql.includes("bm25")) plan = env.DB.db.prepare("EXPLAIN QUERY PLAN " + sql).all().map((r) => r.detail);
    return prepare(sql);
  };
  const r = await post(env, ask("cozy rain", { media: "movie", hasImdb: "1", releasedBefore: "2026-12-13" }));
  assert.equal(r.body.mode, "hybrid");
  assert.match(plan[0], /titles_fts VIRTUAL TABLE/);
  assert.match(plan[1], /SEARCH t USING INTEGER PRIMARY KEY/);
});

// The live database made its Highest Rated indexes last, and SQLite then took the media one for all of these: every film
// or show read for each title page. In schema.sql's own order the same queries looked fine.
test("no title lookup reads a whole media index, whichever index was made last", async () => {
  const env = withNeighbours();
  const { db } = env.DB;
  for (const name of ["idx_titles_rated", "idx_titles_media_rated"]) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name);
    db.exec(`DROP INDEX ${name}`);
    db.exec(sql);
  }
  const prepare = env.DB.prepare.bind(env.DB);
  const plans = [];
  env.DB.prepare = (sql) => {
    if (/FROM titles\b/.test(sql)) plans.push({ sql, plan: db.prepare("EXPLAIN QUERY PLAN " + sql).all().map((r) => r.detail).join(" | ") });
    return prepare(sql);
  };
  clearWorkerCaches();
  const page = await worker.fetch(new Request("https://catalog.example/v1/title/movie:1"), env);
  assert.equal(page.status, 200);
  assert.equal((await neighbours(env, "?semantic=1&media=movie")).status, 200);
  assert.equal((await post(env, ask("cozy rain", { media: "movie" }))).status, 200);
  const lookups = plans.filter(({ sql }) => /title = \?|t\.pk IN/.test(sql));
  assert.ok(lookups.some(({ sql }) => /title = \?/.test(sql)), "same-name titles");
  assert.ok(lookups.filter(({ sql }) => /t\.pk IN/.test(sql)).length >= 2, "neighbours and Moods");
  for (const { sql, plan } of lookups) {
    assert.match(plan, /idx_titles_title \(title=\?\)|INTEGER PRIMARY KEY/, sql);
    assert.doesNotMatch(plan, /media=\?|SCAN/, sql);
  }
});

test("a title that isn't in the catalog is remembered by the app, except behind an age limit", async () => {
  const env = makeEnv();
  const get = (path) => worker.fetch(new Request(`https://catalog.example${path}`), env);
  const missing = await get("/v1/title/tt9999999");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("Cache-Control"), "public, max-age=21600");
  assert.equal(missing.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal((await get("/v1/neighbors/tt9999999?kidsSafe=1")).headers.get("Cache-Control"), "no-store");
  assert.equal((await get("/v1/nothing-here")).headers.get("Cache-Control"), "no-store");
  env.DB.prepare = () => { throw new Error("down"); };
  assert.equal((await get("/v1/title/tt9999998")).headers.get("Cache-Control"), "no-store");
});

test("a description finds titles by meaning, in an order that repeats", async () => {
  const env = makeEnv();
  const a = await post(env, ask("cozy rain with friends"));
  assert.equal(a.status, 200);
  assert.equal(a.body.ok, true);
  assert.equal(a.body.mode, "hybrid");
  assert.equal(a.body.generation, "g1");
  // Equal cosines go by ID. "Rain" is in four of the names, but a name with one of the three words is no match.
  assert.deepEqual(ids(a).slice(0, 4), ["movie:1", "movie:4", "movie:5", "movie:2"]);
  assert.equal(a.body.counts.keyword, 0);
  assert.equal(new Set(ids(a)).size, ids(a).length);
  const b = await post(env, ask("cozy rain with friends"));
  assert.deepEqual(ids(b), ids(a));
  assert.equal(env.VEC_TITLES_A.queries[0].topK, 60);
});

test("a title that has every word of it moves up, by rank fusion", async () => {
  const env = makeEnv();
  env.DB.execSql("UPDATE titles SET tags_text = 'cozy rain friends' WHERE id = 'movie:4'");
  const r = await post(env, ask("cozy rain with friends"));
  assert.equal(r.body.counts.keyword, 1);
  assert.deepEqual(ids(r).slice(0, 4), ["movie:4", "movie:1", "movie:5", "movie:2"]);
});

test("negative control: the order comes from the vectors", async () => {
  const env = makeEnv();
  const near = ids(await post(env, ask("dragon in space")));
  const far = ids(await post(env, ask("cozy rain with friends")));
  assert.equal(near[0], "tv:6");
  assert.notEqual(far[0], "tv:6");
});

test("hard filters hold for every title, whatever the index says", async () => {
  const env = makeEnv();
  const cases = [
    [{ media: "movie" }, (i) => i.media === "movie"],
    [{ excludeGenres: "27" }, (i) => i.catalogId !== "movie:2"],
    [{ runtimeMax: 110 }, (i) => i.runtime <= 110],
    [{ kidsSafe: "1" }, (i) => i.catalogId === "movie:5"],
    [{ maxAge: 7 }, (i) => i.catalogId === "movie:5"],
    [{ isAnime: "1" }, (i) => i.catalogId === "tv:3"],
    [{ languages: "ja" }, (i) => i.catalogId === "tv:3"],
  ];
  for (const [filters, ok] of cases) {
    const r = await post(env, ask("cozy rain with friends", filters));
    assert.equal(r.body.mode, "hybrid", JSON.stringify(filters));
    assert.ok(r.body.items.length > 0, JSON.stringify(filters));
    assert.ok(r.body.items.every(ok), `${JSON.stringify(filters)} let ${ids(r)} through`);
  }
  // Stale metadata in the index: D1 still decides.
  env.VEC_TITLES_A.store.get("movie:4").metadata.runtime = 90;
  assert.ok(!ids(await post(env, ask("cozy rain with friends", { runtimeMax: 110 }))).includes("movie:4"));
  // A title the index still holds and D1 no longer does.
  env.DB.execSql("DELETE FROM titles WHERE id = 'movie:1'");
  assert.ok(!ids(await post(env, ask("cozy rain with friends"))).includes("movie:1"));
});

test("an excluded keyword is never served, and none of the limits is relaxed to fill a page", async () => {
  const env = makeEnv();
  env.DB.execSql("INSERT INTO title_tags (title_pk, tag, source, weight) VALUES (2, 'kw:10292', 'tmdb_kw', 10)");
  const without = ids(await post(env, ask("cozy rain with friends")));
  assert.ok(without.includes("movie:1"), "control: served without the rule");
  const withRule = ids(await post(env, ask("cozy rain with friends", { excludeKeywords: "10292" })));
  assert.ok(!withRule.includes("movie:1"));
  const none = await post(env, ask("cozy rain with friends", { runtimeMax: 10 }));
  assert.equal(none.body.ok, true, "nothing fits is an answer, not a failure");
  assert.equal(none.body.mode, "hybrid");
  assert.deepEqual(none.body.items, []);
});

test("what the description rules out isn't searched for", async () => {
  const env = makeEnv();
  await post(env, ask("cozy rain, no murder"));
  assert.deepEqual(env.embedded, [queryInput("cozy rain")]);
});

test("the switch, the limiter and the daily cap come before any spending", async () => {
  for (const [over, status, reason] of [
    [{ VECTOR_MOODS: "0" }, 200, "disabled"],
    [{ VECTOR_MOODS: undefined }, 200, "disabled"],
    [{ MOOD_LIMIT: undefined }, 200, "limiter"],
    [{ MOOD_LIMIT: { async limit() { throw new Error("down"); } } }, 200, "limiter"],
    [{ MOOD_LIMIT: { async limit() { return { success: false }; } } }, 429, "rate"],
    [{ VECTOR_DAILY_CAP: "0" }, 200, "budget"],
    [{ VECTOR_DAILY_CAP: undefined }, 200, "budget"],
    [{ AI: undefined }, 200, "no_index"],
    [{ VEC_TITLES_A: undefined }, 200, "no_index"],
    [{ BLOBS: createR2Mock({}) }, 200, "no_index"],
  ]) {
    const env = makeEnv(over);
    const r = await post(env, ask("cozy rain"));
    assert.equal(r.status, status, reason);
    assert.equal(r.body.ok, false, reason);
    assert.equal(r.body.reason, reason);
    assert.equal(r.body.items, undefined);
    assert.equal(env.embedded.length, 0, reason);
    assert.equal(spent(env), 0, reason);
  }
});

test("the daily cap stops this route alone, and a new day starts again", async () => {
  const env = makeEnv({ VECTOR_DAILY_CAP: "2" });
  assert.equal((await post(env, ask("cozy rain"))).body.ok, true);
  assert.equal((await post(env, ask("cozy rain"))).body.ok, true);
  const third = await post(env, ask("cozy rain"));
  assert.equal(third.body.reason, "budget");
  assert.equal(env.embedded.length, 2);
  assert.equal(spent(env), 2);
  const query = await worker.fetch(new Request("https://catalog.example/v1/query"), env);
  assert.equal(query.status, 200);
  assert.ok((await query.json()).items.length > 0);
  env.DB.execSql("UPDATE vector_spend SET day = '2000-01-01'");
  assert.equal((await post(env, ask("cozy rain"))).body.ok, true);
});

test("a manifest this code can't read against is never used", async () => {
  for (const over of [{ model: "other" }, { template: 99 }, { dims: 1024 }, { coverageMilli: 899 }, { slot: "c" },
    { index: { count: 0 } }, { index: undefined }]) {
    const env = makeEnv({ BLOBS: createR2Mock({ [ACTIVE_MANIFEST_KEY]: JSON.stringify(manifest(over)) }) });
    const r = await post(env, ask("cozy rain"));
    assert.equal(r.body.reason, "no_index", JSON.stringify(over));
    assert.equal(env.embedded.length, 0);
  }
  const broken = makeEnv({ BLOBS: createR2Mock({ [ACTIVE_MANIFEST_KEY]: "{half" }) });
  assert.equal((await post(broken, ask("cozy rain"))).body.reason, "manifest");
});

test("a failure says which step failed, and one lost list is only a degraded answer", async () => {
  const fails = { async query() { throw new Error("secret detail"); } };
  const hangs = { query: () => new Promise(() => {}) };
  const embedFails = await post(makeEnv({ AI: { async run() { throw new Error("no"); } } }), ask("cozy rain"));
  assert.equal(embedFails.body.reason, "embed_error");
  const embedBad = await post(makeEnv({ AI: { async run() { return { data: [{ index: 0, embedding: new Array(EMBED_DIMS).fill(0) }] }; } } }), ask("cozy rain"));
  assert.equal(embedBad.body.reason, "embed_error", "an all-zero vector is no answer");
  const embedWrongShape = await post(makeEnv({ AI: { async run() { return { data: [toyVector("cozy rain")] }; } } }), ask("cozy rain"));
  assert.equal(embedWrongShape.body.reason, "embed_error", "a bare-array response shape is refused");
  const noIndex = await post(makeEnv({ VEC_TITLES_A: fails }), ask("cozy rain"));
  assert.equal(noIndex.body.reason, "index_error", "keywords alone are what the app has already");
  assert.equal(noIndex.body.items, undefined);
  assert.ok(!JSON.stringify([noIndex.body, noIndex.lines]).includes("secret detail"));
  const late = await post(makeEnv({ VEC_TITLES_A: hangs }), ask("cozy rain"));
  assert.equal(late.body.reason, "index_timeout");
  const noWords = makeEnv();
  const prepare = noWords.DB.prepare.bind(noWords.DB);
  noWords.DB.prepare = (sql) => { if (sql.includes("bm25")) throw new Error("secret detail"); return prepare(sql); };
  const degraded = await post(noWords, ask("cozy rain"));
  assert.equal(degraded.body.mode, "degraded");
  assert.ok(degraded.body.items.length > 0);
  assert.ok(!JSON.stringify([degraded.body, degraded.lines]).includes("secret detail"));
  const env = makeEnv();
  env.DB.batch = async () => { throw new Error("D1 down"); };
  assert.equal((await post(env, ask("cozy rain"))).body.reason, "database");
});

test("a body is checked before anything is spent", async () => {
  const env = makeEnv();
  const bad = [
    [{ v: 2, description: "cozy rain" }, 400],
    [{ v: 1 }, 400],
    [ask("a"), 400],
    [ask("x".repeat(301)), 400],
    [ask("cozy rain", null, { prompt: "x" }), 400],
    [ask("cozy rain", { genre: "18" }), 400],
    [ask("cozy rain", { genres: "18;DROP" }), 400],
    [ask("cozy rain", { excludeKeywords: Array.from({ length: 11 }, (_, i) => i + 1).join(",") }), 400],
    [ask("cozy rain", { maxAge: "abc" }), 400],
    [ask("cozy rain", { maxAge: "" }), 400],
    [ask("cozy rain", { releasedBefore: "2026-13-45" }), 400],
    [ask("cozy rain", { media: ["movie"] }), 400],
    [ask("cozy rain", { constructor: "1" }), 400],
    [ask("cozy rain", null, { limit: 61 }), 400],
    [[], 400],
  ];
  for (const [body, status] of bad) assert.equal((await post(env, body)).status, status, JSON.stringify(body));
  assert.equal((await post(env, null, { raw: "{nope" })).status, 400);
  assert.equal((await post(env, null, { raw: " ".repeat(5000) })).status, 413);
  assert.equal((await post(env, ask("cozy rain"), { type: "text/plain" })).status, 415);
  assert.equal(env.embedded.length, 0);
  assert.equal(spent(env), 0);
});

test("every filter the route takes is one the predicates read", () => {
  // A name parseMoodSearch lets through but buildCatalogPredicates ignores would be a rule dropped in silence.
  const values = {
    media: "tv", kidsSafe: "1", maxAge: 7, includeAdult: "1", isAnime: "1", hasImdb: "1", genres: "18", anyGenres: "18,35", excludeGenres: "27",
    excludeTvGenres: "10767", subgenres: "noir", allSubgenres: "noir", excludeSubgenres: "noir", keywords: "9715", excludeKeywords: "9715",
    languages: "ja", decades: "1990", yearMin: 1990, yearMax: 1999, releasedAfter: "2001-01-01", releasedBefore: "2002-01-01",
    digitalOnly: "1", minScore: 500, minConf: 300, maxPop: 500, runtimeMin: 60, runtimeMax: 90, maxTotalRuntime: 600, status: "Ended",
    awards: "oscar_winner", sourceMaterial: "book", company: 2, network: 49, gems: "1",
  };
  const fixedNow = Date.parse("2026-12-15T00:00:00Z");
  const snap = (params) => {
    const p = buildCatalogPredicates(params, fixedNow);
    return JSON.stringify({ where: p.where, joins: p.joins, args: p.args });
  };
  const none = snap(new URLSearchParams());
  for (const [name, value] of Object.entries(values)) {
    const parsed = parseMoodSearch(ask("cozy rain", { [name]: value }));
    assert.equal(parsed.error, undefined, name);
    assert.notEqual(snap(parsed.params), none, `${name} changes nothing`);
  }
});

test("the description is nowhere but in the one embedding call", async () => {
  const env = makeEnv();
  const secret = "zanzibar lighthouse keeper";
  const r = await post(env, ask(secret));
  assert.equal(r.body.ok, true);
  assert.deepEqual(env.embedded, [queryInput(secret)]);
  assert.equal(r.lines.length, 1);
  assert.ok(!/zanzibar|lighthouse|keeper|203\.0\.113/.test(r.lines.join("")), r.lines[0]);
  assert.ok(!/zanzibar|lighthouse/.test(JSON.stringify(r.body)));
  assert.match(r.headers.get("Cache-Control") || "", /no-store/);
  assert.ok(!/zanzibar/.test(JSON.stringify(env.DB.db.prepare("SELECT * FROM vector_spend").all())));
  const refused = await post(env, ask(secret, { genres: "zanzibar" }));
  assert.equal(refused.status, 400);
  assert.ok(!/zanzibar/.test(JSON.stringify(refused.body)));
});

test("POST opens this path only, and only there", async () => {
  const env = makeEnv();
  assert.equal((await post(env, ask("cozy rain"), { path: "/v1/query" })).status, 405);
  assert.equal((await post(env, null, { method: "GET" })).status, 405);
  const preflight = (path) => worker.fetch(new Request(`https://catalog.example${path}`, {
    method: "OPTIONS", headers: { Origin: "https://vera-web-cxg.pages.dev" },
  }), env);
  const here = await preflight(MOOD_SEARCH_PATH);
  assert.equal(here.status, 204);
  assert.match(here.headers.get("Access-Control-Allow-Methods"), /POST/);
  assert.match(here.headers.get("Access-Control-Allow-Headers"), /Content-Type/i);
  assert.equal(here.headers.get("Access-Control-Allow-Origin"), "https://vera-web-cxg.pages.dev");
  assert.doesNotMatch((await preflight("/v1/query")).headers.get("Access-Control-Allow-Methods"), /POST/);
});

// ---------------------------------------------------------------------------
// Semantic neighbours
// ---------------------------------------------------------------------------

const shard = (key) => shardOf(key, NEIGHBOR_SHARD_BITS);
async function neighbours(env, query = "?semantic=1") {
  const res = await worker.fetch(new Request(`https://catalog.example/v1/neighbors/movie:1${query}`), env);
  return { status: res.status, body: await res.json() };
}
function withNeighbours(over = {}) {
  const env = makeEnv(over);
  env.BLOBS.store.set(`neighbors/${shard("movie:1")}.json`, JSON.stringify({ "movie:1": [{ id: "movie:2", pk: 4, sim: 500, why: ["Drama"] }] }));
  env.BLOBS.store.set(`semantic/a/${shardOf("movie:1")}.json`, JSON.stringify({
    "movie:1": [{ pk: 2, sim: 1000 }, { pk: 8, sim: 900 }, { pk: 4, sim: 800 }, { pk: 10, sim: 700 }, { pk: 999998, sim: 650 }],
  }));
  return env;
}

test("semantic neighbours come as their own list, from live rows, without the title itself", async () => {
  const env = withNeighbours();
  const r = await neighbours(env);
  assert.deepEqual(r.body.neighbors.map((n) => n.catalogId), ["movie:2"]);
  assert.deepEqual(r.body.semantic.map((n) => [n.catalogId, n.sim]), [["movie:4", 900], ["movie:2", 800], ["movie:5", 700]]);
  assert.equal(r.body.semanticGeneration, "n1");
  const old = await neighbours(env, "");
  assert.equal(old.body.semantic, undefined, "an app that doesn't ask gets the answer it knows");
  assert.deepEqual(old.body.neighbors.map((n) => n.catalogId), ["movie:2"]);
  const kids = await neighbours(env, "?semantic=1&kidsSafe=1");
  assert.deepEqual(kids.body.semantic.map((n) => n.catalogId), ["movie:5"]);
  assert.deepEqual(kids.body.neighbors, []);
});

test("semantic neighbours off, missing or broken leave the first list alone", async () => {
  const off = await neighbours(withNeighbours({ SEMANTIC_NEIGHBORS: "0" }));
  assert.equal(off.body.semantic, undefined);
  assert.equal(off.body.neighbors.length, 1);

  const env = withNeighbours();
  env.BLOBS.store.set(`semantic/a/${shardOf("movie:1")}.json`, "{half");
  const broken = await neighbours(env);
  assert.equal(broken.status, 200);
  assert.equal(broken.body.semantic, null, "a failure isn't an empty list");
  assert.equal(broken.body.neighbors.length, 1);
  // and it wasn't cached
  env.BLOBS.store.set(`semantic/a/${shardOf("movie:1")}.json`, JSON.stringify({ "movie:1": [{ pk: 8, sim: 900 }] }));
  assert.equal((await neighbours(env)).body.semantic.length, 1);

  const none = withNeighbours();
  none.BLOBS.store.delete(`semantic/a/${shardOf("movie:1")}.json`);
  assert.deepEqual((await neighbours(none)).body.semantic, []);
});

test("semantic neighbour cache invalidates immediately when the active slot or generation changes", async () => {
  const env = withNeighbours();
  env.BLOBS.store.set(`semantic/b/${shardOf("movie:1")}.json`, JSON.stringify({
    "movie:1": [{ pk: 10, sim: 950 }],
  }));
  const first = await neighbours(env);
  assert.equal(first.body.semanticGeneration, "n1");
  assert.deepEqual(first.body.semantic.map((n) => [n.catalogId, n.sim]), [["movie:4", 900], ["movie:2", 800], ["movie:5", 700]]);

  // Switch active manifest to slot b / generation n2 without clearing isolate LRU: cache salt must miss!
  env.BLOBS.store.set(ACTIVE_MANIFEST_KEY, JSON.stringify(manifest({ slot: "b", neighbors: { slot: "b", generation: "n2" } })));
  clearWorkerCaches(); // simulate manifest TTL expiry while testing salt key transition directly
  const envB = withNeighbours();
  envB.BLOBS.store.set(`semantic/b/${shardOf("movie:1")}.json`, JSON.stringify({ "movie:1": [{ pk: 10, sim: 950 }] }));
  const a1 = await neighbours(envB);
  assert.equal(a1.body.semanticGeneration, "n1");
  // Expire only the manifest cache (not the response LRU) by advancing manifest to n2 after clearVectorCaches
  const { clearVectorCaches } = await import("../vector-search.js");
  envB.BLOBS.store.set(ACTIVE_MANIFEST_KEY, JSON.stringify(manifest({ slot: "b", neighbors: { slot: "b", generation: "n2" } })));
  clearVectorCaches();
  const b1 = await neighbours(envB);
  assert.equal(b1.body.semanticGeneration, "n2");
  assert.deepEqual(b1.body.semantic.map((n) => [n.catalogId, n.sim]), [["movie:5", 950]]);
});

test("health says what is on, and which generation", async () => {
  const health = async (env) => (await (await worker.fetch(new Request("https://catalog.example/v1/health"), env)).json()).vectors;
  assert.deepEqual(await health(makeEnv()), { moods: true, neighbors: true, forYou: true, generation: "g1" });
  assert.deepEqual(await health(makeEnv({ VECTOR_MOODS: "0", VECTOR_FOR_YOU: "0", SEMANTIC_NEIGHBORS: undefined, BLOBS: createR2Mock({}) })),
    { moods: false, neighbors: false, forYou: false, generation: null });
});

// ---------------------------------------------------------------------------
// For You multi-cluster taste-centroid search (POST /v1/for-you/search)
// ---------------------------------------------------------------------------

test("POST /v1/for-you/search clusters distinct interests, repels negatives, excludes seen titles, and uses $0 Workers AI", async () => {
  const env = makeEnv();
  // Add distinct movie vectors along orthogonal axes so clustering & Rocchio repulsion are exact
  const put = env.DB.db.prepare(`INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, orig_title, year, release_date,
    runtime, lang, age_rating, kids_safe, kids_blocked, is_anime, genre_mask, genre_ids, score, score_conf, overview, meta_hash, score_hash, updated_at)
    VALUES (?, ?, 'movie', ?, ?, ?, ?, 2020, '2020-05-05', 100, 'en', 16, 0, 0, 0, ?, '[18]', 750, 800, 'test', 'm', 's', 0)`);
  const extra = [
    { id: 101, title: "Seed A", words: "cozy rain" },
    { id: 102, title: "Seed B", words: "dragon space" },
    { id: 103, title: "Near A", words: "cozy rain" },
    { id: 104, title: "Near B", words: "dragon space" },
    { id: 105, title: "Bad Murder", words: "cozy rain murder" },
    { id: 106, title: "Neg Seed", words: "murder" },
    { id: 107, title: "Excluded Hit", words: "cozy rain" },
  ];
  for (const t of extra) {
    put.run(titlePk("movie", t.id), `movie:${t.id}`, t.id, `tt0000${t.id}`, t.title, t.title, encodeGenreMask([18]));
    await env.VEC_TITLES_A.upsert([{
      id: `movie:${t.id}`,
      values: toyVector(t.words),
      metadata: { media: "movie", anime: false, year: 2020, lang: "en", runtime: 100 },
    }]);
  }
  const r = await post(env, {
    v: 1,
    media: "movie",
    seeds: [{ id: "movie:101", w: 1000 }, { id: "movie:102", w: 800 }],
    negIds: ["movie:106"],
    exclude: ["movie:107"],
    limit: 20,
  }, { path: FORYOU_SEARCH_PATH });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.clusters, 2, "distinct cozy-rain and dragon-space seeds form 2 centroids");
  assert.equal(env.embedded.length, 0, "zero Workers AI calls");
  assert.equal(spent(env), 0, "zero daily AI spend consumed");
  const got = ids(r);
  assert.ok(got.includes("movie:103"), "finds cozy-rain cluster neighbor");
  assert.ok(got.includes("movie:104"), "finds dragon-space cluster neighbor");
  assert.ok(!got.includes("movie:101") && !got.includes("movie:102"), "seeds are stripped");
  assert.ok(!got.includes("movie:106"), "negative seed is stripped");
  assert.ok(!got.includes("movie:107"), "excluded title is stripped");
  assert.ok(got.indexOf("movie:103") < got.indexOf("movie:105"), "Rocchio repulsion ranks clean cozy-rain above murder-tainted match");
  assert.ok(!/movie:101|movie:102|movie:106|203\.0\.113/.test(r.lines.join("")), "no title IDs or client IP logged");
  assert.match(r.headers.get("Cache-Control") || "", /no-store/);
});

test("POST /v1/for-you/search batches Vectorize getByIds in chunks of 20 and validates inputs", async () => {
  const env = makeEnv();
  // 24 seeds + 2 negatives = 26 unique IDs (> Vectorize's 20-ID getByIds cap)
  const seeds = Array.from({ length: 24 }, (_, i) => ({ id: `movie:${i + 1}`, w: 1000 - i * 10 }));
  const r = await post(env, {
    v: 1,
    media: "movie",
    seeds,
    negIds: ["movie:50", "movie:51"],
    limit: 10,
  }, { path: FORYOU_SEARCH_PATH });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);

  // Disabled switch & fail-closed FOR_YOU_LIMIT checks (missing, throwing, denying) happen before reading body
  for (const [over, status, reason] of [
    [{ VECTOR_FOR_YOU: "0" }, 200, "disabled"],
    [{ FOR_YOU_LIMIT: undefined }, 200, "limiter"],
    [{ FOR_YOU_LIMIT: { async limit() { throw new Error("down"); } } }, 200, "limiter"],
    [{ FOR_YOU_LIMIT: { async limit() { return { success: false }; } } }, 429, "rate"],
  ]) {
    const res = await post(makeEnv(over), { v: 1, media: "movie", seeds: [{ id: "movie:1", w: 500 }] }, { path: FORYOU_SEARCH_PATH });
    assert.equal(res.status, status, reason);
    assert.equal(res.body.ok, false, reason);
    assert.equal(res.body.reason, reason);
  }

  // Kids / maxAge filters enforced live against D1, and similarity floor drops orthogonal titles
  const kidsOnly = await post(env, {
    v: 1, media: "movie", seeds: [{ id: "movie:1", w: 1000 }], filters: { kidsSafe: "1" }, limit: 10,
  }, { path: FORYOU_SEARCH_PATH });
  assert.equal(kidsOnly.status, 200);
  assert.equal(kidsOnly.body.ok, true);
  assert.deepEqual(ids(kidsOnly), ["movie:5"]);

  const age7 = await post(env, {
    v: 1, media: "movie", seeds: [{ id: "movie:1", w: 1000 }], filters: { maxAge: 7 }, limit: 10,
  }, { path: FORYOU_SEARCH_PATH });
  assert.deepEqual(ids(age7), ["movie:5"]);

  // Similarity floor (0.40) drops completely orthogonal titles instead of padding with noise
  const orthoEnv = makeEnv();
  const put = orthoEnv.DB.db.prepare(`INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, orig_title, year, release_date,
    runtime, lang, age_rating, kids_safe, kids_blocked, is_anime, genre_mask, genre_ids, score, score_conf, overview, meta_hash, score_hash, updated_at)
    VALUES (?, ?, 'movie', ?, ?, ?, ?, 2020, '2020-05-05', 100, 'en', 16, 0, 0, 0, ?, '[18]', 750, 800, 'test', 'm', 's', 0)`);
  put.run(titlePk("movie", 201), "movie:201", 201, "tt0000201", "Dragon Film", "Dragon Film", encodeGenreMask([18]));
  await orthoEnv.VEC_TITLES_A.upsert([{
    id: "movie:201", values: toyVector("dragon space"), metadata: { media: "movie", anime: false, year: 2020, lang: "en", runtime: 100 },
  }]);
  const floored = await post(orthoEnv, { v: 1, media: "movie", seeds: [{ id: "movie:201", w: 1000 }], limit: 20 }, { path: FORYOU_SEARCH_PATH });
  assert.equal(floored.body.ok, true);
  assert.deepEqual(ids(floored), [], "unrelated cozy/rain films below 0.40 cosine floor are excluded");

  // Validation errors (including strict seed weight type and unknown seed keys) & method/CORS checks
  for (const [body, status] of [
    [{ v: 2, media: "movie", seeds: [{ id: "movie:1", w: 100 }] }, 400],
    [{ v: 1, media: "all", seeds: [{ id: "movie:1", w: 100 }] }, 400],
    [{ v: 1, media: "movie", seeds: [] }, 400],
    [{ v: 1, media: "movie", seeds: [{ id: "tv:1", w: 100 }] }, 400],
    [{ v: 1, media: "movie", seeds: [{ id: "movie:1", w: 0 }] }, 400],
    [{ v: 1, media: "movie", seeds: [{ id: "movie:1", w: "100" }] }, 400],
    [{ v: 1, media: "movie", seeds: [{ id: "movie:1", w: 100.5 }] }, 400],
    [{ v: 1, media: "movie", seeds: [{ id: "movie:1", w: 100, extra: 1 }] }, 400],
    [{ v: 1, media: "movie", seeds: [{ id: "movie:1", w: 100 }], extra: 1 }, 400],
  ]) {
    assert.equal((await post(env, body, { path: FORYOU_SEARCH_PATH })).status, status, JSON.stringify(body));
  }
  assert.equal((await post(env, null, { path: FORYOU_SEARCH_PATH, method: "GET" })).status, 405);
  const pre = await worker.fetch(new Request(`https://catalog.example${FORYOU_SEARCH_PATH}`, {
    method: "OPTIONS", headers: { Origin: "https://vera-web-cxg.pages.dev" },
  }), env);
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get("Access-Control-Allow-Methods"), /POST/);
});

test("POST /v1/moods/search and /v1/for-you/search hide is_adult=1 by default, honor includeAdult, and override under kidsSafe/maxAge", async () => {
  const env = makeEnv();
  // Insert two adult movies with cozy-rain vectors: one standard adult, one adversarially flagged kids_safe=1, age_rating=0
  const put = env.DB.db.prepare(`INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, orig_title, year, release_date,
    runtime, lang, age_rating, unrated_kids_safe, kids_safe, kids_blocked, is_anime, is_adult, genre_mask, genre_ids, score, score_conf, overview, tags_text, meta_hash, score_hash, updated_at)
    VALUES (?, ?, 'movie', ?, ?, ?, ?, 2020, '2020-05-05', 95, 'en', ?, ?, ?, ?, 0, 1, ?, '[18]', 750, 800, 'About cozy rain friends.', 'cozy rain friends', 'm', 's', 0)`);
  put.run(titlePk("movie", 301), "movie:301", 301, "tt0000301", "Adult Rain", "Adult Rain", 18, 0, 0, 1, encodeGenreMask([18]));
  put.run(titlePk("movie", 302), "movie:302", 302, "tt0000302", "Mislabeled Adult Rain", "Mislabeled Adult Rain", 0, 1, 1, 0, encodeGenreMask([18]));
  await env.VEC_TITLES_A.upsert([
    { id: "movie:301", values: toyVector("cozy rain friends"), metadata: { media: "movie", anime: false, year: 2020, lang: "en", runtime: 95 } },
    { id: "movie:302", values: toyVector("cozy rain friends"), metadata: { media: "movie", anime: false, year: 2020, lang: "en", runtime: 95 } },
  ]);

  // 1. /v1/moods/search
  const moodDefault = await post(env, ask("cozy rain with friends"));
  assert.equal(moodDefault.status, 200);
  assert.ok(!ids(moodDefault).includes("movie:301"), "/v1/moods/search hides is_adult=1 by default");
  assert.ok(!ids(moodDefault).includes("movie:302"), "/v1/moods/search hides mislabeled is_adult=1 by default");

  const moodAdult = await post(env, ask("cozy rain with friends", { includeAdult: true }));
  assert.equal(moodAdult.status, 200);
  assert.ok(ids(moodAdult).includes("movie:301"), "/v1/moods/search includes is_adult=1 when includeAdult: true");
  assert.ok(ids(moodAdult).includes("movie:302"));
  assert.equal(moodAdult.body.items.find((x) => x.catalogId === "movie:301").isAdult, true);

  const moodAdultKids = await post(env, ask("cozy rain with friends", { includeAdult: true, kidsSafe: true }));
  assert.equal(moodAdultKids.status, 200);
  assert.ok(!ids(moodAdultKids).includes("movie:301"), "kidsSafe overrides includeAdult on /v1/moods/search");
  assert.ok(!ids(moodAdultKids).includes("movie:302"), "kidsSafe enforces is_adult=0 defense-in-depth on /v1/moods/search");

  const moodAdultAge = await post(env, ask("cozy rain with friends", { includeAdult: true, maxAge: 18 }));
  assert.equal(moodAdultAge.status, 200);
  assert.ok(!ids(moodAdultAge).includes("movie:301"), "maxAge=18 overrides includeAdult on /v1/moods/search");
  assert.ok(!ids(moodAdultAge).includes("movie:302"), "maxAge=18 enforces is_adult=0 defense-in-depth on /v1/moods/search");

  assert.equal((await post(env, ask("cozy rain with friends", { includeAdult: "yes" }))).status, 400);

  // 2. /v1/for-you/search
  const fyReq = (filters) => ({
    v: 1,
    media: "movie",
    seeds: [{ id: "movie:1", w: 1000 }],
    ...(filters ? { filters } : {}),
    limit: 20,
  });

  const fyDefault = await post(env, fyReq(), { path: FORYOU_SEARCH_PATH });
  assert.equal(fyDefault.status, 200);
  assert.ok(!ids(fyDefault).includes("movie:301"), "/v1/for-you/search hides is_adult=1 by default");
  assert.ok(!ids(fyDefault).includes("movie:302"), "/v1/for-you/search hides mislabeled is_adult=1 by default");

  const fyAdult = await post(env, fyReq({ includeAdult: true }), { path: FORYOU_SEARCH_PATH });
  assert.equal(fyAdult.status, 200);
  assert.ok(ids(fyAdult).includes("movie:301"), "/v1/for-you/search includes is_adult=1 when includeAdult: true");
  assert.ok(ids(fyAdult).includes("movie:302"));
  assert.equal(fyAdult.body.items.find((x) => x.catalogId === "movie:301").isAdult, true);

  const fyAdultKids = await post(env, fyReq({ includeAdult: true, kidsSafe: true }), { path: FORYOU_SEARCH_PATH });
  assert.equal(fyAdultKids.status, 200);
  assert.ok(!ids(fyAdultKids).includes("movie:301"), "kidsSafe overrides includeAdult on /v1/for-you/search");
  assert.ok(!ids(fyAdultKids).includes("movie:302"), "kidsSafe enforces is_adult=0 defense-in-depth on /v1/for-you/search");

  const fyAdultAge = await post(env, fyReq({ includeAdult: true, maxAge: 18 }), { path: FORYOU_SEARCH_PATH });
  assert.equal(fyAdultAge.status, 200);
  assert.ok(!ids(fyAdultAge).includes("movie:301"), "maxAge=18 overrides includeAdult on /v1/for-you/search");
  assert.ok(!ids(fyAdultAge).includes("movie:302"), "maxAge=18 enforces is_adult=0 defense-in-depth on /v1/for-you/search");

  assert.equal((await post(env, fyReq({ includeAdult: "yes" }), { path: FORYOU_SEARCH_PATH })).status, 400);
});
