// What the app does with catalog vector search: when a Mood's description leaves the device, what its answer may
// change, and what More Like This and For You add from the semantic neighbour list. The real modules run in a vm;
// only the network (TMDB, the catalog Worker) is made up. The pure rules are in catalog-vector-spec.test.mjs, the
// Worker's side in tools/catalog-worker/test/vector-search.test.mjs.
import test from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCatalog } from "../../reco/catalog.js";
import { createMoreLike } from "../../reco/more-like.js";
import { veraGenres } from "../../reco/genres.js";
import { veraVectors } from "../../reco/vector-search.js";
import { SHARED_SETTINGS } from "../../core/settings-shared.js";
import worker, { clearWorkerCaches } from "../../../tools/catalog-worker/worker.js";
import { ENDPOINT, LINE, found, imdb, item, moodApp, ok } from "../mood-app.mjs";
import { parseMoodSearch } from "../../../tools/catalog-worker/vector-search.js";
import { createD1Mock, createR2Mock } from "../../../tools/catalog-worker/d1-mock.mjs";
import { createVectorizeMock } from "../../../tools/catalog-worker/vectorize-mock.mjs";
import { ACTIVE_MANIFEST_KEY, EMBED_DIMS, EMBED_MODEL, TEMPLATE_VERSION, VECTOR_SCHEMA } from "../../../tools/catalog-shared/vector.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const plugin = read("dxbi.plugin.js");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const DESCRIBED = [90001, 90002, 90003].map(imdb);

test("description search: what's sent is the description and the Mood's rules, in the body, and its titles come first", async () => {
  const app = moodApp();
  app.consent();
  const mood = await app.make();
  const ids = await app.browse(mood);
  assert.equal(app.posts.length, 1);
  const [{ url, body, headers }] = app.posts;
  assert.equal(url, `${ENDPOINT}/v1/moods/search`, "no description in the address");
  assert.deepEqual(Object.keys(body).sort(), ["description", "filters", "limit", "v"]);
  assert.equal(body.description, LINE);
  assert.equal(body.filters.media, "movie");
  const sent = JSON.stringify({ body, headers });
  for (const secret of ["v1\"", "s1\"", "Mine", mood.id]) assert.ok(!sent.includes(secret), `nothing about the viewer is sent (${secret})`);
  assert.ok(app.requests.every((r) => !decodeURIComponent(r).includes("lighthouse")), "no request's address has the words");
  for (const id of DESCRIBED) assert.ok(ids.includes(id), `${id} is on the first page`);
  assert.ok(DESCRIBED.includes(ids[0]), "with no OpenRouter key the description's titles lead");
  assert.ok(ids.some((id) => !DESCRIBED.includes(id)), "the Mood's other sources are still there");
  assert.equal(app.settings.veraOpenRouterKey, "");
});

test("description search: nothing is sent without the switch, the viewer's own yes, an adult profile, a Mood they wrote and the default order", async () => {
  const cases = {
    "switch off": async () => { const a = moodApp({ on: false }); a.consent(); return [a, await a.make()]; },
    "no consent": async () => { const a = moodApp(); return [a, await a.make()]; },
    "another viewer's consent": async () => { const a = moodApp(); a.consent(); a.setViewer({ id: "v2", stremioId: "s2", kids: 0 }); return [a, await a.make()]; },
    "kids profile": async () => { const a = moodApp(); a.consent(); const m = await a.make(); a.setViewer({ id: "v1", stremioId: "s1", kids: 8 }); return [a, m]; },
    "a Mood made for kids": async () => { const a = moodApp(); a.consent(); return [a, (await a.moods.createCustomMood(LINE, "Kids", "movie", true)).mood]; },
    "one of Vera's own Moods": async () => { const a = moodApp(); a.consent(); return [a, a.moods.BUILTIN_MOODS[0]]; },
  };
  for (const [name, build] of Object.entries(cases)) {
    const [app, mood] = await build();
    await app.browse(mood);
    assert.equal(app.posts.length, 0, name);
  }
  const app = moodApp();
  app.consent();
  const mood = await app.make();
  await app.browse(mood, 1, { sort: "newest" });
  await app.browse(mood, 1, { sort: "rated" });
  await app.browse(mood, 1, { reverse: true });
  assert.equal(app.posts.length, 0, "a sorted grid is the viewer's order");
  await app.browse(mood);
  assert.equal(app.posts.length, 1, "(control: the same Mood in the default order does ask)");
});

test("description search: the kids profile can't turn it on, and the Mood editor is told", async () => {
  const app = moodApp({ kids: 8 });
  assert.deepEqual({ ...app.consent().descriptionSearch }, { available: false, on: false });
  app.setViewer({ id: "v1", stremioId: "s1", kids: 0 });
  assert.deepEqual({ ...app.moods.moodsState().descriptionSearch }, { available: true, on: false }, "the kids profile's yes wasn't kept");
  assert.deepEqual({ ...app.consent().descriptionSearch }, { available: true, on: true });
  app.settings.veraVectorMoods = false;
  assert.deepEqual({ ...app.moods.moodsState().descriptionSearch }, { available: false, on: false });
});

test("description search: every kind of failure leaves the list as it is with the switch off", async () => {
  const off = moodApp({ on: false });
  const baseline = await off.browse(await off.make());
  assert.equal(baseline.length, 20);
  const failures = {
    "network down": async () => { throw new TypeError("fetch failed"); },
    "Worker error": async () => ({ ok: false, status: 503, async json() { return {}; } }),
    "older Worker": async () => ({ ok: false, status: 404, async json() { return {}; } }),
    "over the rate limit": async () => ({ ok: false, status: 429, async json() { return {}; } }),
    "day's budget used": async () => ok({ ok: false, reason: "budget" }),
    "no index": async () => ok({ ok: false, reason: "index" }),
    "not JSON": async () => ({ ok: true, status: 200, async json() { throw new SyntaxError("bad"); } }),
    "an answer without titles": async () => ok({ ok: true, mode: "hybrid" }),
    "nothing fits": async () => found([]),
  };
  for (const [name, describe] of Object.entries(failures)) {
    const app = moodApp({ describe });
    app.consent();
    assert.deepEqual(await app.browse(await app.make()), baseline, name);
    assert.equal(app.posts.length, 1, name);
    const last = app.catalog.moodSearchLog().at(-1);
    assert.equal(last.ok, name === "nothing fits", `${name}: an empty answer and a failed one are told apart`);
    assert.ok(!JSON.stringify(last).includes("lighthouse"), "the record has no words of the viewer's");
    assert.equal(app.catalog.enabled(), true, `${name}: the rest of the catalog keeps working`);
  }
  const works = moodApp();
  works.consent();
  assert.notDeepEqual(await works.browse(await works.make()), baseline, "(control: an answer with titles does change it)");
});

test("description search: after a failure it isn't asked again at once, and the catalog's own failures don't stop it being asked", async () => {
  const app = moodApp({ describe: async () => ok({ ok: false, reason: "budget" }) });
  app.consent();
  await app.browse(await app.make());
  await app.browse(await app.make("Two brothers rob a small bank to save the family farm"));
  assert.equal(app.posts.length, 1);
  assert.ok(app.requests.filter((r) => r.startsWith("GET /v1/")).length >= 2, "ordinary catalog requests went on");
});

test("description search: an answer that's late is left out and the page doesn't wait for it", async () => {
  const app = moodApp({ describe: async () => { await wait(1500); return found([item(90001)]); } });
  app.consent();
  const mood = await app.make();
  const started = Date.now();
  const ids = await app.browse(mood);
  const took = Date.now() - started;
  assert.ok(!ids.includes(DESCRIBED[0]));
  assert.equal(ids.length, 20);
  assert.ok(took < 1350, `${took} ms: the other sources answer at once, then at most 900 ms`);

  const quick = moodApp({ describe: async () => { await wait(650); return found([item(90001)]); } });
  quick.consent();
  assert.ok((await quick.browse(await quick.make())).includes(DESCRIBED[0]), "a typical cold EmbeddingGemma 2 response is in time");
});

test("description search: an answer to an older description, another profile or a consent taken back is dropped", async () => {
  const meanwhile = {
    "the Mood was edited": (app, mood) => app.moods.updateCustomMood(mood.id, { prompt: "A heist in space" }),
    "consent was taken back": (app) => app.consent(false),
    "consent was taken back and given again": (app) => { app.consent(false); app.consent(); },
  };
  for (const [name, change] of Object.entries(meanwhile)) {
    let app, mood;
    app = moodApp({ describe: async () => { await change(app, mood); return found([item(90001)]); } });
    app.consent();
    mood = await app.make();
    const ids = await app.browse(mood).catch(() => []);
    assert.equal(app.posts.length, 1, name);
    assert.ok(!ids.includes(DESCRIBED[0]), name);
  }
  // Another profile: Search itself gives the whole request up.
  let app;
  app = moodApp({ describe: async () => { app.setViewer({ id: "v2", stremioId: "s2", kids: 0 }); return found([item(90001)]); } });
  app.consent();
  const ids = await app.browse(await app.make()).catch(() => []);
  assert.ok(!ids.includes(DESCRIBED[0]), "another profile");
});

test("description search: one request for the whole Mood, and no title twice across pages", async () => {
  // (1100 is also TMDB's first title)
  const app = moodApp({ describe: async () => found([item(1100), item(90001), item(90001), item(90002), item(1105)]) });
  app.consent();
  const mood = await app.make();
  const all = [];
  for (const page of [1, 2, 3]) all.push(...await app.browse(mood, page));
  assert.ok(all.length >= 41, `${all.length} titles`);
  assert.equal(new Set(all).size, all.length);
  assert.ok([1100, 1105, 90001, 90002].every((n) => all.includes(imdb(n))));
  assert.equal(app.posts.length, 1);
  await app.browse(mood);
  assert.equal(app.posts.length, 1, "the same Mood again uses the kept answer");
});

test("description search: a title that breaks one of the Mood's rules stays out even if the Worker sends it", async () => {
  const bad = {
    "wrong media": item(90011, { media: "tv", catalogId: "tv:90011" }),
    "excluded genre": item(90012, { genreIds: [18, 27] }),
    "too long": item(90013, { runtime: 190 }),
    "wrong decade": item(90014, { year: 1975, releaseDate: "1975-01-01" }),
    "wrong language": item(90015, { lang: "fr" }),
    "not out yet": item(90016, { year: 2999, releaseDate: "2999-01-01" }),
    "no poster": item(90017, { posterPath: "" }),
  };
  const good = item(90010, { runtime: 80 });
  const app = moodApp({ describe: async () => found([...Object.values(bad), good]) });
  app.consent();
  const mood = await app.make(LINE, { excludeGenres: [27], length: "short", decades: [2010], languages: ["en"] });
  const rows = await app.catalog.fetchMoodSearch(mood.line, mood, { type: "movie", sort: "popular", length: "short", decades: [2010], languages: ["en"], excludeGenres: [27] },
    app.ctx.veraMoodSources.buildGateRules(mood, { type: "movie", length: "short", decades: [2010], languages: ["en"], excludeGenres: [27] }, { kids: false, excludeTmdbKeys: null }),
    { sources: app.ctx.veraMoodSources });
  assert.deepEqual([...rows.map((r) => Number(r.t.id))], [90010], `only the good one (${Object.keys(bad).join(", ")} left out)`);
  assert.equal(rows[0].vectorRank, 8, "it keeps its place in the Worker's list");
});

test("description search: a rule too long to send means no request, never a shortened rule", async () => {
  const app = moodApp();
  app.consent();
  const mood = await app.make();
  const excludeKeywords = Array.from({ length: 11 }, (_, i) => 100 + i);
  await app.browse(mood, 1, { excludeKeywords });
  assert.equal(app.posts.length, 0);
  await app.browse(mood, 1, { excludeKeywords: excludeKeywords.slice(0, 10) });
  assert.deepEqual(app.posts.map((p) => p.body.filters.excludeKeywords), [excludeKeywords.slice(0, 10).join(",")], "(control: ten fit, and all ten are sent)");
});

test("description search: the real Worker takes every request the app can make, and the app reads its answer", async () => {
  const app = moodApp();
  app.consent();
  const recipes = [
    [{}, "movie"], [{}, "series"], [{}, "all"],
    [{ length: "short" }, "all"], [{ length: "short" }, "movie"], [{ length: "long" }, "movie"],
    [{ obscurity: "gems" }, "movie"], [{ rating: 7.5, decades: [1980, 1990] }, "movie"],
    [{ languages: ["ja", "ko"], excludeGenres: [27, 53] }, "all"], [{ subgenres: ["cyberpunk", "heist"] }, "movie"],
    [{ excludeKeywords: [9715, 10714] }, "series"], [{ networks: [213] }, "series"], [{ companies: [2] }, "movie"],
  ];
  for (const [opts, type] of recipes) await app.browse(await app.make(LINE, opts, type));
  await app.browse(await app.make(), 1, { viewerGenres: { 18: 1, 27: -1 }, minAgeDays: 365 });
  for (const { body } of app.posts) assert.equal(parseMoodSearch(body).error, undefined, JSON.stringify(body.filters));
  assert.equal(new Set(app.posts.map((p) => JSON.stringify(p.body.filters))).size, recipes.length + 1, "each recipe asks with its own rules");
  assert.ok(parseMoodSearch({ ...app.posts[0].body, filters: { viewer: "v1" } }).error, "(control: it refuses what it doesn't know)");

  clearWorkerCaches();
  const DB = createD1Mock(":memory:");
  const toward = (x) => Array.from({ length: EMBED_DIMS }, (_, i) => (i === 0 ? x : i === 1 ? 1 : 0));
  const titles = [[90001, 3], [90002, 2], [90003, 1]];
  for (const [id] of titles) {
    DB.db.prepare(`INSERT INTO titles (pk, id, media, tmdb_id, imdb_id, title, orig_title, year, release_date, runtime, lang, age_rating,
      kids_safe, kids_blocked, is_anime, genre_mask, genre_ids, score, score_conf, poster_path, tmdb_r, tmdb_v, overview, meta_hash, score_hash, updated_at)
      VALUES (?, ?, 'movie', ?, ?, ?, ?, 2015, '2015-05-05', 100, 'en', 16, 0, 0, 0, 0, '[18]', 700, 800, '/p.jpg', 700, 900, '', 'm', 's', 0)`)
      .run(id * 2, `movie:${id}`, id, imdb(id), `Film ${id}`, `Film ${id}`);
  }
  const env = {
    DB, VECTOR_MOODS: "1", VECTOR_DAILY_CAP: "10",
    BLOBS: createR2Mock({ [ACTIVE_MANIFEST_KEY]: JSON.stringify({
      schema: VECTOR_SCHEMA, model: EMBED_MODEL, template: TEMPLATE_VERSION, dims: EMBED_DIMS, generation: "g1", slot: "a",
      coverageMilli: 1000, index: { name: "vera-titles-g2-a", count: 3 }, neighbors: { slot: "a", generation: "n1" },
    }) }),
    AI: { run: async (_, payload) => ({ data: payload.input.map((_, index) => ({ index, embedding: toward(3) })) }) },
    MOOD_LIMIT: { limit: async () => ({ success: true }) },
    VEC_TITLES_A: createVectorizeMock(titles.map(([id, x]) => ({ id: `movie:${id}`, values: toward(x), metadata: { media: "movie", anime: false, year: 2015, lang: "en", runtime: 100 } }))),
  };
  const real = moodApp({ describe: (body) => worker.fetch(new Request(`${ENDPOINT}/v1/moods/search`, {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify(body),
  }), env) });
  real.consent();
  const log = console.log;
  console.log = () => {};
  let found;
  try {
    found = await real.browse(await real.make());
  } finally {
    console.log = log;
  }
  assert.deepEqual([...real.catalog.moodSearchLog()].map((e) => [e.ok, e.mode || e.reason, e.generation]), [[true, "hybrid", "g1"]]);
  assert.deepEqual(new Set(found.filter((id) => DESCRIBED.includes(id))), new Set(DESCRIBED));
  assert.equal(found[0], DESCRIBED[0], "the closest one first");
});

test("description search: forgotten on an account switch and when consent is taken back", async () => {
  for (const forget of [(a) => a.catalog.forgetMoodSearches(), (a) => { a.consent(false); a.consent(true); }]) {
    const app = moodApp();
    app.consent();
    const mood = await app.make();
    await app.browse(mood);
    assert.equal(app.catalog.moodSearchLog().length, 1);
    forget(app);
    assert.equal(app.catalog.moodSearchLog().length, 0);
    await app.browse(mood);
    assert.equal(app.posts.length, 2, "asked again: nothing was kept");
  }
  // An answer on its way while the account changes isn't kept for the next one.
  let app;
  app = moodApp({ describe: async (_, n) => { if (n === 1) app.catalog.forgetMoodSearches(); return found([item(90001)]); } });
  app.consent();
  const mood = await app.make();
  await app.browse(mood);
  await app.browse(mood);
  assert.equal(app.posts.length, 2);
});

test("description search: Home's Mood rows never ask", async () => {
  const app = moodApp();
  app.consent();
  const mood = await app.make();
  app.moods.toggleMoodPin(mood.id);
  const { rows } = await app.moods.moodRows();
  assert.ok(rows.length && rows[0].items.length, "a pinned Mood has a Home row");
  assert.equal(app.posts.length, 0);
});

// More Like This

const near = (tmdbId, sim, extra = {}) => ({ ...item(tmdbId, extra), sim });
/** The More Like This of film 10 ("Seed"), whose collection is 10, 11 and whose director also made 12. */
async function moreLike({ on, answer, calls = [] }) {
  const before = globalThis.settings;
  globalThis.settings = { veraVectorMoreLike: on };
  try {
    const catalog = createCatalog({
      search: {}, genres: veraGenres, endpoint: ENDPOINT, vectors: veraVectors,
      fetch: async (url) => { calls.push(new URL(url)); return answer(new URL(url)); },
    });
    const film = (id, extra = {}) => ({ id, title: `Film ${id}`, poster_path: `/p${id}.jpg`, release_date: "2015-01-01", genre_ids: [18], vote_average: 7, vote_count: 900, popularity: 20, ...extra });
    const more = createMoreLike({
      catalog, vectors: veraVectors,
      search: {
        async get(path) {
          if (path === "movie/10") {
            return {
              ...film(10), title: "Seed", genres: [{ id: 18, name: "Drama" }], keywords: { keywords: [] },
              belongs_to_collection: { id: 5 }, credits: { crew: [{ id: 7, name: "Ada", job: "Director" }], cast: [] },
              recommendations: { results: [film(13), film(14)] }, similar: { results: [film(15)] },
            };
          }
          if (path === "collection/5") return { parts: [film(10), film(11)] };
          if (path === "person/7/movie_credits") return { crew: [film(12, { job: "Director" })] };
          return { results: [] };
        },
        imdb: async (_, id) => imdb(id),
      },
      recs: { viewerTaste: () => ({}) }, tags: { warm() {} }, ai: { enabled: () => false }, taste: {}, signals: {},
    });
    return await more.moreLike("movie", "movie", 10);
  } finally {
    if (before === undefined) delete globalThis.settings; else globalThis.settings = before;
  }
}
const ids = (r) => r.list.map((x) => x.id);

test("More Like This: the switch adds close titles in the same one request; relations still lead and the seed stays out", async () => {
  const neighbors = [near(13, 600)];
  const semantic = [near(10, 1000), near(21, 900, { genreIds: [99] }), near(22, 700, { genreIds: [99] })];
  const answer = (url) => ok(url.searchParams.get("semantic") === "1" ? { neighbors, semantic, semanticGeneration: "g1" } : { neighbors });
  const offCalls = [], onCalls = [];
  const off = await moreLike({ on: false, answer, calls: offCalls });
  const on = await moreLike({ on: true, answer, calls: onCalls });
  assert.equal(offCalls.length, 1);
  assert.equal(offCalls[0].searchParams.has("semantic"), false);
  assert.equal(onCalls.length, 1, "no request more");
  assert.equal(onCalls[0].searchParams.get("semantic"), "1");
  assert.ok(!ids(off).includes(imdb(21)));
  assert.ok(ids(on).includes(imdb(21)) && ids(on).includes(imdb(22)));
  assert.ok(ids(on).indexOf(imdb(21)) < ids(on).indexOf(imdb(22)), "the closer one first");
  assert.equal(on.list.find((x) => x.id === imdb(21)).reason, "Similar story and mood");
  assert.ok(!ids(on).includes(imdb(10)), "never the title itself");
  assert.deepEqual(new Set(ids(on).slice(0, 2)), new Set([imdb(11), imdb(12)]), "the collection and the director's film lead");
  assert.equal(new Set(ids(on)).size, ids(on).length);
  assert.deepEqual(ids(on).filter((id) => ids(off).includes(id)), ids(off), "the rest keep their order");
});

test("More Like This: without a usable second list it's the same list as before; an unreadable one isn't kept", async () => {
  const neighbors = [near(13, 600)];
  const off = await moreLike({ on: false, answer: () => ok({ neighbors }) });
  const older = await moreLike({ on: true, answer: () => ok({ neighbors }) });
  assert.deepEqual(older, off, "a Worker with it off");
  const broken = await moreLike({ on: true, answer: () => ok({ neighbors, semantic: null }) });
  assert.deepEqual(broken.list, off.list);
  assert.equal(off.complete, true);
  assert.equal(broken.complete, false, "asked again on the next visit");
});

// Settings

test("all origins expose the three vector switches, while the beta origin routes to vera-catalog-beta", () => {
  const config = plugin.slice(plugin.indexOf("const VECTOR_BETA ="), plugin.indexOf("const DEFAULTS = {"));
  const switches = plugin.match(/\{ key: "veraVectorMoods"[\s\S]*?\{ key: "veraVectorForYou"[^\n]*\}/)[0];
  for (const [origin, beta] of [["https://beta.vera-web-cxg.pages.dev", true], ["https://vera-web-cxg.pages.dev", false], ["https://web.stremio.com", false]]) {
    const result = runInNewContext(config + "\n({url: CATALOG_ENDPOINT, keys: [" + switches + "].map(s => s.key)})", { location: { origin }, DEFAULTS: {} });
    assert.equal(result.url, beta ? "https://vera-catalog-beta.vera-sync.workers.dev" : "https://vera-catalog.vera-sync.workers.dev");
    assert.deepEqual([...result.keys], ["veraVectorMoods", "veraVectorMoreLike", "veraVectorForYou"]);
  }
  assert.match(plugin, /const catalogVectors = veraVectors;/, "catalogVectors is wired for release and beta builds alike");
});

test("the three switches are on by default, separate, stay on the device, and wired cross-platform", () => {
  for (const key of ["veraVectorMoods", "veraVectorMoreLike", "veraVectorForYou"]) {
    assert.match(plugin, new RegExp(`${key}: true`), key);
    assert.doesNotMatch(plugin, new RegExp(`\\b${key}: false`), key);
    assert.ok(![...SHARED_SETTINGS].includes(key), `${key} isn't synced`);
  }
  const used = (file) => [...new Set(read(file).match(/veraVector(?:Moods|MoreLike|ForYou)/g) || [])];
  assert.deepEqual(used("vera/reco/moods.js"), ["veraVectorMoods"]);
  assert.deepEqual(used("vera/reco/more-like.js"), ["veraVectorMoreLike"]);
  assert.deepEqual(used("vera/reco/for-you.js"), ["veraVectorForYou"]);
  // Cross-platform rollout checks: Android native default, iOS Settings filtering, prod Worker bindings
  const pluginSettingsKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/net/VeraPluginSettings.kt");
  assert.match(pluginSettingsKt, /val veraVectorMoreLike: Boolean = true/);
  assert.match(pluginSettingsKt, /optStrictBoolean\(obj, "veraVectorMoreLike", true\)/);
  const iosAccount = read("ios/Dxbi/UI/Settings/VeraSettingsView.swift");
  assert.doesNotMatch(iosAccount, /veraVector/, "iOS leaves none of the three out of Settings");
  assert.match(read("ios/Dxbi/UI/Settings/SettingsCatalog.swift"), /keys: \["veraVectorMoods", "veraVectorMoreLike", "veraVectorForYou"\]/, "iOS lists all three");
  const wrangler = read("tools/catalog-worker/wrangler.toml");
  const prodSection = wrangler.slice(0, wrangler.indexOf("[env.beta]"));
  assert.match(prodSection, /VECTOR_MOODS = "1"/);
  assert.match(prodSection, /SEMANTIC_NEIGHBORS = "1"/);
  assert.match(prodSection, /VECTOR_FOR_YOU = "1"/);
  assert.match(prodSection, /binding = "AI"/);
  assert.match(prodSection, /binding = "VEC_TITLES_A"/);
  assert.match(prodSection, /binding = "VEC_TITLES_B"/);
  assert.match(prodSection, /name = "FOR_YOU_LIMIT"/);
});

test("a Mood's grid: the genres and length the viewer picked hold for catalog titles too, switch off", async () => {
  const titles = [
    item(91001, { genreIds: [18, 35] }), item(91002), item(91003, { genreIds: [18, 35, 27] }),
    item(91004, { media: "tv", catalogId: "tv:91004", genreIds: [18, 35], runtime: 24 }),
    item(91005, { media: "tv", catalogId: "tv:91005", genreIds: [18, 35], runtime: 58 }),
  ];
  const asked = [];
  const app = moodApp({ on: false, catalog: async (path) => { asked.push(path); return ok({ items: path.startsWith("/v1/query") ? titles : [], more: false }); } });
  const mood = await app.make(LINE, {}, "all");
  const shown = async (extra) => (await app.browse(mood, 1, extra)).filter((id) => titles.some((t) => t.imdbId === id)).sort();
  assert.deepEqual(await shown({}), titles.map((t) => t.imdbId), "(control: nothing picked, all five are shown)");
  asked.length = 0;
  assert.deepEqual(await shown({ viewerGenres: { 35: 1, 27: -1 }, length: "short" }), [imdb(91004)], "the films are over 89 minutes, one series over 35");
  assert.deepEqual(await shown({ viewerGenres: { 35: 1, 27: -1 } }), [imdb(91001), imdb(91004), imdb(91005)]);
  const sent = new URLSearchParams(asked.find((p) => p.startsWith("/v1/query")).split("?")[1]);
  assert.ok(sent.get("genres").split(",").includes("35") && sent.get("excludeGenres").split(",").includes("27"), "and the catalog is asked for them");

  // The gate every source goes through (seeds, AniList, kept titles), with a series numbered its own way.
  const rules = app.ctx.veraMoodSources.buildGateRules(mood, { type: "all", viewerGenres: { 28: 1 } });
  const passes = (media, genre_ids) => app.ctx.veraMoodSources.candidateEligible({ media, source: "seed", t: { id: 1, title: "A", genre_ids, vote_average: 8, vote_count: 900, release_date: "2015-01-01", first_air_date: "2015-01-01" } }, rules);
  assert.deepEqual([passes("movie", [18, 28]), passes("movie", [18]), passes("tv", [18, 10759]), passes("tv", [18])], [true, false, true, false]);
});

test("description search: an answer with only one of its two lists is asked for again, and kids rules stop the request itself", async () => {
  for (const [mode, requests] of [["degraded", 2], ["hybrid", 1]]) {
    const app = moodApp({ describe: async () => found([item(90001)], { mode }) });
    app.consent();
    const mood = await app.make();
    assert.ok((await app.browse(mood)).includes(DESCRIBED[0]));
    await app.browse(mood);
    assert.equal(app.posts.length, requests, mode);
  }
  const app = moodApp();
  for (const [kids, posts] of [[true, 0], [false, 1]]) {
    const rows = await app.catalog.fetchMoodSearch(LINE, { custom: true }, { type: "movie" }, { kids });
    assert.equal(app.posts.length, posts);
    assert.equal(rows === null, kids);
  }
});

test("REV 181: AI reranking toggle disables reranking cleanly and same-creator TV sequels keep their spot", async () => {
  const { createVeraAi } = await import("../../ai/index.js");
  const storage = new Map();
  const memStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  let calls = 0;
  const s = { veraOpenRouterKey: "sk-or-test", veraAiModel: "typesafe/jev-1.14", veraAiRerank: true, veraAiBillboard: true, veraAiPosterCheck: true };
  const ai = createVeraAi({
    settings: s,
    storage: memStorage,
    fetch: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ answers: { c_82452: { type: "score", score: 2.8, confidence: 0.9 }, c_284833: { type: "score", score: 2.75, confidence: 0.9 }, c_999: { type: "score", score: 2.7, confidence: 0.9 } } }) };
    },
  });

  // 1. blendMoreLike exempts same-creator/showrunner TV sequels sharing the target's stem from the aiStem penalty,
  //    while leaving unrelated films and non-creator shared-stem titles unchanged.
  const target = { type: "series", tmdbId: 246, name: "Avatar: The Last Airbender", year: "2005" };
  const cands = [
    { x: { id: 82452, name: "Avatar: The Last Airbender", first_air_date: "2024-02-22" }, why: { semantic: 0.986 } },
    { x: { id: 284833, name: "Avatar: Seven Havens", first_air_date: "2026-10-09" }, why: { maker: 1, catalog: 0.53, semantic: 0.98 } },
    { x: { id: 999, name: "Fullmetal Alchemist", first_air_date: "2009-04-05" }, why: { recs: 0.9 } },
  ];
  const scores = new Map([
    [82452, { score: 2.8, p0: 0, conf: 0.9 }],
    [284833, { score: 2.75, p0: 0, conf: 0.9 }],
    [999, { score: 2.72, p0: 0, conf: 0.9 }],
  ]);
  const blended = ai.blendMoreLike(cands, scores, target);
  assert.equal(blended.applied, true);
  assert.deepEqual(blended.list.map((c) => c.x.id), [82452, 284833, 999], "same-creator TV sequel isn't penalized below 999 by the shared Avatar stem");
  // Same-showrunner TV spin-off gets the same exemption
  const asShowrunner = cands.map((c) => (c.x.id === 284833 ? { ...c, why: { showrunner: 0.75, catalog: 0.53, semantic: 0.98 } } : c));
  assert.deepEqual(ai.blendMoreLike(asShowrunner, scores, target).list.map((c) => c.x.id), [82452, 284833, 999]);
  // Negative control: without maker/showrunner, the second shared-stem Avatar drops behind 999
  const noMaker = cands.map((c) => (c.x.id === 284833 ? { ...c, why: { catalog: 0.53, semantic: 0.98 } } : c));
  assert.deepEqual(ai.blendMoreLike(noMaker, scores, target).list.map((c) => c.x.id), [82452, 999, 284833]);
  // Negative control: unrelated film by same director doesn't get the series-franchise boost
  const filmTarget = { type: "movie", tmdbId: 155, name: "The Dark Knight", year: "2008" };
  const filmCands = [
    { x: { id: 1, title: "Heat", release_date: "1995-12-15" }, why: { recs: 0.9 } },
    { x: { id: 2, title: "Memento", release_date: "2000-10-11" }, why: { maker: 1 } },
  ];
  const filmScores = new Map([[1, { score: 2.8, p0: 0, conf: 0.9 }], [2, { score: 2.8, p0: 0, conf: 0.9 }]]);
  assert.deepEqual(ai.blendMoreLike(filmCands, filmScores, filmTarget).list.map((c) => c.x.id), [1, 2]);

  // 2. vera.moreLikeAi cache keys separately for semanticOn=false vs semanticOn=true,
  //    and cacheWrite=false never poisons the 14-day cache on a degraded semantic load.
  await ai.rerankMoreLike(target, cands, { semanticOn: false });
  assert.equal(calls, 1);
  await ai.rerankMoreLike(target, cands, { semanticOn: false });
  assert.equal(calls, 1, "same semanticOn hits cache");
  await ai.rerankMoreLike(target, cands, { semanticOn: true, cacheWrite: false });
  assert.equal(calls, 2, "degraded run runs AI without writing to :s cache");
  await ai.rerankMoreLike(target, cands, { semanticOn: true, cacheWrite: true });
  assert.equal(calls, 3, "next healthy semanticOn=true call doesn't read a poisoned cache");
  await ai.rerankMoreLike(target, cands, { semanticOn: true, cacheWrite: true });
  assert.equal(calls, 3, "healthy semanticOn=true call is now cached");
  await ai.rerankMoreLike(target, cands, { semanticOn: true, cacheWrite: false });
  assert.equal(calls, 3, "degraded run still reads healthy cached scores without calling OpenRouter");

  // 3. Turning veraAiRerank off disables AI reranking while keeping enabled()/billboard/posterCheck on
  s.veraAiRerank = false;
  assert.equal(ai.enabled(), true);
  assert.equal(ai.billboardAiEnabled(), true);
  assert.equal(ai.posterCheckEnabled(), true);
  assert.equal(ai.rerankEnabled(), false);
  const mlOff = await ai.rerankMoreLike(target, cands, { semanticOn: true });
  assert.equal(mlOff.applied, false);
  const moodOff = await ai.rerankMood({ id: "m1", name: "Cozy" }, [{ key: "movie:1" }, { key: "movie:2" }], {});
  assert.equal(moodOff.applied, false);
  const fyOff = await ai.rerankForYou({ movie: { list: [[1], [2]], weight: 1 } });
  assert.equal(fyOff, true);
  assert.equal(calls, 3, "no OpenRouter calls when veraAiRerank is false");

  // 4. VeraMoreAnswer.kt routes mobile/iOS veraMore through JS only when AI rerank is active;
  //    otherwise it runs natively (VeraMoreLikeEngine) and fetches one bounded viewer overlay
  //    (phone.veraMoreOverlay) for dismissed titles, taste ordering, and watched marks.
  const stremioKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt");
  assert.ok(stremioKt.includes("= moreAnswer.more(viewerId, type, id)"));
  const moreKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/net/VeraMoreAnswer.kt");
  assert.ok(moreKt.includes("if (s.veraOpenRouterKey.isNotEmpty() && s.veraAiRerank) {"));
  assert.ok(moreKt.includes('page(who, "phone.veraMore", arrayOf(type, id))'));
  assert.ok(moreKt.includes('page(who, "phone.veraMoreOverlay", arrayOf(type, itemsJson))'));
  assert.ok(!moreKt.includes('withTimeoutOrNull(6_500) { page(who, "phone.veraMore"'));
  assert.match(plugin, /veraAiRerank: true/);
  assert.match(plugin, /key: "veraAiRerank"/);
});

test("veraSearchLibrary.moreOverlay returns dismissed IDs, taste/language order, watched marks, and respects Kids", async () => {
  const { veraSearchLibrary } = await import("../../search/library.js");
  const prevViewers = globalThis.viewers;
  const prevRestrict = globalThis.restrict;
  const prevSignals = globalThis.veraSignals;
  const prevRecs = globalThis.veraRecs;
  const prevTaste = globalThis.veraTaste;
  const prevForYou = globalThis.forYou;
  try {
    let curViewer = { id: "v-alice", stremioId: "p-alice", kids: false };
    let curKidsAge = 0;
    let loadingLib = false;
    globalThis.viewers = { current: () => curViewer };
    globalThis.restrict = { kidsAge: () => curKidsAge };
    globalThis.forYou = { history: () => [] };
    globalThis.veraSignals = {
      activeDismissedIds: (vid) => (vid === "v-alice" ? new Set(["tt0000002"]) : new Set()),
    };
    globalThis.veraRecs = {
      tasteSnapshot: () => ({
        clusters: [{ id: "anime", weight: 1 }],
        multiLangs: [{ lang: "ja", share: 0.8 }],
      }),
    };
    globalThis.veraTaste = {
      tasteMultiInterestFit: (tuple) => ({ score: tuple[9] === "ja" ? 0.9 : 0.1 }),
    };

    const host = {
      viewerStillActive: () => () => true,
      libraryState: () => (loadingLib ? "theirs" : "mine"),
      libraryProfile: () => null,
      libraryOnItsWay: () => loadingLib,
      librarySync: () => false,
      libraryFlags: async () => new Map([
        ["tt0000001", { watched: true, removed: false, temp: false }],
        ["tt0000003", { watched: false, removed: false, temp: false }],
      ]),
    };

    const items = [
      { id: "tt0000001", name: "English Drama", year: "2020", s: 0.95, g: [18], l: "en", v: 7.5, n: 500, p: 20 },
      { id: "tt0000002", name: "Dismissed Show", year: "2021", s: 0.92, g: [16], l: "ja", v: 8.0, n: 800, p: 30 },
      { id: "tt0000003", name: "Japanese Anime", year: "2024", s: 0.88, g: [16], l: "ja", v: 8.6, n: 2000, p: 90 },
    ];

    const res = await veraSearchLibrary.moreOverlay.call(host, "series", items);
    assert.equal(res.viewer, "v-alice");
    assert.deepEqual(res.dismissed, ["tt0000002"]);
    assert.deepEqual(res.order, ["tt0000003", "tt0000001"], "ja anime outranks higher-base en title via taste+language boost, excluding dismissed");
    assert.equal(res.marks.tt0000001.watched, true);
    assert.equal(res.marks.tt0000003.watched, false);
    assert.equal(res.marksLoading, undefined);

    // Library loading signals marksLoading: true while still returning dismissed + taste order
    loadingLib = true;
    const loadingRes = await veraSearchLibrary.moreOverlay.call(host, "series", items);
    assert.equal(loadingRes.marksLoading, true);
    assert.deepEqual(loadingRes.dismissed, ["tt0000002"]);
    assert.deepEqual(loadingRes.order, ["tt0000003", "tt0000001"]);

    // Kids viewer skips dismissed & taste ordering
    loadingLib = false;
    curViewer = { id: "v-kid", stremioId: null, kids: true };
    curKidsAge = 7;
    const kidRes = await veraSearchLibrary.moreOverlay.call(host, "series", items);
    assert.equal(kidRes.viewer, "v-kid");
    assert.deepEqual(kidRes.dismissed, []);
    assert.equal(kidRes.order, undefined);

    // Failures must never erase remembered dismissals or drop taste order / dismissals when marks fail
    curViewer = { id: "v-alice", stremioId: "p-alice", kids: false };
    curKidsAge = 0;
    globalThis.veraSignals = { activeDismissedIds: () => { throw new Error("history boom"); } };
    const sigFailRes = await veraSearchLibrary.moreOverlay.call(host, "series", items);
    assert.equal(sigFailRes.dismissed, undefined, "signals error must omit dismissed instead of sending []");
    assert.ok(Array.isArray(sigFailRes.order) && sigFailRes.order.length === 3);

    globalThis.veraSignals = { activeDismissedIds: () => new Set(["tt0000002"]) };
    const failingMarksHost = { ...host, libraryFlags: async () => { throw new Error("marks boom"); } };
    const marksFailRes = await veraSearchLibrary.moreOverlay.call(failingMarksHost, "series", items);
    assert.deepEqual(marksFailRes.dismissed, ["tt0000002"], "marks failure must not drop dismissed");
    assert.deepEqual(marksFailRes.order, ["tt0000003", "tt0000001"], "marks failure must not drop taste order");
    assert.equal(marksFailRes.marksLoading, true, "marks failure signals marksLoading so native keeps last watched marks");
  } finally {
    if (prevViewers === undefined) delete globalThis.viewers; else globalThis.viewers = prevViewers;
    if (prevRestrict === undefined) delete globalThis.restrict; else globalThis.restrict = prevRestrict;
    if (prevSignals === undefined) delete globalThis.veraSignals; else globalThis.veraSignals = prevSignals;
    if (prevRecs === undefined) delete globalThis.veraRecs; else globalThis.veraRecs = prevRecs;
    if (prevTaste === undefined) delete globalThis.veraTaste; else globalThis.veraTaste = prevTaste;
    if (prevForYou === undefined) delete globalThis.forYou; else globalThis.forYou = prevForYou;
  }
});

test("REV 183: fetchForYouVectors sends catalog IDs, honors quiet cooldowns, and Tower D stays off for kids", async () => {
  const { createCatalog } = await import("../../reco/catalog.js");
  const { veraVectors } = await import("../../reco/vector-search.js");
  const posts = [];
  let response = () => ok({
    ok: true,
    clusters: 2,
    items: [
      { catalogId: "movie:555", tmdbId: 555, media: "movie", title: "Vector Gem", posterPath: "/gem.jpg", releaseDate: "2021-01-01", genreIds: [18], score: 820, pop: 200, lang: "en", imdbId: "tt0000555" },
      { catalogId: "tv:777", tmdbId: 777, media: "tv", title: "Wrong Media", posterPath: "/tv.jpg", releaseDate: "2021-01-01", genreIds: [18], score: 800, pop: 200, lang: "en", imdbId: "tt0000777" },
    ],
  });
  const catalog = createCatalog({
    endpoint: () => "https://catalog.example",
    fetch: async (url, init) => {
      posts.push({ url, body: JSON.parse(init.body) });
      return response();
    },
  });
  const rows = await catalog.fetchForYouVectors({
    media: "movie",
    seeds: [{ tmdbId: 10, w: 900 }, { tmdbId: 20, w: 400 }],
    negIds: [30],
    exclude: [10, 20, 40],
    limit: 30,
  });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "https://catalog.example/v1/for-you/search");
  assert.deepEqual(posts[0].body.seeds, [{ id: "movie:10", w: 900 }, { id: "movie:20", w: 400 }]);
  assert.deepEqual(posts[0].body.negIds, ["movie:30"]);
  assert.equal(rows.length, 1, "filters out mismatched media rows");
  assert.equal(rows[0].id, 555);
  assert.equal(rows[0]._imdbId, "tt0000555");

  // Disabled server puts fetchForYouVectors into disabled quiet cooldown without flagging failure
  let disabledFailures = 0;
  response = () => ok({ ok: false, reason: "disabled" });
  assert.deepEqual(await catalog.fetchForYouVectors({ media: "movie", seeds: [{ tmdbId: 10, w: 500 }], onFailure: () => { disabledFailures++; } }), []);
  assert.equal(posts.length, 2);
  assert.deepEqual(await catalog.fetchForYouVectors({ media: "movie", seeds: [{ tmdbId: 10, w: 500 }], onFailure: () => { disabledFailures++; } }), []);
  assert.equal(posts.length, 2, "skipped during disabled quiet cooldown");
  assert.equal(disabledFailures, 0, "deliberate server disabled never counts as a transient failure");
  catalog.resetCooldown();
  assert.deepEqual(await catalog.fetchForYouVectors({ media: "movie", seeds: [{ tmdbId: 10, w: 500 }] }), []);
  assert.equal(posts.length, 3, "resetCooldown clears forYouDisabledUntil");

  // Kids profiles fail closed even with switchOn + seeds
  assert.equal(veraVectors.maySendForYou({ switchOn: true, kids: true, hasSeeds: true }), false);
  assert.equal(veraVectors.maySendForYou({ switchOn: true, kids: false, hasSeeds: true }), true);
  assert.match(plugin, /settings\.veraVectorForYou === true \? "\|vfy" : ""/, "For You cache signature separates Tower D mode");
  const settingsKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/settings/VeraSettingsCatalog.kt");
  assert.match(settingsKt, /"veraVectorForYou"/, "Android phone Settings exposes veraVectorForYou in beta");

  // End-to-end For You build: Tower D injects vector picks (passing localDropped as negIds, never
  // sending full-library exclude), flags vectorFailed on transient errors, stays silent when off or
  // for kids profiles, skips fresh (<151d) titles for New for you, and interleaves Layer 2 neighbors.
  const runForYou = async ({ vectorOn, kids = false, failVector = false, failNeighbors = false }) => {
    const vecPosts = [];
    const storage = new Map();
    const DAY = 86400000;
    const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
    const freshDate = ago(30).slice(0, 10);
    const lib = [
      { _id: "tt1", type: "movie", name: "Watched Film", state: { lastWatched: ago(2), timesWatched: 1, duration: 6000000, overallTimeWatched: 6000000 } },
      { _id: "tt2", type: "movie", name: "Dropped Film", state: { lastWatched: ago(5), timesWatched: 0, duration: 6000000, overallTimeWatched: 200000 } },
    ];
    const sigMap = { tt50: { type: "movie", name: "Opened Only Film", dwellMs: 9000, openAt: Date.now() - DAY } };
    const ctx = {
      URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
      log: () => {},
      settings: { tmdbKey: "k", veraVectorForYou: vectorOn },
      localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
      store: { get: (k, d) => (k.endsWith("forYouSignals") ? sigMap : d), set() {} },
      viewers: { key: (k) => (kids ? "k:" : "a:") + k, current: () => ({ id: kids ? "k" : "a", kids }) },
      fetch: async (url, init) => {
        const u = new URL(url);
        const vmOk = (body) => ({ ok: true, status: 200, json: async () => ctx.JSON.parse(JSON.stringify(body)) });
        if (u.pathname === "/v1/for-you/search") {
          vecPosts.push(JSON.parse(init.body));
          if (failVector) return { ok: false, status: 503, json: async () => ({}) };
          return vmOk({
            ok: true,
            clusters: 1,
            items: [
              { catalogId: "movie:901", tmdbId: 901, media: "movie", title: "Tower D Hit", posterPath: "/d.jpg", releaseDate: "2021-06-01", genreIds: [18], score: 840, pop: 300, lang: "en", imdbId: "tt0000901" },
              { catalogId: "movie:902", tmdbId: 902, media: "movie", title: "Too Fresh For Tower D", posterPath: "/f.jpg", releaseDate: freshDate, genreIds: [18], score: 900, pop: 300, lang: "en", imdbId: "tt0000902" },
            ],
          });
        }
        if (u.pathname.startsWith("/v1/neighbors/")) {
          if (failNeighbors) return { ok: false, status: 503, json: async () => ({}) };
          return vmOk({
            neighbors: [{ catalogId: "movie:801", tmdbId: 801, media: "movie", title: "Layer 2 Neighbor", posterPath: "/l2.jpg", releaseDate: "2020-06-01", genreIds: [18], score: 830, pop: 300, lang: "en", imdbId: "tt0000801", sim: 850 }],
          });
        }
        return vmOk({ items: [] });
      },
    };
    const { runWithApiKeys } = await import("../repo.mjs");
    const a = plugin.indexOf("  const veraWatch = {");
    const b = plugin.indexOf("\n  const api = {", a);
    const { p, reco, cat } = runWithApiKeys(
      plugin.slice(a, b) + "\n({ p: veraSearch, reco: veraRecs, cat: veraCatalog })",
      { ...ctx, CATALOG_ENDPOINT: "https://catalog.example" },
    );
    cat.resetCooldown();
    p.get = async (path) => {
      if (path === "find/tt1") return { movie_results: [{ id: 1, genre_ids: [18], original_language: "en" }], tv_results: [] };
      if (path === "find/tt2") return { movie_results: [{ id: 2, genre_ids: [27], original_language: "en" }], tv_results: [] };
      if (path === "find/tt50") return { movie_results: [{ id: 50, genre_ids: [18], original_language: "en" }], tv_results: [] };
      if (path === "movie/1/recommendations") {
        return {
          results: Array.from({ length: 20 }, (_, i) => ({
            id: 100 + i, title: `Alpha ${i} Movie`, genre_ids: [18], release_date: "2020-01-01", poster_path: `/p${i}.jpg`, vote_average: 7.4, vote_count: 500, popularity: 30, original_language: "en",
          })),
        };
      }
      if (/^movie\/(\d+)\/external_ids$/.test(path)) return { imdb_id: `tt${path.split("/")[1]}` };
      return { results: [] };
    };
    const out = await reco.forYou(lib, [], 15, 0, [], () => true);
    return { items: (out && out.list || []).map((x) => x._id), vectorFailed: !!(out && out.vectorFailed), vecPosts };
  };

  const offRes = await runForYou({ vectorOn: false });
  assert.equal(offRes.vecPosts.length, 0, "switch off sends no /v1/for-you/search");
  assert.equal(offRes.vectorFailed, false);
  assert.ok(offRes.items.includes("tt0000801"), "interleaved Layer 2 neighbor reaches top 15 even against 20 TMDB recs");
  assert.ok(!offRes.items.includes("tt0000901"));

  const onRes = await runForYou({ vectorOn: true });
  assert.equal(onRes.vecPosts.length, 1, "switch on posts once for movie seeds");
  assert.equal(onRes.vectorFailed, false);
  assert.deepEqual(onRes.vecPosts[0].seeds, [{ id: "movie:1", w: 1000 }], "only watched/saved/liked seeds are sent; opened-only dwell titles (movie:50) stay on device");
  assert.deepEqual(onRes.vecPosts[0].negIds, ["movie:2"], "dropped film sent as negative seed for Rocchio repulsion");
  assert.equal(onRes.vecPosts[0].exclude, undefined, "does not send full-library exclude list to the server");
  assert.ok(onRes.items.includes("tt0000901"), "Tower D hit blended into For You results");
  assert.ok(!onRes.items.includes("tt0000902"), "recent release (<151d) stays reserved for New for you");

  const failRes = await runForYou({ vectorOn: true, failVector: true });
  assert.equal(failRes.vectorFailed, true, "transient Tower D 503 marks vectorFailed for 10-minute local retry");

  const cooldownRes = await runForYou({ vectorOn: true, failNeighbors: true, failVector: true });
  assert.equal(cooldownRes.vecPosts.length, 0, "skipped during neighbor-triggered catalog cooldown without extra network call");
  assert.equal(cooldownRes.vectorFailed, true, "catalog cooldown still marks vectorFailed so degraded row is not synced for 6 hours");

  const kidsRes = await runForYou({ vectorOn: true, kids: true });
  assert.equal(kidsRes.vecPosts.length, 0, "kids profile never calls /v1/for-you/search");
});

test("REV 184: veraCatalog.fetchTitleIntel coalesces, serves RAM during cooldown, guards clear races, and JS veraAbout skips TMDB /find", async () => {
  const { createCatalog } = await import("../../reco/catalog.js");
  let titleCalls = 0;
  let failTitle = false;
  const catalog = createCatalog({
    endpoint: () => "https://catalog.example",
    fetch: async (url) => {
      titleCalls += 1;
      await wait(30);
      if (failTitle) return { ok: false, status: 503, json: async () => ({}) };
      return ok({ title: { id: "tt0468569", media: "movie", tmdbId: 155, cert: "PG-13", status: "Released", scores: { tmdb: { r: 8.5, v: 30000 } } } });
    },
  });
  const [a, b] = await Promise.all([
    catalog.fetchTitleIntel("movie", "tt0468569"),
    catalog.fetchTitleIntel("movie", "tt0468569"),
  ]);
  assert.equal(titleCalls, 1, "concurrent fetchTitleIntel calls coalesce to 1 HTTP request");
  assert.equal(a.tmdbId, 155);
  assert.equal(b.tmdbId, 155);
  // Trigger cooldown via another title 503, then verify RAM hit STILL serves cached tt0468569
  failTitle = true;
  let failed = false;
  assert.equal(await catalog.fetchTitleIntel("movie", "tt0000503", { onFailure: () => { failed = true; } }), null);
  assert.equal(failed, true);
  assert.equal(catalog.enabled(), false);
  const c = await catalog.fetchTitleIntel("movie", "tt0468569");
  assert.equal(c && c.cert, "PG-13", "RAM hit still serves during cooldown");
  assert.equal(titleCalls, 2);

  // resetCooldown during in-flight fetch prevents stale cache repopulation
  failTitle = false;
  catalog.resetCooldown();
  const inflight = catalog.fetchTitleIntel("movie", "tt0468569");
  await wait(5);
  catalog.resetCooldown();
  await inflight;
  await catalog.fetchTitleIntel("movie", "tt0468569");
  assert.equal(titleCalls, 4, "in-flight fetch before resetCooldown did not repopulate cache");

  // Real runtime check of JS phone.veraAbout: skips TMDB /find when catalog supplies tmdbId,
  // and falls back to /find when catalog tmdbId returns 404.
  const aboutStart = plugin.indexOf("      async veraAbout(type, id) {");
  const aboutEnd = plugin.indexOf("      // Watch party (see watchParty.phone)", aboutStart);
  assert.ok(aboutStart > 0 && aboutEnd > aboutStart);
  const runVeraAbout = async ({ tmdbKey, catTmdbId }) => {
    const urls = [];
    const cache = new Map();
    const fn = runInNewContext(
      `({ ${plugin.slice(aboutStart, aboutEnd)} }).veraAbout`,
      {
        Date, Math, Promise, Set, Map, Array, Object, String, Number, JSON, Symbol, AbortSignal, setTimeout, clearTimeout, encodeURIComponent,
        apiKey: (k) => (k === "tmdbKey" ? tmdbKey : ""),
        readCached: (k) => cache.get(k),
        writeCached: (k, v) => cache.set(k, v),
        veraCatalog: {
          fetchTitleIntel: async () => ({
            id: "tt0468569", media: "movie", tmdbId: catTmdbId, cert: "PG-13", status: "Released",
            releaseDate: "2008-07-16", digitalDate: "2008-10-22", theatricalConfirmed: true,
            scores: { tmdb: { r: 8.5, v: 30000 } },
            people: [{ id: "c:174", name: "Warner Bros.", role: "company" }, { id: "p:525", name: "Christopher Nolan", role: "director" }],
          }),
        },
        fetch: async (url) => {
          urls.push(String(url));
          if (url.includes("cinemeta")) return ok({ meta: { id: "tt0468569", type: "movie", name: "The Dark Knight" } });
          if (url.includes("/movie/999999")) return { ok: false, status: 404, json: async () => ({}) };
          if (url.includes("/find/tt0468569")) return ok({ movie_results: [{ id: 155 }] });
          if (url.includes("/movie/155")) return ok({ id: 155, vote_average: 8.6, vote_count: 30000, production_companies: [{ id: 999, name: "Syncopy" }], credits: { cast: [], crew: [] }, images: { posters: [], logos: [] }, release_dates: { results: [] } });
          return { ok: false, status: 404, json: async () => ({}) };
        },
      },
    );
    const out = await fn("movie", "tt0468569");
    return { out, urls };
  };
  const direct = await runVeraAbout({ tmdbKey: "k", catTmdbId: 155 });
  assert.equal(direct.out.tmdbScore, "8.6");
  assert.deepEqual(Array.from(direct.out.companies, (x) => x.name), ["Syncopy"], "catalog never appends companies when TMDB already provided them");
  assert.equal(direct.urls.some((u) => u.includes("/find/")), false, "skipped TMDB /find using catalog tmdbId");
  const fallback = await runVeraAbout({ tmdbKey: "k", catTmdbId: 999999 });
  assert.equal(fallback.out.tmdbScore, "8.6");
  assert.equal(fallback.urls.some((u) => u.includes("/find/tt0468569")), true, "stale catalog tmdbId fell back to TMDB /find");
  const keyless = await runVeraAbout({ tmdbKey: "", catTmdbId: 155 });
  assert.equal(keyless.out.certification, "PG-13");
  assert.equal(keyless.out.tmdbScore, "8.5");
  assert.equal(keyless.out.directorItems[0].name, "Christopher Nolan");

  // Built desktop and tv target bundles both keep live veraCatalog.fetchTitleIntel calls (not tree-shaken away)
  const { buildTargetInMemory } = await import("../../build-bundles.mjs");
  for (const target of ["desktop", "tv"]) {
    const built = await buildTargetInMemory(target);
    assert.ok(/veraCatalog\.fetchTitleIntel\(/.test(built["dxbi.plugin.js"]), `${target} bundle contains live veraCatalog.fetchTitleIntel call`);
  }
});

test("REV 186: deterministic More Like This promotes catalog creators, series sequels, and corroborated remakes over generic TMDB recs", async () => {
  const { createMoreLike } = await import("../../reco/more-like.js");
  const { veraVectors } = await import("../../reco/vector-search.js");
  const runCase = async ({ semanticOn }) => {
    const korra = { id: 33880, name: "The Legend of Korra", first_air_date: "2012-04-14", poster_path: "/korra.jpg", genre_ids: [16, 10759, 10765], vote_average: 8.2, vote_count: 2531 };
    const teenTitans = { id: 604, name: "Teen Titans", first_air_date: "2003-07-19", poster_path: "/tt.jpg", genre_ids: [16, 10759, 10765], vote_average: 8.2, vote_count: 1800 };
    const thunderCats = { id: 39269, name: "ThunderCats", first_air_date: "2011-07-29", poster_path: "/tc.jpg", genre_ids: [16, 10759, 10765], vote_average: 7.9, vote_count: 600 };
    const unrelatedStem = { id: 9991, name: "Avatar: Unrelated Show", first_air_date: "2020-01-01", poster_path: "/un.jpg", genre_ids: [16, 10759, 10765], vote_average: 6.5, vote_count: 150 };
    const uncorroboratedRemake = { id: 9992, name: "Avatar: The Last Airbender", first_air_date: "2019-01-01", poster_path: "/u2.jpg", genre_ids: [16], vote_average: 6.0, vote_count: 80 };
    const catalogNeighbors = [
      { ...korra, vote_average: 8.37, _imdbId: "tt1695360", _catalogSim: 601, _catalogWhy: ["Creator: Michael Dante DiMartino"] },
      { id: 284833, name: "Avatar: Seven Havens", first_air_date: "2026-10-09", poster_path: "/sh.jpg", genre_ids: [16, 10759, 10765, 10751], vote_average: 7.74, vote_count: 220, _imdbId: "tt35854736", _catalogSim: 530, _catalogWhy: ["Creator: Michael Dante DiMartino", "Creator: Bryan Konietzko"] },
      { id: 82452, name: "Avatar: The Last Airbender", first_air_date: "2024-02-22", poster_path: "/av24.jpg", genre_ids: [10759, 10765, 18, 10751], vote_average: 7.09, vote_count: 1425, _imdbId: "tt9018736", _catalogSim: 335, _catalogWhy: [] },
      { ...unrelatedStem, _imdbId: "tt0009991", _catalogSim: 210, _catalogWhy: [] },
    ];
    const semanticNeighbors = semanticOn ? [
      { id: 82452, name: "Avatar: The Last Airbender", first_air_date: "2024-02-22", poster_path: "/av24.jpg", genre_ids: [10759, 10765, 18, 10751], vote_average: 7.09, vote_count: 1425, _imdbId: "tt9018736", _semanticSim: 897 },
      { ...korra, vote_average: 8.37, _imdbId: "tt1695360", _semanticSim: 896 },
      { id: 284833, name: "Avatar: Seven Havens", first_air_date: "2026-10-09", poster_path: "/sh.jpg", genre_ids: [16, 10759, 10765, 10751], vote_average: 7.74, vote_count: 220, _imdbId: "tt35854736", _semanticSim: 891 },
    ] : [];
    const imdbMap = { 604: "tt0343314", 39269: "tt1666278", 9992: "tt0009992" };
    const ml = createMoreLike({
      search: {
        get: async (path, params) => {
          if (path === "tv/246") {
            return {
              id: 246, name: "Avatar: The Last Airbender", first_air_date: "2005-02-21",
              genres: [{ id: 16 }, { id: 10759 }, { id: 10765 }],
              keywords: { results: [{ id: 779, name: "martial arts" }, { id: 181659, name: "elemental magic" }] },
              credits: { crew: [] },
              created_by: [{ id: 1190517, name: "Michael Dante DiMartino" }],
              recommendations: { results: [korra, teenTitans, thunderCats] },
              similar: { results: [korra, teenTitans, thunderCats] },
            };
          }
          // Simulate TMDB person/tv_credits missing Avatar: Seven Havens (only returning Korra)
          if (path === "person/1190517/tv_credits") {
            return { crew: [{ ...korra, job: "Creator" }] };
          }
          if (path === "discover/tv" && params.with_keywords) {
            return { total_results: 40, results: [korra, teenTitans, thunderCats, uncorroboratedRemake] };
          }
          return { total_results: 0, results: [] };
        },
        imdb: async (_media, id) => imdbMap[id] || null,
      },
      catalog: {
        fetchNeighbors: async () => catalogNeighbors,
        fetchNeighborLists: async () => ({ neighbors: catalogNeighbors, semantic: semanticNeighbors }),
      },
      vectors: veraVectors,
    });
    const res = await ml.moreLike("series", "tv", 246, () => true, Date.now() + 5000, { wantSemantic: semanticOn, wantAi: false });
    return res.list.map((x) => x.id);
  };

  const offIds = await runCase({ semanticOn: false });
  assert.equal(offIds[0], "tt1695360", "Korra #1 with semantic off");
  assert.equal(offIds[1], "tt35854736", "Avatar: Seven Havens #2 via catalog Creator + series franchise boost even when TMDB tv_credits omits it");
  assert.ok(offIds.indexOf("tt9018736") > -1 && offIds.indexOf("tt9018736") < offIds.indexOf("tt0009991"), "corroborated Avatar 2024 remake ranks ahead of unrelated same-stem show");
  assert.ok(offIds.indexOf("tt9018736") < offIds.indexOf("tt0009992"), "uncorroborated exact-title match does not receive remake boost");

  const onIds = await runCase({ semanticOn: true });
  assert.deepEqual(onIds.slice(0, 2), ["tt1695360", "tt35854736"], "Korra #1 and Avatar: Seven Havens #2 with semantic on");
  assert.ok(onIds.slice(0, 4).includes("tt9018736"), "Avatar 2024 live-action remake rises into the top 4 with semantic on");
  assert.ok(onIds.indexOf("tt9018736") < onIds.indexOf("tt1666278"), "Avatar 2024 ranks ahead of ThunderCats with semantic on");
});
